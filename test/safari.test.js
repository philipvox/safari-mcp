// Integration tests that drive the real Safari on this Mac. Run with: npm run test:safari
// They open their own Safari window, use only a local test server, and close the window at the end.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync, mkdtempSync, existsSync, rmSync } from 'node:fs';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const BIN = join(here, '..', 'bin', 'safari-mcp.js');
const out = mkdtempSync(join(tmpdir(), 'safari-mcp-test-'));
process.env.SAFARI_MCP_OUTPUT_DIR = out;
process.env.SAFARI_MCP_UPLOAD_DIRS = out;

const { Session } = await import('../src/session.js');
const { callTool } = await import('../src/tools.js');

const skip = process.platform !== 'darwin' ? 'macOS only' : false;
let server, base, s, tab;

const call = async (name, args = {}) => {
  const r = await callTool(s, name, args);
  r.text = r.content.filter((c) => c.type === 'text').map((c) => c.text).join('\n');
  return r;
};
const good = async (name, args) => {
  const r = await call(name, args);
  assert.ok(!r.isError, `${name} failed: ${r.text}`);
  return r;
};
const js = async (code, tabId = tab) => (await good('javascript_tool', { action: 'javascript_exec', text: code, tabId })).text;
const refOf = async (query, tabId = tab) => {
  const r = await good('find', { query, tabId });
  const m = r.text.match(/(ref_\d+)/);
  assert.ok(m, `find("${query}") returned no ref: ${r.text}`);
  return m[1];
};
const click = (ref, action = 'left_click') => good('computer', { action, ref, tabId: tab });

before(async () => {
  if (skip) return;
  server = createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    if (url.pathname === '/api/data') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ value: 'fetched ok' }));
    }
    const file = url.pathname === '/page2' ? 'page2.html' : url.pathname === '/' ? 'index.html' : null;
    if (!file) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(readFileSync(join(here, 'pages', file)));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
  s = new Session();
});

after(async () => {
  if (skip) return;
  try {
    await s.sync();
    for (const t of [...s.state.tabs].reverse()) { try { await s.closeTab(t.id); } catch {} }
  } catch {}
  s.dispose();
  server.close();
  rmSync(out, { recursive: true, force: true });
});

test('tab group: none, then created', { skip }, async () => {
  const none = await good('tabs_context_mcp', {});
  assert.match(none.text, /no Safari window yet/);
  const made = await good('tabs_context_mcp', { createIfEmpty: true });
  const ctx = JSON.parse(made.text);
  assert.equal(ctx.availableTabs.length, 1);
  tab = ctx.availableTabs[0].tabId;
});

test('navigate loads the page and reports its title', { skip }, async () => {
  const r = await good('navigate', { url: base + '/', tabId: tab });
  assert.match(r.text, /Safari MCP Test/);
  assert.equal(await js('document.readyState'), 'complete');
});

test('read_page lists elements with refs', { skip }, async () => {
  const all = await good('read_page', { tabId: tab });
  assert.match(all.text, /heading "Test page" \[ref_\d+\] level="1"/);
  assert.match(all.text, /link "Go to page two" \[ref_\d+\] href="\/page2"/);
  assert.match(all.text, /Viewport: \d+x\d+/);
  const inter = await good('read_page', { tabId: tab, filter: 'interactive' });
  assert.match(inter.text, /textbox "Full name" \[ref_\d+\]/);
  assert.match(inter.text, /button "Send form"/);
  assert.match(inter.text, /button "Shadow button"/);
  assert.doesNotMatch(inter.text, /heading/);
  const small = await good('read_page', { tabId: tab, max_chars: 300 });
  assert.match(small.text, /truncated/);
});

test('find matches by label, kind and text', { skip }, async () => {
  const name = await good('find', { query: 'full name field', tabId: tab });
  assert.match(name.text.split('\n')[1], /textbox "Full name"/);
  const search = await good('find', { query: 'search box', tabId: tab });
  assert.match(search.text.split('\n')[1], /searchbox/);
  const btn = await good('find', { query: 'send form button', tabId: tab });
  assert.match(btn.text.split('\n')[1], /button "Send form"/);
  const none = await good('find', { query: 'zzzqqq', tabId: tab });
  assert.match(none.text, /No elements match/);
});

test('click, type, form_input and submit', { skip }, async () => {
  await click(await refOf('full name field'));
  assert.equal(await js('document.activeElement.id'), 'fullname');
  const typed = await good('computer', { action: 'type', text: 'Ada Lovelace', tabId: tab });
  assert.match(typed.text, /Typed 12 of 12 characters/);
  await good('form_input', { ref: await refOf('agree checkbox'), value: true, tabId: tab });
  await good('form_input', { ref: await refOf('favourite colour dropdown'), value: 'Green', tabId: tab });
  await click(await refOf('notes textarea'));
  await good('computer', { action: 'type', text: 'line1\nline2', tabId: tab });
  await click(await refOf('send form button'));
  assert.equal(await js("document.getElementById('out').textContent"), 'submitted:Ada Lovelace:true:g:"line1\\nline2"');
});

test('keyboard: select all, replace, backspace, enter submits', { skip }, async () => {
  await click(await refOf('full name field'));
  await good('computer', { action: 'key', text: 'cmd+a', tabId: tab });
  await good('computer', { action: 'type', text: 'Grace', tabId: tab });
  assert.equal(await js("document.getElementById('fullname').value"), 'Grace');
  await good('computer', { action: 'key', text: 'Backspace', repeat: 2, tabId: tab });
  assert.equal(await js("document.getElementById('fullname').value"), 'Gra');
  await good('computer', { action: 'key', text: 'Enter', tabId: tab });
  assert.match(await js("document.getElementById('out').textContent"), /^submitted:Gra:/);
  await good('computer', { action: 'key', text: 'Tab', tabId: tab });
  assert.equal(await js('document.activeElement.id'), 'agree');
  await good('computer', { action: 'key', text: 'space', tabId: tab });
  assert.equal(await js("document.getElementById('agree').checked"), 'false');
  const bad = await call('computer', { action: 'key', text: 'NotAKey', tabId: tab });
  assert.ok(bad.isError);
});

test('triple click selects and typing replaces', { skip }, async () => {
  await click(await refOf('full name field'), 'triple_click');
  await good('computer', { action: 'type', text: 'Replaced', tabId: tab });
  assert.equal(await js("document.getElementById('fullname').value"), 'Replaced');
});

test('javascript_tool has REPL semantics', { skip }, async () => {
  assert.equal(await js('1 + 1'), '2');
  assert.equal(await js('const a = 2; a * 21'), '42');
  assert.equal(await js("await new Promise(r => setTimeout(() => r('later'), 150))"), 'later');
  assert.equal(await js("await fetch('/api/data').then(r => r.json()).then(d => d.value)"), 'fetched ok');
  assert.deepEqual(JSON.parse(await js('({ a: [1, 2], b: null })')), { a: [1, 2], b: null });
  assert.match(await js("document.querySelector('h1')"), /^<h1>Test page<\/h1>$/);
  assert.equal(await js('undefined'), 'undefined');
  const thrown = await call('javascript_tool', { action: 'javascript_exec', text: 'null.x', tabId: tab });
  assert.ok(thrown.isError);
  assert.match(thrown.text, /TypeError/);
  const syntax = await call('javascript_tool', { action: 'javascript_exec', text: 'const = ;', tabId: tab });
  assert.match(syntax.text, /SyntaxError/);
});

test('console and network capture', { skip }, async () => {
  await click(await refOf('log and fetch button'));
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(await js("document.getElementById('fetched').textContent"), 'fetched ok');
  const logs = await good('read_console_messages', { tabId: tab, pattern: 'hello|bad' });
  assert.match(logs.text, /\[log\] hello from button/);
  assert.match(logs.text, /\[error\] bad thing happened/);
  const errors = await good('read_console_messages', { tabId: tab, onlyErrors: true });
  assert.doesNotMatch(errors.text, /hello from button/);
  const early = await good('read_console_messages', { tabId: tab, pattern: 'index ready' });
  assert.match(early.text, /index ready/, 'messages logged shortly after load should be captured');
  const net = await good('read_network_requests', { tabId: tab, urlPattern: '/api/data' });
  assert.match(net.text, /GET 200 .*\/api\/data\?token=REDACTED&plain=yes \(fetch/);
  const doc = await good('read_network_requests', { tabId: tab });
  assert.match(doc.text, /\(document/);
  await good('read_console_messages', { tabId: tab, clear: true });
  assert.match((await good('read_console_messages', { tabId: tab })).text, /No console messages/);
});

test('hover, double click, right click', { skip }, async () => {
  await good('computer', { action: 'hover', ref: await refOf('hover me'), tabId: tab });
  assert.equal(await js("document.getElementById('hover').textContent"), 'hovered');
  await click(await refOf('dbl target'), 'double_click');
  assert.equal(await js("document.getElementById('dbl').textContent"), 'double');
  await click(await refOf('ctx target'), 'right_click');
  assert.equal(await js("document.getElementById('ctx').textContent"), 'context');
});

test('contenteditable typing', { skip }, async () => {
  await click(await refOf('rich editor'));
  await good('computer', { action: 'type', text: 'Hello editor', tabId: tab });
  assert.equal(await js("document.getElementById('edit').textContent"), 'Hello editor');
  await good('form_input', { ref: await refOf('rich editor'), value: 'Set directly', tabId: tab });
  assert.equal(await js("document.getElementById('edit').textContent"), 'Set directly');
});

test('click by coordinate reaches shadow DOM', { skip }, async () => {
  const found = await good('find', { query: 'shadow button', tabId: tab });
  const m = found.text.match(/at \((\d+), (\d+)\)/);
  await good('computer', { action: 'scroll_to', ref: found.text.match(/ref_\d+/)[0], tabId: tab });
  const again = await good('find', { query: 'shadow button', tabId: tab });
  const [, x, y] = again.text.match(/at \((\d+), (\d+)\)/);
  assert.ok(m);
  const r = await good('computer', { action: 'left_click', coordinate: [Number(x), Number(y)], tabId: tab });
  assert.match(r.text, /Clicked button "Shadow button"/);
  assert.equal(await js("document.getElementById('shadowout').textContent"), 'shadow clicked');
});

test('the "working here" bar shows, stays out of the way, and Stop stops the next step', { skip }, async () => {
  await good('navigate', { url: base + '/', tabId: tab });
  const shown = await js("var h = document.querySelector('[data-safari-sidekick]'); h ? getComputedStyle(h).display : 'missing'");
  assert.match(shown, /block/, 'the bar is on the page after an action');
  // Page reading and find do not see it.
  const page = await good('read_page', { tabId: tab });
  assert.ok(!/working here|Stop Claude/.test(page.text), 'read_page leaves the bar out');
  const found = await call('find', { query: 'Stop Claude button', tabId: tab });
  assert.ok(!/Stop Claude/.test(found.text), 'find leaves the bar out');
  // A click aimed where the bar sits reaches the page underneath.
  await js("var b = document.createElement('button'); b.id = 'under'; b.textContent = 'under'; b.style.cssText = 'position:fixed;top:0;left:0;width:100%;height:80px;z-index:1'; b.onclick = function () { window.__under = (window.__under || 0) + 1 }; document.body.appendChild(b); 1");
  const w = Number(await js('innerWidth'));
  await good('computer', { action: 'left_click', coordinate: [Math.round(w / 2), 12], tabId: tab });
  assert.match(await js('String(window.__under)'), /1/, 'the click went to the page, not the bar');
  // Screenshots: the bar is hidden while the picture is taken.
  await s.op(tab, 'quiet', { ms: 3000 });
  const t = await s.tab(tab);
  assert.match(await s.raw(t, "getComputedStyle(document.querySelector('[data-safari-sidekick]')).display"), /none/);
  // Stop: the next step is refused with a message for the model, and the one after works.
  await s.raw(t, 'window.__smcp.stopRequested = true; "ok"');
  const stopped = await call('javascript_tool', { action: 'javascript_exec', text: '1 + 1', tabId: tab });
  assert.ok(stopped.isError, 'the step after Stop fails');
  assert.match(stopped.text, /pressed Stop/);
  assert.match(await js('2 + 2'), /4/);
  await js("document.getElementById('under').remove(); 1");
});

test('confirm dialogs are declined and reported', { skip }, async () => {
  const r = await click(await refOf('ask to confirm button'));
  assert.match(r.text, /confirm\("Are you sure\?"\) was answered automatically with false/);
  assert.equal(await js("document.getElementById('confirmed').textContent"), 'answer=false');
});

test('file_upload attaches a file and refuses paths outside allowed folders', { skip }, async () => {
  const file = join(out, 'note.txt');
  writeFileSync(file, 'hello upload');
  const ref = await refOf('attachment file upload');
  const r = await good('file_upload', { paths: [file], ref, tabId: tab });
  assert.match(r.text, /note\.txt/);
  await new Promise((res) => setTimeout(res, 150));
  assert.equal(await js("document.getElementById('fileinfo').textContent"), 'note.txt:12:text/plain:hello upload');
  const denied = await call('file_upload', { paths: ['/etc/hosts'], ref, tabId: tab });
  assert.ok(denied.isError);
  assert.match(denied.text, /outside the folders/);
});

test('drag sends a mouse sequence', { skip }, async () => {
  await good('computer', { action: 'scroll_to', ref: await refOf('drag here'), tabId: tab });
  const box = JSON.parse(await js("const r = document.getElementById('drag').getBoundingClientRect(); ({ x: r.left, y: r.top })"));
  const r = await good('computer', { action: 'left_click_drag', start_coordinate: [box.x + 20, box.y + 20], coordinate: [box.x + 220, box.y + 20], tabId: tab });
  assert.match(r.text, /Dragged from/);
  assert.equal(await js("document.getElementById('dragout').textContent"), 'dragged:200');
  assert.ok(Number(await js("document.getElementById('dragout').dataset.moves")) >= 5);
});

test('scrolling: wheel, inner scroller, keys, scroll_to', { skip }, async () => {
  await js('window.scrollTo(0, 0)');
  const info = JSON.parse(await js('({ w: innerWidth, h: innerHeight })'));
  const r = await good('computer', { action: 'scroll', coordinate: [info.w / 2, info.h / 2], scroll_direction: 'down', scroll_amount: 5, tabId: tab });
  assert.match(r.text, /Scrolled down/);
  assert.equal(await js('Math.round(scrollY)'), '500');
  await good('computer', { action: 'scroll_to', ref: await refOf('bottom marker'), tabId: tab });
  assert.ok(Number(await js('scrollY')) > 2000);
  await js('document.activeElement.blur(); 0');
  await good('computer', { action: 'key', text: 'Home', tabId: tab });
  assert.equal(await js('Math.round(scrollY)'), '0');
  assert.match(await js("document.getElementById('keys').textContent"), /\[Home\]/);
  await good('computer', { action: 'scroll_to', ref: await refOf('inner scroll content'), tabId: tab });
  await js("document.getElementById('scroller').scrollTop = 0");
  const inner = JSON.parse(await js("const r = document.getElementById('scroller').getBoundingClientRect(); ({ x: r.left + 50, y: r.top + 40 })"));
  await good('computer', { action: 'scroll', coordinate: [inner.x, inner.y], scroll_direction: 'down', scroll_amount: 2, tabId: tab });
  assert.equal(await js("document.getElementById('scroller').scrollTop"), '200');
  const edge = await good('computer', { action: 'scroll', coordinate: [info.w / 2, info.h / 2], scroll_direction: 'left', tabId: tab });
  assert.match(edge.text, /Nothing scrolled left/);
});

test('screenshot shows the viewport, aligned to page coordinates', { skip }, async (t) => {
  await js('window.scrollTo(0, 0)');
  const r = await good('computer', { action: 'screenshot', tabId: tab });
  const img = r.content.find((c) => c.type === 'image');
  assert.ok(img && img.data.length > 2000);
  assert.match(r.text, /ID: ss_\w+/);
  const cap = await s.capture(tab);
  const shot = await s.render(cap);
  if (cap.stale) {
    assert.match(r.text, /Warning: Safari is not painting this window/);
    return t.skip('The Safari test window is completely covered, so pixels cannot be checked. Leave part of it visible, or run with SAFARI_MCP_FOREGROUND=auto.');
  }
  assert.equal(shot.width, cap.info.w);
  assert.equal(shot.height, cap.info.h);
  const px = (x, y) => [...shot.img.data.subarray((y * shot.width + x) * 4, (y * shot.width + x) * 4 + 3)];
  // The capture is colour-managed, so check which channels dominate instead of exact values.
  const green = (p) => p[1] > 200 && p[2] < 130 && p[0] < 170;
  const magenta = (p) => p[0] > 200 && p[2] > 200 && p[1] < 150;
  assert.ok(green(px(8, 8)), `top-left marker was ${px(8, 8)}`);
  assert.ok(green(px(34, 34)), `top-left marker edge was ${px(34, 34)}`);
  assert.ok(!green(px(48, 48)), 'marker should end at 40px');
  assert.ok(magenta(px(shot.width - 20, shot.height - 30)), `bottom-right marker was ${px(shot.width - 20, shot.height - 30)}`);
  const scaled = await good('computer', { action: 'screenshot', tabId: tab, scale: 0.5 });
  assert.match(scaled.text, /multiply image positions by 2\.000/);
  const zoom = await good('computer', { action: 'zoom', region: [0, 0, 200, 100], tabId: tab, save_to_disk: true });
  assert.ok(zoom.content.some((c) => c.type === 'image'));
  assert.ok(existsSync(zoom.text.match(/Saved to (\S+)\./)[1]));
});

test('a screenshot reflects changes made just before it', { skip }, async (t) => {
  await js("document.getElementById('tl').style.background = '#0000ff'; 0");
  const cap = await s.capture(tab);
  if (cap.stale) return t.skip('The Safari test window is completely covered.');
  const shot = await s.render(cap);
  const p = [...shot.img.data.subarray((8 * shot.width + 8) * 4, (8 * shot.width + 8) * 4 + 3)];
  assert.ok(p[2] > 180 && p[0] < 80 && p[1] < 80, `expected blue, got ${p}`);
});

test('upload_image sends a stored screenshot to a file input', { skip }, async () => {
  const shot = await good('computer', { action: 'screenshot', tabId: tab });
  const id = shot.text.match(/ID: (ss_\w+)/)[1];
  await good('computer', { action: 'scroll_to', ref: await refOf('attachment file upload'), tabId: tab });
  const r = await good('upload_image', { imageId: id, ref: await refOf('attachment file upload'), tabId: tab, filename: 'shot.jpg' });
  assert.match(r.text, /shot\.jpg/);
  assert.equal(await js("document.getElementById('file').files[0].name"), 'shot.jpg');
  assert.ok(Number(await js("document.getElementById('file').files[0].size")) > 1000);
  const gone = await call('upload_image', { imageId: 'ss_missing', ref: 'ref_1', tabId: tab });
  assert.ok(gone.isError);
});

test('gif recording exports a real GIF', { skip }, async () => {
  await js('window.scrollTo(0, 0)');
  await good('gif_creator', { action: 'start_recording', tabId: tab });
  await good('computer', { action: 'screenshot', tabId: tab });
  await click(await refOf('full name field'));
  await good('computer', { action: 'type', text: '!', tabId: tab });
  const stopped = await good('gif_creator', { action: 'stop_recording', tabId: tab });
  assert.match(stopped.text, /3 frames/);
  const exp = await good('gif_creator', { action: 'export', tabId: tab, download: true, filename: 'demo.gif' });
  const path = exp.text.match(/to (\S+\.gif)/)[1];
  const gif = readFileSync(path);
  assert.equal(gif.toString('latin1', 0, 6), 'GIF89a');
  assert.ok(gif.length > 1500);
  assert.match(execFileSync('/usr/bin/sips', ['-g', 'pixelWidth', path]).toString(), /pixelWidth: \d{3}/);
  await good('gif_creator', { action: 'clear', tabId: tab });
  assert.ok((await call('gif_creator', { action: 'export', tabId: tab })).isError);
});

test('clicking a link navigates; back returns', { skip }, async () => {
  const r = await click(await refOf('go to page two link'));
  assert.match(r.text, /The page is now .*\/page2/);
  assert.equal(await js('document.title'), 'Page Two');
  // Safari slows timers a lot in windows it considers hidden, so poll for the delayed log.
  let logs;
  for (let i = 0; i < 30; i++) {
    logs = await good('read_console_messages', { tabId: tab, pattern: 'page2' });
    if (/page2 delayed log/.test(logs.text)) break;
    await new Promise((res) => setTimeout(res, 500));
  }
  assert.match(logs.text, /page2 delayed log/, 'console capture should be installed on pages reached by clicking');
  const text = await good('get_page_text', { tabId: tab });
  assert.match(text.text, /Source element: <article>/);
  assert.match(text.text, /pineapple/);
  assert.doesNotMatch(text.text, /Footer text/);
  const back = await good('navigate', { url: 'back', tabId: tab });
  assert.match(back.text, /Went back to/);
  assert.equal(await js('document.title'), 'Safari MCP Test');
  const stale = await call('computer', { action: 'left_click', ref: 'ref_99999', tabId: tab });
  assert.match(stale.text, /was not found/);
});

test('navigation edge cases', { skip }, async () => {
  const missing = await good('navigate', { url: base + '/nope', tabId: tab });
  assert.match(missing.text, /Navigated/);
  assert.equal(await js('document.body.textContent'), 'not found');
  const dead = await good('navigate', { url: 'http://127.0.0.1:9/', tabId: tab });
  assert.match(dead.text, /cannot be scripted|Navigated/);
  assert.ok((await call('navigate', { url: 'javascript:alert(1)', tabId: tab })).isError);
  assert.ok((await call('navigate', { url: 'back' })).isError);
  await good('navigate', { url: base + '/', tabId: tab });
  const hash = await good('navigate', { url: base + '/#bottom', tabId: tab });
  assert.match(hash.text, /#bottom/);
});

test('several tabs keep their IDs when one closes', { skip }, async () => {
  const made = await good('tabs_create_mcp', {});
  const second = Number(made.text.match(/Created tab (\d+)/)[1]);
  assert.notEqual(second, tab);
  await good('navigate', { url: base + '/page2', tabId: second });
  const third = Number((await good('tabs_create_mcp', {})).text.match(/Created tab (\d+)/)[1]);
  await good('navigate', { url: base + '/?third', tabId: third });
  assert.equal(await js('document.title', second), 'Page Two');
  const closed = await good('tabs_close_mcp', { tabId: second });
  assert.equal(JSON.parse(closed.text.slice(closed.text.indexOf('{'))).availableTabs.length, 2);
  assert.equal(await js('location.search', third), '?third');
  assert.equal(await js('document.title', tab), 'Safari MCP Test');
  assert.ok((await call('get_page_text', { tabId: second })).isError);
  await good('computer', { action: 'screenshot', tabId: third });
  await good('tabs_close_mcp', { tabId: third });
});

test('a tab closed behind the server\'s back is noticed', { skip }, async () => {
  const extra = Number((await good('tabs_create_mcp', {})).text.match(/Created tab (\d+)/)[1]);
  await good('navigate', { url: base + '/page2', tabId: extra });
  execFileSync('/usr/bin/osascript', ['-e', `tell application "Safari" to close tab 1 of window id ${s.state.windowId}`]);
  assert.equal(await js('document.title', extra), 'Page Two');
  assert.ok((await call('get_page_text', { tabId: tab })).isError);
  tab = extra;
  await good('navigate', { url: base + '/', tabId: tab });
});

test('browser_batch runs steps in order and stops on error', { skip }, async () => {
  const ref = await refOf('full name field');
  const r = await good('browser_batch', {
    actions: [
      { name: 'computer', input: { action: 'triple_click', ref, tabId: tab } },
      { name: 'computer', input: { action: 'type', text: 'Batch', tabId: tab } },
      { name: 'javascript_tool', input: { action: 'javascript_exec', text: "document.getElementById('fullname').value", tabId: tab } },
      { name: 'computer', input: { action: 'screenshot', tabId: tab, scale: 0.3 } }
    ]
  });
  assert.match(r.text, /\[3\/4\] javascript_tool: Batch/);
  assert.equal(r.content.filter((c) => c.type === 'image').length, 1);
  const bad = await call('browser_batch', {
    actions: [
      { name: 'find', input: { query: 'x' } },
      { name: 'navigate', input: { url: base + '/page2', tabId: tab } }
    ]
  });
  assert.ok(bad.isError);
  assert.match(bad.text, /tabId is required inside browser_batch/);
  assert.match(bad.text, /1 remaining action/);
  assert.equal(await js('document.title'), 'Safari MCP Test');
});

test('resize_window changes the viewport', { skip }, async () => {
  const r = await good('resize_window', { width: 900, height: 700, tabId: tab });
  assert.match(r.text, /The window is now 900x700/);
  assert.equal(await js('innerWidth'), '900');
  await good('resize_window', { width: 1280, height: 900, tabId: tab });
});

test('site rules block navigation and page access', { skip }, async () => {
  const guarded = new Session({ env: { SAFARI_MCP_BLOCKED_DOMAINS: 'blocked.test', SAFARI_MCP_ALLOWED_DOMAINS: '127.0.0.1' } });
  guarded.state = s.state;
  const r1 = await callTool(guarded, 'navigate', { url: 'https://blocked.test/', tabId: tab });
  assert.match(r1.content[0].text, /blocked by SAFARI_MCP_BLOCKED_DOMAINS/);
  const r2 = await callTool(guarded, 'navigate', { url: 'https://example.com/', tabId: tab });
  assert.match(r2.content[0].text, /not in SAFARI_MCP_ALLOWED_DOMAINS/);
  const ok = await callTool(guarded, 'get_page_text', { tabId: tab });
  assert.ok(!ok.isError);
  const strict = new Session({ env: { SAFARI_MCP_ALLOWED_DOMAINS: 'example.com' } });
  strict.state = s.state;
  const r3 = await callTool(strict, 'get_page_text', { tabId: tab });
  assert.ok(r3.isError);
  assert.match(r3.content[0].text, /not in SAFARI_MCP_ALLOWED_DOMAINS/);
});

test('the MCP server works over stdio', { skip }, async () => {
  const child = spawn(process.execPath, [BIN, 'serve'], { stdio: ['pipe', 'pipe', 'inherit'] });
  let buf = '';
  const waiting = new Map();
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i));
      buf = buf.slice(i + 1);
      const w = waiting.get(msg.id);
      if (w) { waiting.delete(msg.id); w(msg); }
    }
  });
  let id = 0;
  const rpc = (method, params) => new Promise((resolve) => {
    const n = ++id;
    waiting.set(n, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n');
  });
  try {
    const init = await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
    assert.equal(init.result.serverInfo.name, 'safari-mcp');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    assert.equal((await rpc('tools/list')).result.tools.length, 20);
    const nav = await rpc('tools/call', { name: 'navigate', arguments: { url: base + '/page2' } });
    assert.match(nav.result.content[0].text, /Page Two/);
    const tabId = JSON.parse(nav.result.content[0].text.slice(nav.result.content[0].text.indexOf('{'))).availableTabs[0].tabId;
    const shot = await rpc('tools/call', { name: 'computer', arguments: { action: 'screenshot', tabId, scale: 0.3 } });
    assert.equal(shot.result.content[1].type, 'image');
    assert.match(shot.result.content[1].mimeType, /^image\//);
    const closed = await rpc('tools/call', { name: 'tabs_close_mcp', arguments: { tabId } });
    assert.match(closed.result.content[0].text, /last tab/);
  } finally {
    child.stdin.end();
    await new Promise((r) => child.on('close', r));
  }
});

test('the CLI keeps a session between commands', { skip }, async () => {
  // Async on purpose: the test web server lives in this process and must keep answering.
  const cli = async (...args) => (await promisify(execFile)(process.execPath, [BIN, ...args, '--session', 'selftest'], { encoding: 'utf8' })).stdout;
  try {
    const nav = await cli('navigate', '--url', base + '/page2');
    assert.match(nav, /Page Two/);
    const tabId = JSON.parse(nav.slice(nav.indexOf('{'))).availableTabs[0].tabId;
    assert.match(await cli('get_page_text', '--tabId', String(tabId)), /pineapple/);
    assert.match(await cli('javascript_tool', '--action', 'javascript_exec', '--text', '6 * 7', '--tab-id', String(tabId)), /^42/);
    const file = join(out, 'cli.jpg');
    assert.match(await cli('computer', '--action', 'screenshot', '--tabId', String(tabId), '--out', file), /image saved to/);
    assert.ok(readFileSync(file).length > 500);
  } finally {
    assert.match(await cli('close'), /Closed|No window/);
  }
});
