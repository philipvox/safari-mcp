// A session owns one Safari window (the "tab group") and the tab IDs handed out for it.
import { mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, unlinkSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { RUNTIME_SOURCE } from './runtime.js';
import * as safari from './safari.js';
import { run, scratchDir, SafariError } from './osa.js';
import { decodePNG, encodePNG, resample } from './png.js';

export class ToolError extends Error {}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const list = (v) => String(v || '').split(',').map((s) => s.trim().toLowerCase().replace(/^\*\./, '')).filter(Boolean);
const ZOOMS = [0.5, 0.75, 0.85, 1, 1.15, 1.25, 1.5, 1.75, 2, 2.5, 3];
const MAX_EDGE = 1568;

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

export class Session {
  constructor({ name = null, env = process.env } = {}) {
    this.persistent = !!name;
    this.dir = name
      ? join(homedir(), 'Library', 'Caches', 'safari-mcp', name.replace(/[^\w.-]/g, '_'))
      : join(scratchDir(), 'session');
    mkdirSync(join(this.dir, 'shots'), { recursive: true });
    mkdirSync(join(this.dir, 'frames'), { recursive: true });
    this.stateFile = join(this.dir, 'state.json');
    this.state = { windowId: null, tabs: [], nextId: 1, recording: false, frames: [] };
    if (this.persistent && existsSync(this.stateFile)) {
      try { Object.assign(this.state, JSON.parse(readFileSync(this.stateFile, 'utf8'))); } catch {}
    }
    this.allow = list(env.SAFARI_MCP_ALLOWED_DOMAINS);
    this.block = list(env.SAFARI_MCP_BLOCKED_DOMAINS);
    this.cfg = { dialogs: env.SAFARI_MCP_DIALOGS === 'accept' ? 'accept' : 'dismiss', indicator: env.SAFARI_MCP_INDICATOR !== '0' };
    this.size = (env.SAFARI_MCP_WINDOW_SIZE || '1280x900').split('x').map(Number);
    const pos = String(env.SAFARI_MCP_WINDOW_POS || '').split(',').map(Number);
    this.place = { x: pos.length === 2 && pos.every(Number.isFinite) ? pos[0] : -1, y: pos.length === 2 && pos.every(Number.isFinite) ? pos[1] : -1, keepFront: Number(env.SAFARI_MCP_KEEP_FRONT) || 0 };
    // Never take focus unless the user asks for it.
    this.foreground = env.SAFARI_MCP_FOREGROUND === 'auto' ? 'auto' : 'never';
    // An app that hosts the chat asks for the new window to be shown, then takes focus back.
    this.showFor = /^[A-Za-z0-9.-]+$/.test(env.SAFARI_MCP_SHOW_FOR || '') ? env.SAFARI_MCP_SHOW_FOR : '';
    // The app hosting this server, named in messages about macOS permissions.
    this.hostApp = String(env.SAFARI_MCP_HOST_APP || '').slice(0, 60);
    this.job = 0;
  }

  save() {
    if (this.persistent) writeFileSync(this.stateFile, JSON.stringify(this.state));
  }

  // ---------- site rules ----------
  checkHost(url) {
    const host = hostOf(url);
    if (!host) return;
    const hit = (d) => host === d || host.endsWith('.' + d);
    if (this.block.some(hit)) throw new ToolError(`${host} is blocked by SAFARI_MCP_BLOCKED_DOMAINS.`);
    if (this.allow.length && !this.allow.some(hit)) {
      throw new ToolError(`${host} is not in SAFARI_MCP_ALLOWED_DOMAINS (${this.allow.join(', ')}).`);
    }
  }
  guardSource() {
    if (!this.allow.length && !this.block.length) return '';
    return `(function(a,b){var h=location.hostname.toLowerCase();if(!h)return "";function hit(d){return h===d||h.slice(-d.length-1)==="."+d}` +
      `if(b.some(hit))return JSON.stringify({e:h+" is blocked by SAFARI_MCP_BLOCKED_DOMAINS."});` +
      `if(a.length&&!a.some(hit))return JSON.stringify({e:h+" is not in SAFARI_MCP_ALLOWED_DOMAINS."});return ""})` +
      `(${JSON.stringify(this.allow)},${JSON.stringify(this.block)}) || `;
  }

  // ---------- tab bookkeeping ----------
  // Work in a tab of the user's own window (the chat's "this page"). Only the tabs listed here are
  // the session's: the user's other tabs are never listed, read or closed.
  adopt(windowId, tab) {
    // Remember the session's own window, so leave() can go back to it.
    if (!this.state.adopted) this.state.home = { windowId: this.state.windowId, tabs: this.state.tabs };
    this.state.windowId = windowId;
    this.state.adopted = true;
    this.state.count = 0;
    this.state.tabs = [{ id: this.state.nextId++, index: tab.index, url: tab.url || '', title: tab.title || '', own: false }];
    this.save();
    return this.state.tabs[0];
  }

  leave() {
    if (!this.state.adopted) return;
    const home = this.state.home || {};
    this.state.windowId = home.windowId || null;
    this.state.tabs = home.tabs || [];
    this.state.adopted = false;
    delete this.state.home;
    this.save();
  }

  reset() {
    if (this.state.adopted) { this.leave(); if (this.state.windowId) return; }
    this.state.windowId = null;
    this.state.tabs = [];
    this.state.adopted = false;
    this.save();
  }

  async sync() {
    const s = this.state;
    if (!s.windowId) { s.tabs = []; return s.tabs; }
    const info = await safari.listTabs(s.windowId);
    if (!info) { this.reset(); return s.tabs; }
    if (s.adopted) {
      s.tabs = followTabs(s.tabs, info.tabs, s.count || info.tabs.length);
      s.count = info.tabs.length;
      if (!s.tabs.length) this.reset();
      this.save();
      return s.tabs;
    }
    if (info.tabs.length !== s.tabs.length) await this.reconcile(info);
    else s.tabs.forEach((t, i) => Object.assign(t, info.tabs[i]));
    this.save();
    return s.tabs;
  }

  // The tab count changed (a tab was closed, or a page opened one). Re-identify what is left.
  async reconcile(info) {
    const s = this.state;
    const marks = [];
    for (const t of info.tabs) {
      let mark = '';
      try { mark = await safari.doJS(s.windowId, t.index, 'window.__smcp ? String(window.__smcp.tabId) : ""'); } catch {}
      marks.push(Number(mark) || 0);
    }
    const old = new Map(s.tabs.map((t) => [t.id, t]));
    const used = new Set();
    const next = info.tabs.map((t, i) => {
      const id = marks[i];
      if (id && old.has(id) && !used.has(id)) { used.add(id); return { id, ...t }; }
      return { id: 0, ...t };
    });
    for (const t of next) {
      if (t.id) continue;
      const match = s.tabs.find((o) => !used.has(o.id) && o.url && o.url === t.url);
      if (match) { t.id = match.id; used.add(match.id); }
    }
    for (const t of next) if (!t.id) t.id = s.nextId++;
    s.tabs = next;
  }

  async ensureGroup(create) {
    await this.sync();
    if (this.state.windowId) return true;
    if (!create) return false;
    const [w, h] = this.size;
    this.state.windowId = await safari.newWindow(w || 1280, h || 900, this.place);
    this.state.tabs = [{ id: this.state.nextId++, index: 1, url: 'about:blank', title: '' }];
    this.save();
    // If other windows cover the new one completely, let a corner show where there is room.
    await safari.reveal(this.state.windowId);
    if (this.showFor) {
      try {
        await safari.raise(this.state.windowId);
        await run('/usr/bin/open', ['-b', this.showFor]);
      } catch {}
    }
    return true;
  }

  async createTab() {
    if (!(await this.ensureGroup(false))) {
      await this.ensureGroup(true);
      return this.state.tabs[0];
    }
    const index = await safari.newTab(this.state.windowId);
    const tab = { id: this.state.nextId++, index, url: 'about:blank', title: '', own: true };
    if (this.state.adopted) {
      this.state.tabs.push(tab);
      this.state.count = 0;
      await this.sync();
      return this.state.tabs.find((t) => t.id === tab.id) || tab;
    }
    await this.sync();
    if (this.state.tabs.length === index - 1) this.state.tabs.push(tab);
    else if (!this.state.tabs.find((t) => t.index === index)) this.state.tabs.push(tab);
    this.state.tabs.sort((a, b) => a.index - b.index);
    this.save();
    return this.state.tabs.find((t) => t.index === index) || tab;
  }

  async closeTab(tabId) {
    const t = await this.tab(tabId);
    if (this.state.adopted && !t.own) throw new ToolError(`Tab ${t.id} is the user's own tab. Leave it open.`);
    const last = this.state.tabs.length === 1;
    await safari.closeTab(this.state.windowId, t.index);
    if (last) this.reset();
    else {
      this.state.tabs = this.state.tabs.filter((x) => x.id !== t.id);
      this.state.tabs.forEach((x, i) => { x.index = i + 1; });
      this.save();
    }
    return last;
  }

  async tab(tabId) {
    const id = Number(tabId);
    if (!Number.isFinite(id)) throw new ToolError('tabId is required. Call tabs_context_mcp to list the tabs.');
    let t = this.state.tabs.find((x) => x.id === id);
    if (!t) {
      await this.sync();
      t = this.state.tabs.find((x) => x.id === id);
    }
    if (!t) {
      throw new ToolError(
        this.state.windowId
          ? `Tab ${id} does not exist. Call tabs_context_mcp to list the tabs in this session.`
          : `Tab ${id} does not exist because the Safari automation window is closed. Call tabs_context_mcp with createIfEmpty: true to open a new one.`
      );
    }
    return t;
  }

  // ---------- running code in a page ----------
  async raw(t, source, expectCount = 0) {
    try {
      return await safari.doJS(this.state.windowId, t.index, source, expectCount);
    } catch (e) {
      if (e.code === 'NOWINDOW') {
        this.reset();
        throw new ToolError('The Safari automation window was closed. Call tabs_context_mcp with createIfEmpty: true to open a new one.');
      }
      throw e;
    }
  }

  // Runs fnSource (a function taking the runtime object) in the tab and returns its JSON result.
  // Resolves to { __navigated: true } if the page was replaced before a pending result came back.
  async page(tabId, fnSource, { timeout = 30000 } = {}) {
    // In the user's window, tabs can move at any time, so locate the tab again before each step.
    if (this.state.adopted) await this.sync();
    let t = await this.tab(tabId);
    const id = `j${process.pid}_${++this.job}`;
    const src =
      `(${RUNTIME_SOURCE})(${t.id}, ${JSON.stringify(this.cfg)});\n` +
      `${this.guardSource()}window.__smcp.call(${JSON.stringify(id)}, ${fnSource})`;
    let out;
    try {
      out = await this.raw(t, src, this.state.adopted ? 0 : this.state.tabs.length);
    } catch (e) {
      if (e.code !== 'COUNT') throw this.friendly(e);
      await this.sync();
      t = await this.tab(tabId);
      try { out = await this.raw(t, src, 0); } catch (e2) { throw this.friendly(e2); }
    }
    let r = parse(out);
    const deadline = Date.now() + timeout;
    while (r.p) {
      if (Date.now() > deadline) throw new ToolError(`The page did not finish within ${Math.round(timeout / 1000)} seconds.`);
      await sleep(50);
      try {
        out = await this.raw(t, `window.__smcp && window.__smcp.poll ? window.__smcp.poll(${JSON.stringify(id)}) : '{"gone":1}'`);
      } catch (e) {
        if (e.code === 'NOVALUE') return { __navigated: true };
        throw this.friendly(e);
      }
      r = parse(out);
    }
    if (r.gone) return { __navigated: true };
    if (r.e !== undefined) throw new ToolError(r.e);
    return r.v;
  }

  op(tabId, name, args = {}, opts) {
    return this.page(tabId, `function(S){return S.ops.${name}(${JSON.stringify(args)})}`, opts);
  }

  friendly(e) {
    if (e instanceof ToolError) return e;
    if (e instanceof SafariError) return new ToolError(e.message);
    return e;
  }

  // After an action that may start a navigation, wait for the new page and install the runtime early.
  async settle(tabId, { maxMs = 8000, firstWait = 90, allowBlank = false } = {}) {
    await sleep(firstWait);
    const deadline = Date.now() + maxMs;
    let navigated = false;
    for (;;) {
      let t;
      try { t = await this.tab(tabId); } catch { return navigated; }
      let st = '';
      try {
        // One round trip both reads the state and installs the runtime on a new document, so
        // console and network capture start as early as possible.
        st = await this.raw(t,
          `(function(){var had=window.__smcp?(window.__smcp.unloading?2:1):0;` +
          `if(!had){try{(${RUNTIME_SOURCE})(${t.id}, ${JSON.stringify(this.cfg)})}catch(e){}}` +
          `return document.readyState+"|"+had+"|"+location.href})()`);
      } catch (e) {
        if (e instanceof ToolError) return navigated;
        st = 'none|9|';
      }
      if (process.env.SAFARI_MCP_DEBUG) console.error('[settle]', Date.now() % 100000, st, 'navigated=' + navigated);
      const [ready, mark] = st.split('|');
      const href = st.split('|').slice(2).join('|');
      if (mark === '1' && (ready === 'complete' || !navigated)) return navigated;
      // While Safari swaps the page into a new process it briefly shows an empty about:blank
      // document. That is not the destination, so keep waiting.
      const placeholder = navigated && mark === '0' && href === 'about:blank' && !allowBlank;
      if (mark === '0' && !placeholder) {
        navigated = true;
        if (ready === 'complete') return true;
      } else if (mark !== '1') navigated = true;
      if (Date.now() > deadline) return navigated;
      await sleep(80);
    }
  }

  async navigate(tabId, url) {
    const t = await this.tab(tabId);
    if (url === 'back' || url === 'forward') {
      const before = await this.op(tabId, 'info');
      await this.page(tabId, `function(){history.${url}();return 1}`);
      await this.settle(tabId, { maxMs: 15000, firstWait: 250 });
      const after = await this.infoOrTab(tabId);
      return { ...after, unchanged: after.url === before.url };
    }
    this.checkHost(url);
    let current = '';
    try { current = await this.raw(t, 'location.href'); } catch {}
    const sameDoc = current && current.split('#')[0] === url.split('#')[0] && url.includes('#');
    if (!sameDoc) {
      // Mark the outgoing document so settle() can tell it apart from the page that replaces it.
      try {
        await this.raw(t, `(${RUNTIME_SOURCE})(${t.id}, ${JSON.stringify(this.cfg)}); window.__smcp.unloading = Date.now(); "ok"`);
      } catch {}
    }
    try {
      await safari.setURL(this.state.windowId, t.index, url);
    } catch (e) {
      if (e.code !== 'COUNT') throw this.friendly(e);
      await this.sync();
      const again = await this.tab(tabId);
      await safari.setURL(this.state.windowId, again.index, url);
    }
    await this.settle(tabId, { maxMs: 30000, firstWait: sameDoc ? 200 : 40, allowBlank: /^about:/i.test(url) });
    return this.infoOrTab(tabId);
  }

  // Page info, falling back to what Safari reports for tabs that cannot run scripts (error pages, PDFs).
  async infoOrTab(tabId) {
    try {
      const info = await this.op(tabId, 'info');
      if (info && !info.__navigated) return info;
    } catch (e) {
      if (!(e instanceof ToolError)) throw e;
    }
    await this.sync();
    const t = await this.tab(tabId);
    return { url: t.url, title: t.title, ready: 'unknown', noScript: true };
  }

  // ---------- screenshots ----------
  // Returns the viewport as RGBA at full capture resolution plus its geometry.
  async capture(tabId) {
    const t = await this.tab(tabId);
    try {
      await safari.showTab(this.state.windowId, t.index);
    } catch (e) {
      if (e.code !== 'COUNT') throw this.friendly(e);
      await this.sync();
      await safari.showTab(this.state.windowId, (await this.tab(tabId)).index);
    }
    let info = await this.op(tabId, 'info');
    if (info.__navigated) { await this.settle(tabId); info = await this.op(tabId, 'info'); }
    // Safari stops painting a window that is completely covered or on another desktop, and its
    // contents go blank. First try to let a corner of the window show in free screen space, which
    // changes neither focus nor window order. Raising the window is opt-in.
    let restore = null, stale = false;
    let paint = await this.op(tabId, 'painted', { wait: 400 });
    // Never move the user's own window.
    if (!paint.painted && !this.state.adopted) {
      const r = await safari.reveal(this.state.windowId);
      if (r.state === 'moved' || r.state === 'visible') paint = await this.op(tabId, 'painted', { wait: 1500 });
    }
    if (!paint.painted && this.foreground === 'auto' && !this.state.adopted) {
      try {
        const front = (await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e',
          'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier.js'], { timeout: 10000 })).stdout.trim();
        if (front && front !== 'com.apple.Safari') restore = front;
      } catch {}
      await safari.raise(this.state.windowId);
      paint = await this.op(tabId, 'painted', { wait: 2500 });
    }
    stale = !paint.painted;
    // Keep the "working here" bar out of the picture.
    if (this.cfg.indicator) {
      try { await this.op(tabId, 'quiet', { ms: 4000 }); await this.op(tabId, 'painted', { wait: 400 }); } catch {}
    }
    const bounds = await safari.windowBounds(this.state.windowId);
    const file = join(scratchDir(), `cap-${process.pid}-${++this.job}.png`);
    let buf;
    try {
      try {
        await run('/usr/sbin/screencapture', ['-x', '-o', `-l${this.state.windowId}`, file], { timeout: 20000 });
      } finally {
        if (restore) { try { await run('/usr/bin/open', ['-b', restore], { timeout: 10000 }); } catch {} }
      }
      buf = readFileSync(file);
    } catch (e) {
      throw new ToolError(
        (this.hostApp
          ? `Could not capture the Safari window, because ${this.hostApp} does not have Screen Recording permission yet. ` +
            `Tell the user to choose "Allow Screenshots…" from the ${this.hostApp} menu, switch ${this.hostApp} on in the list that opens, and quit and reopen ${this.hostApp}. `
          : 'Could not capture the Safari window. macOS needs Screen Recording permission for the app running this ' +
            '(System Settings > Privacy & Security > Screen & System Audio Recording). Grant it, restart that app, and try again. ') +
        'read_page, find and get_page_text work without it.' + (e.stderr ? ` (${e.stderr.trim()})` : '')
      );
    } finally {
      try { unlinkSync(file); } catch {}
    }
    const raw = decodePNG(buf);
    const k = raw.width / bounds.width;
    // Page zoom changes innerWidth, so work out the zoom before locating the page area.
    let zoom = 1;
    const guess = bounds.width / info.w;
    const near = ZOOMS.find((z) => Math.abs(z - guess) / z < 0.02);
    if (near && info.w * near <= bounds.width + 2 && info.h * near <= bounds.height + 2) zoom = near;
    const vw = Math.min(bounds.width, info.w * zoom), vh = Math.min(bounds.height, info.h * zoom);
    const view = { x: (bounds.width - vw) * k, y: (bounds.height - vh) * k, w: vw * k, h: vh * k };
    return { raw, view, info, zoom, stale };
  }

  // Renders a region of the viewport (CSS pixels) to an encoded image.
  async render(cap, { region = null, scale = 1 } = {}) {
    const { raw, view, info } = cap;
    const r = region || [0, 0, info.w, info.h];
    const kx = view.w / info.w, ky = view.h / info.h;
    const rw = r[2] - r[0], rh = r[3] - r[1];
    if (!(rw > 0 && rh > 0)) throw new ToolError('The region must be [x0, y0, x1, y1] with x1 > x0 and y1 > y0.');
    let f = Math.min(1, Math.max(0.1, scale || 1));
    if (region) f = Math.min(Math.max(kx, 1), Math.max(1, 900 / Math.max(rw, rh))) * f;
    const cap1 = MAX_EDGE / Math.max(rw * f, rh * f);
    if (cap1 < 1) f *= cap1;
    const img = resample(raw, view.x + r[0] * kx, view.y + r[1] * ky, rw * kx, rh * ky, rw * f, rh * f);
    const out = await this.encode(img);
    return { ...out, width: img.width, height: img.height, factor: f, img };
  }

  async encode(img) {
    const png = encodePNG(img);
    const base = join(scratchDir(), `enc-${process.pid}-${++this.job}`);
    try {
      writeFileSync(base + '.png', png);
      await run('/usr/bin/sips', ['-s', 'format', 'jpeg', '-s', 'formatOptions', '80', base + '.png', '--out', base + '.jpg'], { timeout: 20000 });
      const jpg = readFileSync(base + '.jpg');
      if (jpg.length > 100 && jpg.length < png.length) return { data: jpg, mime: 'image/jpeg', ext: 'jpg' };
    } catch {} finally {
      for (const e of ['.png', '.jpg']) { try { unlinkSync(base + e); } catch {} }
    }
    return { data: png, mime: 'image/png', ext: 'png' };
  }

  storeShot(shot) {
    const dir = join(this.dir, 'shots');
    const now = Date.now();
    for (const f of readdirSync(dir)) {
      try { if (now - statSync(join(dir, f)).mtimeMs > 10 * 60 * 1000) unlinkSync(join(dir, f)); } catch {}
    }
    const id = 'ss_' + Math.random().toString(36).slice(2, 10);
    const path = join(dir, `${id}.${shot.ext}`);
    writeFileSync(path, shot.data);
    return { id, path };
  }

  loadShot(id) {
    const dir = join(this.dir, 'shots');
    const f = readdirSync(dir).find((n) => n.startsWith(String(id) + '.'));
    if (!f) throw new ToolError(`Screenshot ${id} was not found or has expired. Take a new screenshot and use its ID.`);
    const path = join(dir, f);
    if (Date.now() - statSync(path).mtimeMs > 10 * 60 * 1000) throw new ToolError(`Screenshot ${id} has expired. Take a new one.`);
    return { data: readFileSync(path), mime: f.endsWith('.png') ? 'image/png' : 'image/jpeg', ext: f.split('.').pop() };
  }

  // ---------- GIF recording ----------
  async recordFrame(tabId, action, cap = null) {
    if (!this.state.recording) return;
    try {
      cap = cap || (await this.capture(tabId));
      const { info, raw, view } = cap;
      const f = Math.min(1, 800 / info.w);
      const img = resample(raw, view.x, view.y, view.w, view.h, info.w * f, info.h * f);
      const n = this.state.frames.length;
      const file = join(this.dir, 'frames', `f${String(n).padStart(4, '0')}.png`);
      writeFileSync(file, encodePNG(img));
      this.state.frames.push({ file, action, f });
      if (this.state.frames.length > 120) {
        const drop = this.state.frames.shift();
        try { unlinkSync(drop.file); } catch {}
      }
      this.save();
    } catch {}
  }

  clearFrames() {
    for (const fr of this.state.frames) { try { unlinkSync(fr.file); } catch {} }
    this.state.frames = [];
    this.save();
  }

  dispose() {
    if (!this.persistent) { try { rmSync(scratchDir(), { recursive: true, force: true }); } catch {} }
  }
}

// Follows the session's tabs in the user's window after tabs were opened, closed or moved.
// A tab keeps its place if its address is unchanged there. Otherwise it is looked for by address
// elsewhere. If it is not found and the tab count is unchanged, it navigated in place. If the count
// changed too, it is dropped, so a step never lands in a tab the user did not mean.
export function followTabs(mine, now, before) {
  const out = [];
  const taken = new Set();
  for (const t of mine) {
    const here = now.find((x) => x.index === t.index);
    let found = here && here.url === t.url && !taken.has(here.index) ? here : null;
    if (!found) found = now.find((x) => x.url === t.url && x.url && !taken.has(x.index)) || null;
    if (!found && here && now.length === before && !taken.has(here.index)) found = here;
    if (!found) continue;
    taken.add(found.index);
    out.push({ ...t, index: found.index, url: found.url, title: found.title });
  }
  return out;
}

function parse(out) {
  try {
    const r = JSON.parse(out);
    if (r && typeof r === 'object') return r;
  } catch {}
  throw new ToolError('Safari returned an unexpected result: ' + String(out).slice(0, 200));
}
