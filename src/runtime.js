// The in-page runtime. pageRuntime is never called in Node: it is turned into source text and sent
// to Safari, so it must be self-contained and must not use eval (strict CSP pages block it).
/* eslint-disable */
export function pageRuntime(tabId, cfg) {
  if (window.__smcp && window.__smcp.v === 1) {
    window.__smcp.tabId = tabId;
    window.__smcp.cfg = cfg || {};
    return;
  }
  var S = {
    v: 1, tabId: tabId, cfg: cfg || {}, jobs: {}, ops: {},
    refs: new Map(), refOf: new WeakMap(), nextRef: 1,
    console: [], net: [], notes: [], hover: null
  };
  try {
    Object.defineProperty(window, '__smcp', { value: S, configurable: true, enumerable: false, writable: true });
  } catch (e) { window.__smcp = S; }

  // ---------- job protocol ----------
  S.errStr = function (e) {
    if (e && e.smcp) return e.message;
    if (e instanceof Error) return (e.name || 'Error') + ': ' + e.message;
    try { return String(e); } catch (x) { return 'Unknown error'; }
  };
  function fail(msg) { var e = new Error(msg); e.smcp = true; return e; }
  S.call = function (id, fn) {
    try {
      // The user pressed Stop on the bar: refuse this step, so the model stops and reports.
      if (S.stopRequested) {
        S.stopRequested = false;
        S.badgeDone();
        return JSON.stringify({ e: 'The user pressed Stop on the page. Stop what you are doing now, and tell them what you did so far.' });
      }
      S.working();
      var r = fn(S);
      if (r && typeof r.then === 'function') {
        S.jobs[id] = { p: 1 };
        r.then(function (v) { S.jobs[id] = { v: v === undefined ? null : v }; },
               function (e) { S.jobs[id] = { e: S.errStr(e) }; });
        return '{"p":1}';
      }
      return JSON.stringify({ v: r === undefined ? null : r });
    } catch (e) { return JSON.stringify({ e: S.errStr(e) }); }
  };
  S.poll = function (id) {
    var j = S.jobs[id];
    if (!j) return '{"gone":1}';
    if (j.p) return '{"p":1}';
    delete S.jobs[id];
    try { return JSON.stringify(j); } catch (e) { return JSON.stringify({ e: 'Result could not be serialized: ' + e }); }
  };
  function tick() {
    // Yields without setTimeout, which Safari throttles in windows that are covered.
    return new Promise(function (res) {
      var c = new MessageChannel();
      c.port1.onmessage = function () { res(); };
      c.port2.postMessage(0);
    });
  }

  // ---------- "Claude is working here" bar ----------
  // A bar at the top of the page and a glow around it while the model acts on this tab. It lives
  // in a closed shadow root, built with DOM calls only (no innerHTML or <style>), so page scripts
  // cannot reach it and strict CSP pages still show it. It never takes pointer hits from the
  // model's own clicks, is left out of page reading, and is hidden for screenshots.
  S.badge = null;
  S.quietUntil = 0;
  S.stopRequested = false;
  var CLAY = '#c96442';
  function css(el, props) { for (var k in props) el.style.setProperty(k, props[k], 'important'); return el; }
  function buildBadge() {
    var host = document.createElement('div');
    host.setAttribute('data-safari-sidekick', '');
    host.setAttribute('aria-hidden', 'false');
    css(host, { all: 'initial', position: 'fixed', inset: '0', 'z-index': '2147483647', 'pointer-events': 'none', display: 'block' });
    var root = host.attachShadow({ mode: 'closed' });
    var glow = css(document.createElement('div'), {
      position: 'fixed', inset: '0', 'pointer-events': 'none',
      'box-shadow': 'inset 0 0 0 2px ' + CLAY + ', inset 0 0 24px rgba(201, 100, 66, 0.35)'
    });
    var bar = css(document.createElement('div'), {
      position: 'fixed', top: '0', left: '50%', transform: 'translateX(-50%)', display: 'flex', 'align-items': 'center',
      gap: '10px', padding: '9px 10px 9px 16px', background: CLAY, color: '#ffffff', 'border-radius': '0 0 14px 14px',
      'box-shadow': '0 6px 20px rgba(0, 0, 0, 0.22)', font: '600 14px/1.2 -apple-system, BlinkMacSystemFont, "Helvetica Neue", sans-serif',
      'letter-spacing': '0', 'white-space': 'nowrap', 'pointer-events': 'none', 'user-select': 'none'
    });
    bar.setAttribute('role', 'status');
    var ns = 'http://www.w3.org/2000/svg';
    var icon = document.createElementNS(ns, 'svg');
    icon.setAttribute('viewBox', '0 0 16 16'); icon.setAttribute('width', '16'); icon.setAttribute('height', '16'); icon.setAttribute('aria-hidden', 'true');
    var arrow = document.createElementNS(ns, 'path');
    arrow.setAttribute('d', 'M4 1.5v11.2l2.9-2.6 1.9 4.3 2-0.9-1.9-4.2 3.9-0.2z');
    arrow.setAttribute('fill', '#ffffff');
    icon.appendChild(arrow);
    var label = document.createElement('span');
    label.textContent = 'Claude is working here';
    var stop = css(document.createElement('button'), {
      all: 'unset', 'pointer-events': 'auto', cursor: 'pointer', display: 'inline-flex', 'align-items': 'center', gap: '6px',
      padding: '5px 10px', 'border-radius': '8px', background: 'rgba(0, 0, 0, 0.18)', color: '#ffffff', font: '600 13px/1 -apple-system, BlinkMacSystemFont, sans-serif'
    });
    stop.type = 'button';
    stop.title = 'Stop Claude';
    stop.setAttribute('aria-label', 'Stop Claude');
    var sq = css(document.createElement('span'), { display: 'inline-block', width: '9px', height: '9px', background: '#ffffff', 'border-radius': '2px' });
    var st = document.createElement('span');
    st.textContent = 'Stop';
    stop.appendChild(sq); stop.appendChild(st);
    stop.addEventListener('click', function (ev) {
      ev.stopPropagation();
      S.stopRequested = true;
      label.textContent = 'Stopping';
      css(stop, { display: 'none' });
    }, true);
    bar.appendChild(icon); bar.appendChild(label); bar.appendChild(stop);
    root.appendChild(glow); root.appendChild(bar);
    return { host: host, label: label, stop: stop, timer: 0 };
  }
  S.working = function () {
    if (S.cfg.indicator === false || Date.now() < S.quietUntil) return;
    try {
      if (!S.badge) S.badge = buildBadge();
      var b = S.badge;
      if (!b.host.isConnected) (document.documentElement || document.body).appendChild(b.host);
      if (!S.stopRequested) { b.label.textContent = 'Claude is working here'; css(b.stop, { display: 'inline-flex' }); }
      css(b.host, { display: 'block' });
      clearTimeout(b.timer);
      // There is no "finished" signal from the model, so the bar leaves after a quiet spell.
      b.timer = setTimeout(S.badgeDone, 12000);
    } catch (e) {}
  };
  S.badgeDone = function () {
    if (S.badge) { clearTimeout(S.badge.timer); css(S.badge.host, { display: 'none' }); }
  };
  // Screenshots should show the page, not the bar: hide it for a moment.
  S.ops.quiet = function (a) {
    S.quietUntil = Date.now() + (a.ms || 4000);
    if (S.badge) css(S.badge.host, { display: 'none' });
    return true;
  };
  S.ops.badgeDone = function () { S.badgeDone(); return true; };
  function isBadge(el) { return !!(S.badge && el === S.badge.host); }

  // ---------- value display (javascript_tool) ----------
  S.show = function (v) {
    var LIMIT = 60000;
    function elDesc(el) {
      var h = el.outerHTML || '';
      return h.length > 400 ? h.slice(0, 400) + '...' : h;
    }
    var seen = [];
    function prep(x, depth) {
      if (x === undefined) return '[undefined]';
      if (x === null || typeof x === 'boolean' || typeof x === 'string') return x;
      if (typeof x === 'number') return isFinite(x) ? x : String(x);
      if (typeof x === 'bigint') return x.toString() + 'n';
      if (typeof x === 'symbol') return x.toString();
      if (typeof x === 'function') return '[Function ' + (x.name || 'anonymous') + ']';
      if (x instanceof Error) return (x.name || 'Error') + ': ' + x.message;
      if (typeof Node !== 'undefined' && x instanceof Node) {
        return x.nodeType === 1 ? elDesc(x) : x.nodeType === 9 ? '[Document ' + (x.URL || '') + ']' : '[' + x.nodeName + '] ' + (x.textContent || '').slice(0, 200);
      }
      if (x === window) return '[Window]';
      if (x instanceof Date) return isNaN(x) ? 'Invalid Date' : x.toISOString();
      if (x instanceof RegExp) return x.toString();
      if (seen.indexOf(x) >= 0) return '[Circular]';
      if (depth > 6) return '[Object]';
      seen.push(x);
      var out;
      var isList = Array.isArray(x) || (typeof x.length === 'number' && typeof x !== 'string' &&
        (x instanceof NodeList || x instanceof HTMLCollection || ArrayBuffer.isView(x)));
      if (isList) {
        out = [];
        for (var i = 0; i < x.length && i < 500; i++) out.push(prep(x[i], depth + 1));
        if (x.length > 500) out.push('... ' + (x.length - 500) + ' more');
      } else if (x instanceof Map) {
        out = { '[Map]': Array.from(x.entries()).slice(0, 200).map(function (p) { return [prep(p[0], depth + 1), prep(p[1], depth + 1)]; }) };
      } else if (x instanceof Set) {
        out = { '[Set]': Array.from(x.values()).slice(0, 200).map(function (p) { return prep(p, depth + 1); }) };
      } else {
        out = {};
        var n = 0;
        for (var k in x) {
          if (++n > 300) { out['...'] = 'more keys'; break; }
          try { out[k] = prep(x[k], depth + 1); } catch (e) { out[k] = '[Threw ' + e + ']'; }
        }
      }
      seen.pop();
      return out;
    }
    var s;
    if (v === undefined) s = 'undefined';
    else if (typeof v === 'string') s = v;
    else {
      try { var pv = prep(v, 0); s = typeof pv === 'string' ? pv : JSON.stringify(pv, null, 2); } catch (e) { s = String(v); }
    }
    if (s === undefined) s = 'undefined';
    if (s.length > LIMIT) s = s.slice(0, LIMIT) + '\n... (truncated, ' + s.length + ' characters in total)';
    return s;
  };

  // ---------- console and network capture ----------
  function logArg(a) {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return a.stack || (a.name + ': ' + a.message);
    try { var s = S.show(a); return s.length > 2000 ? s.slice(0, 2000) + '...' : s; } catch (e) { return String(a); }
  }
  function pushLog(level, text) {
    S.console.push({ level: level, text: text, ts: Date.now() });
    if (S.console.length > 2000) S.console.splice(0, S.console.length - 2000);
  }
  ['log', 'info', 'warn', 'error', 'debug'].forEach(function (level) {
    var orig = console[level];
    if (typeof orig !== 'function') return;
    console[level] = function () {
      try { pushLog(level, Array.prototype.map.call(arguments, logArg).join(' ')); } catch (e) {}
      return orig.apply(console, arguments);
    };
  });
  window.addEventListener('error', function (ev) {
    if (ev && ev.message) pushLog('exception', ev.message + (ev.filename ? ' (' + ev.filename + ':' + ev.lineno + ':' + ev.colno + ')' : ''));
    else if (ev && ev.target && ev.target !== window && (ev.target.src || ev.target.href)) pushLog('error', 'Failed to load resource: ' + (ev.target.src || ev.target.href));
  }, true);
  window.addEventListener('unhandledrejection', function (ev) {
    pushLog('exception', 'Unhandled promise rejection: ' + logArg(ev.reason));
  });

  function pushNet(rec) {
    S.net.push(rec);
    if (S.net.length > 2000) S.net.splice(0, S.net.length - 2000);
    return rec;
  }
  function absURL(u) { try { return new URL(u, location.href).href; } catch (e) { return String(u); } }
  if (typeof window.fetch === 'function') {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      var rec = null;
      try {
        var url = typeof input === 'string' ? input : (input && input.url) || String(input);
        var method = (init && init.method) || (input && input.method) || 'GET';
        rec = pushNet({ url: absURL(url), method: String(method).toUpperCase(), type: 'fetch', ts: Date.now(), t0: performance.now() });
      } catch (e) {}
      var p = origFetch.apply(this, arguments);
      if (rec) p.then(function (r) { rec.status = r.status; rec.dur = Math.round(performance.now() - rec.t0); },
                      function (e) { rec.error = S.errStr(e); rec.dur = Math.round(performance.now() - rec.t0); });
      return p;
    };
  }
  if (typeof XMLHttpRequest !== 'undefined') {
    var xo = XMLHttpRequest.prototype.open, xs = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      try { this.__smcpRec = { url: absURL(url), method: String(method).toUpperCase(), type: 'xhr' }; } catch (e) {}
      return xo.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      var rec = this.__smcpRec, x = this;
      if (rec) {
        rec.ts = Date.now(); rec.t0 = performance.now();
        pushNet(rec);
        x.addEventListener('loadend', function () {
          rec.status = x.status; rec.dur = Math.round(performance.now() - rec.t0);
          if (!x.status) rec.error = 'failed';
        });
      }
      return xs.apply(this, arguments);
    };
  }

  // Lets the server tell "this page is about to be replaced" apart from "nothing happened".
  window.addEventListener('beforeunload', function () { S.unloading = Date.now(); });
  window.addEventListener('pagehide', function () { S.unloading = Date.now(); });
  window.addEventListener('pageshow', function (ev) { if (ev.persisted) S.unloading = 0; });

  // Blocking dialogs would freeze Safari's scripting channel, so they are answered automatically.
  function dialogStub(kind, answer) {
    return function (msg) {
      var text = '[safari-mcp] ' + kind + '(' + JSON.stringify(msg === undefined ? '' : String(msg)) + ') was answered automatically with ' + JSON.stringify(answer);
      pushLog('warn', text);
      S.notes.push(text);
      return answer;
    };
  }
  var accept = S.cfg.dialogs === 'accept';
  try {
    window.alert = dialogStub('alert', undefined);
    window.confirm = dialogStub('confirm', accept);
    window.prompt = dialogStub('prompt', accept ? '' : null);
  } catch (e) {}

  // ---------- element helpers ----------
  S.ref = function (el) {
    var r = S.refOf.get(el);
    if (!r) {
      r = 'ref_' + S.nextRef++;
      S.refOf.set(el, r);
      S.refs.set(r, typeof WeakRef === 'function' ? new WeakRef(el) : { deref: function () { return el; } });
    }
    return r;
  };
  S.el = function (ref) {
    var w = S.refs.get(ref);
    var el = w && w.deref();
    if (!el || !el.isConnected) throw fail('Element ' + ref + ' was not found. The page may have changed, so call read_page or find again to get fresh references.');
    return el;
  };
  function styleOf(el) { try { return (el.ownerDocument.defaultView || window).getComputedStyle(el); } catch (e) { return null; } }
  function visible(el) {
    if (!el.isConnected) return false;
    var r = el.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) return false;
    var st = styleOf(el);
    return !st || (st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0');
  }
  var ROLE_BY_TAG = {
    A: 'link', BUTTON: 'button', SELECT: 'combobox', TEXTAREA: 'textbox', IMG: 'image', NAV: 'navigation',
    MAIN: 'main', HEADER: 'banner', FOOTER: 'contentinfo', ASIDE: 'complementary', UL: 'list', OL: 'list',
    LI: 'listitem', TABLE: 'table', TR: 'row', TD: 'cell', TH: 'columnheader', FORM: 'form', ARTICLE: 'article',
    SECTION: 'region', DIALOG: 'dialog', LABEL: 'label', P: 'paragraph', SUMMARY: 'button', OPTION: 'option',
    IFRAME: 'iframe', H1: 'heading', H2: 'heading', H3: 'heading', H4: 'heading', H5: 'heading', H6: 'heading',
    FIELDSET: 'group', LEGEND: 'legend', DETAILS: 'group', VIDEO: 'video', AUDIO: 'audio', CANVAS: 'canvas',
    SVG: 'image', PROGRESS: 'progressbar', METER: 'meter', BLOCKQUOTE: 'blockquote', PRE: 'code', CODE: 'code',
    HR: 'separator', FIGURE: 'figure', FIGCAPTION: 'caption', DT: 'term', DD: 'definition', CAPTION: 'caption'
  };
  var INPUT_ROLE = {
    button: 'button', submit: 'button', reset: 'button', image: 'button', checkbox: 'checkbox', radio: 'radio',
    range: 'slider', search: 'searchbox', number: 'spinbutton', file: 'file input', hidden: null
  };
  function roleOf(el) {
    var explicit = el.getAttribute && el.getAttribute('role');
    if (explicit) return explicit.split(' ')[0];
    var tag = el.tagName.toUpperCase();
    if (tag === 'INPUT') {
      var t = (el.getAttribute('type') || 'text').toLowerCase();
      return t in INPUT_ROLE ? INPUT_ROLE[t] : 'textbox';
    }
    if (tag === 'A') return el.hasAttribute('href') ? 'link' : 'generic';
    if (el.isContentEditable && !(el.parentElement && el.parentElement.isContentEditable)) return 'textbox';
    return ROLE_BY_TAG[tag] || 'generic';
  }
  var NAME_FROM_TEXT = { link: 1, button: 1, heading: 1, label: 1, paragraph: 1, option: 1, tab: 1, menuitem: 1, cell: 1, columnheader: 1, listitem: 1, checkbox: 1, radio: 1, switch: 1, legend: 1, caption: 1, term: 1, definition: 1, code: 1, blockquote: 1 };
  function squash(s, max) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    return s.length > max ? s.slice(0, max - 1) + '…' : s;
  }
  function ownText(el) {
    var s = '';
    for (var n = el.firstChild; n; n = n.nextSibling) if (n.nodeType === 3) s += n.nodeValue;
    return squash(s, 200);
  }
  function labelFor(el) {
    if (el.labels && el.labels.length) return squash(el.labels[0].textContent, 100);
    return '';
  }
  // Returns [name, fromText]: fromText means the name already covers the element's text.
  function nameOf(el, role) {
    var a = el.getAttribute('aria-label');
    if (a) return [squash(a, 120), false];
    var lb = el.getAttribute('aria-labelledby');
    if (lb) {
      var txt = lb.split(/\s+/).map(function (id) { var e = el.ownerDocument.getElementById(id); return e ? e.textContent : ''; }).join(' ');
      if (squash(txt, 1)) return [squash(txt, 120), false];
    }
    var tag = el.tagName.toUpperCase();
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') {
      var t = (el.getAttribute('type') || '').toLowerCase();
      if (tag === 'INPUT' && (t === 'submit' || t === 'button' || t === 'reset')) return [squash(el.value || t, 100), false];
      return [labelFor(el) || squash(el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('name') || '', 100), false];
    }
    if (tag === 'IMG') return [squash(el.getAttribute('alt') || el.getAttribute('title') || '', 100), false];
    if (tag === 'IFRAME') return [squash(el.getAttribute('title') || el.getAttribute('src') || '', 100), false];
    if (NAME_FROM_TEXT[role]) {
      var tx = squash(el.innerText !== undefined ? el.innerText : el.textContent, role === 'paragraph' || role === 'code' || role === 'blockquote' ? 300 : 120);
      if (tx) return [tx, true];
    }
    var title = el.getAttribute('title');
    if (title) return [squash(title, 100), false];
    return ['', false];
  }
  var INTERACTIVE_ROLES = { button: 1, link: 1, checkbox: 1, radio: 1, tab: 1, menuitem: 1, menuitemcheckbox: 1, menuitemradio: 1, switch: 1, option: 1, combobox: 1, textbox: 1, searchbox: 1, slider: 1, spinbutton: 1, listbox: 1, treeitem: 1, 'file input': 1 };
  function interactive(el, role) {
    var tag = el.tagName.toUpperCase();
    if (tag === 'INPUT') return (el.getAttribute('type') || '').toLowerCase() !== 'hidden';
    if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'SUMMARY') return true;
    if (tag === 'A') return el.hasAttribute('href');
    if (INTERACTIVE_ROLES[role]) return true;
    if (el.hasAttribute('onclick') || el.hasAttribute('contenteditable')) return true;
    var ti = el.getAttribute('tabindex');
    if (ti !== null && Number(ti) >= 0) return true;
    if (tag === 'LABEL' || tag === 'VIDEO' || tag === 'AUDIO') return true;
    return false;
  }
  function pointerCursor(el) {
    var st = styleOf(el);
    if (!st || st.cursor !== 'pointer') return false;
    var p = el.parentElement, ps = p && styleOf(p);
    return !(ps && ps.cursor === 'pointer');
  }
  function describe(el) {
    var role = roleOf(el) || 'generic';
    var nm = nameOf(el, role)[0] || ownText(el);
    return { tag: el.tagName.toLowerCase(), role: role, name: nm };
  }
  function label(el) {
    var d = describe(el);
    return d.role + (d.name ? ' "' + squash(d.name, 60) + '"' : ' <' + d.tag + '>');
  }
  function attrsOf(el, role) {
    var out = '';
    var tag = el.tagName.toUpperCase();
    function add(k, v) { out += ' ' + k + '="' + squash(v, 120).replace(/"/g, "'") + '"'; }
    if (tag === 'A' && el.getAttribute('href')) add('href', el.getAttribute('href'));
    if (tag === 'INPUT') {
      var t = (el.getAttribute('type') || 'text').toLowerCase();
      add('type', t);
      if (t === 'checkbox' || t === 'radio') { if (el.checked) out += ' checked'; }
      else if (t !== 'password' && t !== 'file' && el.value) add('value', el.value);
      if (el.placeholder) add('placeholder', el.placeholder);
    }
    if (tag === 'TEXTAREA' && el.value) add('value', el.value);
    if (tag === 'SELECT') {
      var o = el.selectedOptions && el.selectedOptions[0];
      if (o) add('value', o.textContent);
    }
    if (tag === 'IMG' && el.getAttribute('src') && !el.getAttribute('alt')) add('src', el.getAttribute('src'));
    if (role === 'heading') { var m = tag.match(/^H(\d)$/); if (m) add('level', m[1]); }
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') out += ' disabled';
    var ex = el.getAttribute('aria-expanded'); if (ex) add('expanded', ex);
    var sel = el.getAttribute('aria-selected'); if (sel === 'true') out += ' selected';
    var ck = el.getAttribute('aria-checked'); if (ck) add('checked', ck);
    if (tag === 'OPTION' && el.selected) out += ' selected';
    return out;
  }
  var SKIP = { SCRIPT: 1, STYLE: 1, NOSCRIPT: 1, TEMPLATE: 1, HEAD: 1, META: 1, LINK: 1, TITLE: 1, BR: 1, WBR: 1, PATH: 1, DEFS: 1, G: 1 };
  function childrenOf(el) {
    var kids = [];
    var root = el.shadowRoot;
    var i;
    if (root) for (i = 0; i < root.children.length; i++) kids.push(root.children[i]);
    if (el.tagName === 'IFRAME') {
      try { if (el.contentDocument && el.contentDocument.body) kids.push(el.contentDocument.body); } catch (e) {}
    } else if (el.tagName !== 'svg' && el.tagName !== 'SVG') {
      for (i = 0; i < el.children.length; i++) kids.push(el.children[i]);
    }
    return kids;
  }

  // ---------- reading the page ----------
  S.ops.info = function () {
    return {
      url: location.href, title: document.title, ready: document.readyState,
      w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio || 1,
      sx: Math.round(window.scrollX), sy: Math.round(window.scrollY),
      ow: window.outerWidth, oh: window.outerHeight,
      vis: document.visibilityState
    };
  };
  // Resolves once the browser has painted the current state, or reports that it is not painting.
  S.ops.painted = function (a) {
    return new Promise(function (res) {
      var n = 0;
      function frame() { if (++n >= 2) res({ painted: true, vis: document.visibilityState }); else requestAnimationFrame(frame); }
      requestAnimationFrame(frame);
      setTimeout(function () { res({ painted: false, vis: document.visibilityState }); }, a.wait || 400);
    });
  };
  S.ops.readPage = function (a) {
    var onlyInteractive = a.filter === 'interactive';
    var maxDepth = a.depth > 0 ? a.depth : 15;
    var maxChars = a.maxChars > 0 ? a.maxChars : 50000;
    var lines = [];
    var total = 0;
    var start = a.refId ? S.el(a.refId) : document.body || document.documentElement;
    function walk(el, depth, textTaken) {
      var tag = el.tagName.toUpperCase();
      if (SKIP[tag] || isBadge(el)) return;
      var st = styleOf(el);
      if (st && st.display === 'none') return;
      if (el.getAttribute('aria-hidden') === 'true' && onlyInteractive) return;
      var role = roleOf(el);
      if (role === null) return;
      var isInt = interactive(el, role) || (role === 'generic' && pointerCursor(el));
      var emit, nm = ['', false];
      if (onlyInteractive) {
        emit = isInt && visible(el);
        if (emit) nm = nameOf(el, role);
        if (emit && !nm[0]) nm = [squash(el.innerText || el.textContent, 100), true];
      } else {
        nm = nameOf(el, role);
        if (role === 'generic') {
          var t = textTaken ? '' : ownText(el);
          emit = isInt || !!t || !!nm[0];
          if (!nm[0] && t) nm = [t, false];
          if (isInt && !nm[0]) nm = [squash(el.innerText || el.textContent, 100), true];
        } else emit = true;
        if (textTaken && nm[1] && !isInt && role !== 'heading') emit = false;
      }
      var next = depth;
      if (emit) {
        if (depth > maxDepth) return;
        var line = new Array(depth + 1).join(' ') + role + (nm[0] ? ' "' + nm[0].replace(/"/g, "'") + '"' : '') + ' [' + S.ref(el) + ']' + attrsOf(el, role);
        lines.push(line);
        total += line.length + 1;
        next = depth + 1;
      }
      var kids = childrenOf(el);
      var taken = textTaken || (emit && nm[1]);
      for (var i = 0; i < kids.length; i++) walk(kids[i], next, taken);
    }
    walk(start, 0, false);
    var text = lines.join('\n');
    var note = '';
    if (text.length > maxChars) {
      var cut = text.lastIndexOf('\n', maxChars);
      text = text.slice(0, cut > 0 ? cut : maxChars);
      note = 'Output truncated at ' + maxChars + ' of ' + total + ' characters. Pass a larger max_chars, a smaller depth, filter "interactive", or a ref_id to read part of the page.';
    }
    return { text: text, note: note, w: window.innerWidth, h: window.innerHeight };
  };
  S.ops.text = function () {
    var pick = null, best = 0;
    var cands = document.querySelectorAll('article, main, [role="main"], [role="article"], .post-content, .article-body, #content, .content');
    for (var i = 0; i < cands.length; i++) {
      var len = (cands[i].innerText || '').length;
      if (len > best) { best = len; pick = cands[i]; }
    }
    var body = document.body;
    var whole = body ? (body.innerText || body.textContent || '') : '';
    var text = pick && best > 500 && best > whole.length * 0.25 ? pick.innerText : whole;
    text = String(text).replace(/\n{3,}/g, '\n\n').trim();
    var LIMIT = 200000, cutNote = '';
    if (text.length > LIMIT) { cutNote = 'Text truncated at ' + LIMIT + ' of ' + text.length + ' characters.'; text = text.slice(0, LIMIT); }
    return { title: document.title, url: location.href, text: text, note: cutNote, source: pick && text !== whole ? pick.tagName.toLowerCase() : 'body' };
  };
  var STOP = { the: 1, a: 1, an: 1, of: 1, to: 1, 'for': 1, 'in': 1, on: 1, at: 1, and: 1, or: 1, 'with': 1, that: 1, 'this': 1, is: 1, containing: 1, contains: 1, element: 1, elements: 1, labeled: 1, labelled: 1, called: 1, named: 1, says: 1, which: 1, all: 1, any: 1, 'from': 1, by: 1, it: 1, page: 1 };
  var HINTS = [
    [/^(button|btn|buttons)$/, function (r, el) { return r === 'button' || r === 'menuitem' || r === 'tab'; }],
    [/^(link|links|anchor|url)$/, function (r) { return r === 'link'; }],
    [/^(input|field|fields|textbox|box|bar|textarea|entry)$/, function (r) { return r === 'textbox' || r === 'searchbox' || r === 'combobox' || r === 'spinbutton'; }],
    [/^(search|find)$/, function (r, el) { return r === 'searchbox' || /search|query|\bq\b/i.test((el.getAttribute('name') || '') + ' ' + (el.id || '') + ' ' + (el.getAttribute('placeholder') || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('type') || '')); }],
    [/^(checkbox|checkboxes|check|toggle|switch)$/, function (r) { return r === 'checkbox' || r === 'switch'; }],
    [/^(radio)$/, function (r) { return r === 'radio'; }],
    [/^(dropdown|select|menu|combobox|picker)$/, function (r) { return r === 'combobox' || r === 'listbox' || r === 'menu' || r === 'menuitem'; }],
    [/^(image|images|img|picture|photo|icon|logo)$/, function (r) { return r === 'image'; }],
    [/^(heading|headline|title|header)$/, function (r) { return r === 'heading'; }],
    [/^(form)$/, function (r) { return r === 'form'; }],
    [/^(video|player)$/, function (r) { return r === 'video'; }],
    [/^(nav|navigation|navbar)$/, function (r) { return r === 'navigation'; }],
    [/^(upload|file|attachment)$/, function (r) { return r === 'file input'; }],
    [/^(password)$/, function (r, el) { return el.getAttribute('type') === 'password'; }],
    [/^(email)$/, function (r, el) { return el.getAttribute('type') === 'email' || /email/i.test(el.getAttribute('name') || ''); }],
    [/^(login|signin|sign)$/, function (r, el) { return /log.?in|sign.?in/i.test((el.innerText || el.value || '') + ' ' + (el.id || '')); }]
  ];
  S.ops.find = function (a) {
    var q = String(a.query || '').toLowerCase();
    var phrase = q.replace(/["']/g, '').trim();
    var words = q.split(/[^a-z0-9@._-]+/).filter(function (w) { return w && !STOP[w]; });
    var results = [];
    var all = [];
    (function collect(el) {
      var tag = el.tagName.toUpperCase();
      if (SKIP[tag] || isBadge(el)) return;
      all.push(el);
      var kids = childrenOf(el);
      for (var i = 0; i < kids.length; i++) collect(kids[i]);
    })(document.body || document.documentElement);
    for (var i = 0; i < all.length; i++) {
      var el = all[i];
      var tag = el.tagName.toLowerCase();
      var role = roleOf(el);
      if (role === null) continue;
      var isInt = interactive(el, role);
      var own = ownText(el);
      var nm = nameOf(el, role);
      if (role === 'generic' && !isInt && !own && !nm[0]) continue;
      if (!visible(el)) continue;
      var name = nm[0] || own;
      var hay = (name + ' ' + own + ' ' + (el.getAttribute('placeholder') || '') + ' ' + (el.getAttribute('title') || '') + ' ' +
        (el.getAttribute('alt') || '') + ' ' + (el.value && el.type !== 'password' ? el.value : '')).toLowerCase();
      var meta = ((el.id || '') + ' ' + (el.getAttribute('name') || '') + ' ' + (typeof el.className === 'string' ? el.className : '') + ' ' +
        (el.getAttribute('type') || '') + ' ' + (el.getAttribute('href') || '') + ' ' + role + ' ' + tag).toLowerCase();
      var score = 0, matched = 0;
      for (var w = 0; w < words.length; w++) {
        var word = words[w], hit = false;
        for (var h = 0; h < HINTS.length; h++) {
          if (HINTS[h][0].test(word) && HINTS[h][1](role, el)) { score += 4; hit = true; }
        }
        if (hay.indexOf(word) >= 0) { score += 3; hit = true; }
        else if (meta.indexOf(word) >= 0) { score += 1.5; hit = true; }
        if (hit) matched++;
      }
      if (!matched) continue;
      if (phrase.length > 2 && hay.indexOf(phrase) >= 0) score += 6;
      score *= matched / Math.max(1, words.length);
      if (isInt) score += 1;
      if (role === 'generic') score -= 1;
      score -= Math.min(2, name.length / 150);
      if (score <= 0) continue;
      results.push({ el: el, role: role, name: name, score: score });
    }
    results.sort(function (x, y) { return y.score - x.score; });
    // Drop ancestors that only repeat a better-scoring descendant.
    var kept = [];
    for (var k = 0; k < results.length && kept.length < 60; k++) {
      var r = results[k], dup = false;
      for (var j = 0; j < kept.length; j++) {
        if (r.el.contains(kept[j].el) && r.role === 'generic') { dup = true; break; }
      }
      if (!dup) kept.push(r);
    }
    var top = kept.slice(0, 20).map(function (r) {
      var b = r.el.getBoundingClientRect();
      return {
        ref: S.ref(r.el), role: r.role, name: squash(r.name, 100), attrs: attrsOf(r.el, r.role).trim(),
        x: Math.round(b.left + b.width / 2), y: Math.round(b.top + b.height / 2),
        inView: b.bottom > 0 && b.top < window.innerHeight && b.right > 0 && b.left < window.innerWidth
      };
    });
    return { matches: top, more: kept.length > 20 };
  };

  // ---------- pointer ----------
  function deepFromPoint(x, y) {
    // The bar's Stop button is the only part that takes pointer hits; keep it out of the model's own.
    var hide = S.badge && S.badge.host.isConnected;
    if (hide) S.badge.host.style.setProperty('visibility', 'hidden', 'important');
    var doc = document, el = doc.elementFromPoint(x, y), ox = 0, oy = 0;
    if (hide) S.badge.host.style.removeProperty('visibility');
    for (var guard = 0; el && guard < 20; guard++) {
      if (el.shadowRoot && el.shadowRoot.elementFromPoint) {
        var inner = el.shadowRoot.elementFromPoint(x - ox, y - oy);
        if (inner && inner !== el) { el = inner; continue; }
      }
      if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
        var d = null;
        try { d = el.contentDocument; } catch (e) {}
        if (d) {
          var r = el.getBoundingClientRect();
          var nx = ox + r.left + el.clientLeft, ny = oy + r.top + el.clientTop;
          var hit = d.elementFromPoint(x - nx, y - ny);
          if (hit) { ox = nx; oy = ny; el = hit; continue; }
        }
      }
      break;
    }
    return { el: el || document.body || document.documentElement, x: x - ox, y: y - oy };
  }
  function resolveTarget(a) {
    if (a.ref) {
      var el = S.el(a.ref);
      var r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > window.innerHeight || r.right < 0 || r.left > window.innerWidth) {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
        r = el.getBoundingClientRect();
      }
      var cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      var hit = el.ownerDocument === document ? deepFromPoint(cx, cy) : null;
      if (hit && hit.el && (el === hit.el || el.contains(hit.el))) return { el: hit.el, x: hit.x, y: hit.y, vx: cx, vy: cy };
      return { el: el, x: cx, y: cy, vx: cx, vy: cy };
    }
    if (!a.coordinate || a.coordinate.length !== 2) throw fail('Provide a coordinate [x, y] or a ref.');
    var p = deepFromPoint(a.coordinate[0], a.coordinate[1]);
    p.vx = a.coordinate[0]; p.vy = a.coordinate[1];
    return p;
  }
  function mods(s) {
    var m = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
    String(s || '').toLowerCase().split('+').forEach(function (k) {
      k = k.trim();
      if (k === 'ctrl' || k === 'control') m.ctrlKey = true;
      else if (k === 'shift') m.shiftKey = true;
      else if (k === 'alt' || k === 'option' || k === 'opt') m.altKey = true;
      else if (k === 'cmd' || k === 'meta' || k === 'command' || k === 'win' || k === 'windows' || k === 'super') m.metaKey = true;
    });
    return m;
  }
  function fire(el, type, p, o) {
    var W = (el.ownerDocument || el).defaultView || window;
    var isPtr = type.indexOf('pointer') === 0;
    var noBubble = /enter$|leave$/.test(type);
    var init = {
      bubbles: !noBubble, cancelable: !noBubble, composed: true, view: W,
      clientX: p.x, clientY: p.y, screenX: p.x + (window.screenX || 0), screenY: p.y + (window.screenY || 0),
      button: o.button || 0, buttons: o.buttons || 0, detail: o.detail || 0,
      ctrlKey: !!o.ctrlKey, shiftKey: !!o.shiftKey, altKey: !!o.altKey, metaKey: !!o.metaKey,
      relatedTarget: o.related || null
    };
    var ev;
    if (isPtr && W.PointerEvent) {
      init.pointerId = 1; init.pointerType = 'mouse'; init.isPrimary = true; init.width = 1; init.height = 1;
      init.pressure = init.buttons ? 0.5 : 0;
      ev = new W.PointerEvent(type, init);
    } else if (type === 'wheel') {
      init.deltaX = o.dx || 0; init.deltaY = o.dy || 0; init.deltaMode = 0;
      ev = new W.WheelEvent(type, init);
    } else ev = new W.MouseEvent(type, init);
    return el.dispatchEvent(ev);
  }
  function ancestors(el) {
    var out = [];
    for (var n = el; n && n.nodeType === 1; n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null) out.push(n);
    return out;
  }
  function moveTo(t, o) {
    var prev = S.hover && S.hover.isConnected ? S.hover : null;
    if (prev !== t.el) {
      var was = prev ? ancestors(prev) : [], now = ancestors(t.el);
      if (prev) {
        fire(prev, 'pointerout', t, { related: t.el }); fire(prev, 'mouseout', t, { related: t.el });
        was.forEach(function (n) { if (now.indexOf(n) < 0) { fire(n, 'pointerleave', t, { related: t.el }); fire(n, 'mouseleave', t, { related: t.el }); } });
      }
      fire(t.el, 'pointerover', t, { related: prev }); fire(t.el, 'mouseover', t, { related: prev });
      now.slice().reverse().forEach(function (n) { if (was.indexOf(n) < 0) { fire(n, 'pointerenter', t, { related: prev }); fire(n, 'mouseenter', t, { related: prev }); } });
      S.hover = t.el;
    }
    fire(t.el, 'pointermove', t, o || {}); fire(t.el, 'mousemove', t, o || {});
  }
  var FOCUSABLE = 'input:not([type="hidden"]), textarea, select, button, a[href], summary, [tabindex], [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], audio[controls], video[controls]';
  function focusTarget(el) {
    for (var n = el; n && n.nodeType === 1; n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null) {
      if (n.matches && n.matches(FOCUSABLE) && !n.disabled) return n;
      if (n.isContentEditable && !(n.parentElement && n.parentElement.isContentEditable)) return n;
    }
    return null;
  }
  function deepActive() {
    var el = document.activeElement;
    for (var g = 0; el && g < 20; g++) {
      if (el.shadowRoot && el.shadowRoot.activeElement) { el = el.shadowRoot.activeElement; continue; }
      if (el.tagName === 'IFRAME') {
        try { if (el.contentDocument && el.contentDocument.activeElement) { el = el.contentDocument.activeElement; continue; } } catch (e) {}
      }
      break;
    }
    return el;
  }
  var TEXT_TYPES = { text: 1, search: 1, url: 1, tel: 1, password: 1, email: 1, number: 1, '': 1 };
  function isTextInput(el) {
    if (!el || !el.tagName) return false;
    if (el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && !!TEXT_TYPES[(el.getAttribute('type') || '').toLowerCase()];
  }
  function editable(el) { return !!el && (isTextInput(el) || el.isContentEditable); }
  function setFocus(t) {
    var f = focusTarget(t.el);
    var active = deepActive();
    if (f) {
      if (f !== active) {
        try { f.focus({ preventScroll: true }); } catch (e) {}
        if (isTextInput(f)) {
          try { var n = f.value.length; f.setSelectionRange(n, n); } catch (e) {}
        }
      }
      if (f.isContentEditable) {
        try {
          var d = f.ownerDocument, range = d.caretRangeFromPoint ? d.caretRangeFromPoint(t.x, t.y) : null;
          if (range && f.contains(range.startContainer)) {
            var sel = d.defaultView.getSelection(); sel.removeAllRanges(); sel.addRange(range);
          }
        } catch (e) {}
      }
    } else if (active && active !== document.body && active.blur) {
      try { active.blur(); } catch (e) {}
    }
    return f;
  }
  function takeNotes() { var n = S.notes.slice(); S.notes.length = 0; return n; }

  S.ops.click = function (a) {
    var t = resolveTarget(a);
    var m = mods(a.modifiers);
    var button = a.button === 'right' ? 2 : 0;
    var count = a.count || 1;
    var el = t.el;
    var notes = [];
    function o(extra) { var r = { button: button, ctrlKey: m.ctrlKey, shiftKey: m.shiftKey, altKey: m.altKey, metaKey: m.metaKey }; for (var k in extra) r[k] = extra[k]; return r; }
    moveTo(t, o({}));
    for (var i = 1; i <= count; i++) {
      var held = button === 2 ? 2 : 1;
      fire(el, 'pointerdown', t, o({ buttons: held, detail: i }));
      var ok = fire(el, 'mousedown', t, o({ buttons: held, detail: i }));
      if (ok) setFocus(t);
      if (button === 2) fire(el, 'contextmenu', t, o({ buttons: 2 }));
      if (!el.isConnected) break;
      fire(el, 'pointerup', t, o({ detail: i }));
      fire(el, 'mouseup', t, o({ detail: i }));
      if (button === 0) fire(el, 'click', t, o({ detail: i }));
      if (!el.isConnected) break;
    }
    if (button === 0 && count === 2 && el.isConnected) fire(el, 'dblclick', t, o({ detail: 2 }));
    if (button === 0 && count >= 2 && el.isConnected) {
      // Real double and triple clicks select text, so mirror that.
      var f = focusTarget(el);
      try {
        if (f && isTextInput(f)) f.select();
        else if (count === 3) {
          var block = el.closest ? (el.closest('p, li, h1, h2, h3, h4, h5, h6, td, th, pre, blockquote, div') || el) : el;
          var range = el.ownerDocument.createRange();
          range.selectNodeContents(f && f.isContentEditable ? (f.contains(block) ? block : f) : block);
          var sel = el.ownerDocument.defaultView.getSelection(); sel.removeAllRanges(); sel.addRange(range);
        }
      } catch (e) {}
    }
    var tag = el.tagName.toUpperCase();
    if (tag === 'SELECT' || (tag === 'OPTION')) notes.push('Safari cannot open a native dropdown from a script. Use form_input with this element to choose an option.');
    if (tag === 'INPUT' && el.type === 'file') notes.push('File pickers cannot be driven. Use file_upload with this element instead.');
    if (el.ownerDocument === document && (tag === 'IFRAME')) notes.push('This point is inside a cross-origin frame, which scripts cannot reach.');
    return { target: label(focusTarget(el) || el), x: Math.round(t.vx), y: Math.round(t.vy), notes: notes.concat(takeNotes()) };
  };
  S.ops.hover = function (a) {
    var t = resolveTarget(a);
    moveTo(t, {});
    return { target: label(t.el), x: Math.round(t.vx), y: Math.round(t.vy) };
  };
  function scrollerAt(el, dx, dy) {
    for (var n = el; n && n.nodeType === 1; n = n.parentElement || (n.getRootNode && n.getRootNode().host) || null) {
      if (n === document.body || n === document.documentElement) break;
      var st = styleOf(n);
      if (!st) continue;
      var canY = dy && /auto|scroll|overlay/.test(st.overflowY) && n.scrollHeight > n.clientHeight + 1;
      var canX = dx && /auto|scroll|overlay/.test(st.overflowX) && n.scrollWidth > n.clientWidth + 1;
      if (canY) { if (dy > 0 ? n.scrollTop + n.clientHeight < n.scrollHeight - 1 : n.scrollTop > 0) return n; }
      if (canX) { if (dx > 0 ? n.scrollLeft + n.clientWidth < n.scrollWidth - 1 : n.scrollLeft > 0) return n; }
    }
    return el.ownerDocument.scrollingElement || document.scrollingElement || document.documentElement;
  }
  function scrollByInstant(node, dx, dy) {
    try { node.scrollBy({ left: dx, top: dy, behavior: 'instant' }); } catch (e) { node.scrollLeft += dx; node.scrollTop += dy; }
  }
  S.ops.scroll = function (a) {
    var t = resolveTarget(a);
    var amount = (a.amount || 3) * 100;
    var dx = a.direction === 'left' ? -amount : a.direction === 'right' ? amount : 0;
    var dy = a.direction === 'up' ? -amount : a.direction === 'down' ? amount : 0;
    var proceed = fire(t.el, 'wheel', t, { dx: dx, dy: dy });
    var node = scrollerAt(t.el, dx, dy);
    var bx = node.scrollLeft, by = node.scrollTop;
    if (proceed) scrollByInstant(node, dx, dy);
    return {
      moved: Math.round(node.scrollLeft - bx) + ',' + Math.round(node.scrollTop - by),
      handled: !proceed, sx: Math.round(window.scrollX), sy: Math.round(window.scrollY),
      maxY: Math.max(0, Math.round((document.scrollingElement || document.documentElement).scrollHeight - window.innerHeight))
    };
  };
  S.ops.scrollTo = function (a) {
    var el = S.el(a.ref);
    el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    var r = el.getBoundingClientRect();
    return { target: label(el), x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  };
  S.ops.drag = async function (a) {
    var from = deepFromPoint(a.start[0], a.start[1]);
    var m = mods(a.modifiers);
    var src = from.el;
    moveTo(from, m);
    fire(src, 'pointerdown', from, { buttons: 1, detail: 1 });
    var ok = fire(src, 'mousedown', from, { buttons: 1, detail: 1 });
    if (ok) setFocus(from);
    var dragEl = src.closest ? src.closest('[draggable="true"]') : null;
    var dt = null, W = window;
    function dragEv(el, type, p) {
      var ev = new W.DragEvent(type, { bubbles: true, cancelable: true, composed: true, view: W, clientX: p.x, clientY: p.y, dataTransfer: dt, buttons: 1 });
      return el.dispatchEvent(ev);
    }
    if (dragEl && W.DragEvent && W.DataTransfer) {
      try { dt = new W.DataTransfer(); } catch (e) { dt = null; }
      if (dt && !dragEv(dragEl, 'dragstart', from)) dt = null;
    }
    var steps = 8, last = from, over = null;
    for (var i = 1; i <= steps; i++) {
      await tick();
      var x = a.start[0] + (a.end[0] - a.start[0]) * i / steps, y = a.start[1] + (a.end[1] - a.start[1]) * i / steps;
      var p = deepFromPoint(x, y);
      if (dt) {
        dragEv(dragEl, 'drag', p);
        if (over !== p.el) { if (over) dragEv(over, 'dragleave', p); dragEv(p.el, 'dragenter', p); over = p.el; }
        dragEv(p.el, 'dragover', p);
      } else {
        // While a button is held the pointer is captured in practice, so keep feeding the source too.
        fire(p.el, 'pointermove', p, { buttons: 1 }); fire(p.el, 'mousemove', p, { buttons: 1 });
        if (p.el !== src && src.isConnected && !src.contains(p.el) && !p.el.contains(src)) {
          fire(src.ownerDocument, 'pointermove', p, { buttons: 1 }); fire(src.ownerDocument, 'mousemove', p, { buttons: 1 });
        }
      }
      last = p;
    }
    await tick();
    if (dt) { dragEv(last.el, 'drop', last); dragEv(dragEl, 'dragend', last); }
    fire(last.el, 'pointerup', last, {}); fire(last.el, 'mouseup', last, {});
    S.hover = last.el;
    return { from: label(src), to: label(last.el), html5: !!dt, notes: takeNotes() };
  };
  S.ops.rect = function (a) {
    var el = S.el(a.ref);
    var r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };

  // ---------- keyboard ----------
  function inputEvent(el, type, inputType, data) {
    var W = el.ownerDocument.defaultView || window;
    var ev;
    try { ev = new W.InputEvent(type, { bubbles: true, cancelable: type === 'beforeinput', composed: true, inputType: inputType, data: data === undefined ? null : data }); }
    catch (e) { ev = new W.Event(type, { bubbles: true, cancelable: type === 'beforeinput' }); }
    return el.dispatchEvent(ev);
  }
  function nativeSet(el, value) {
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
    var W = el.ownerDocument.defaultView;
    if (W && W !== window) proto = el.tagName === 'TEXTAREA' ? W.HTMLTextAreaElement.prototype : el.tagName === 'SELECT' ? W.HTMLSelectElement.prototype : W.HTMLInputElement.prototype;
    var d = Object.getOwnPropertyDescriptor(proto, 'value');
    if (d && d.set) d.set.call(el, value); else el.value = value;
  }
  function selRange(el) {
    try {
      if (typeof el.selectionStart === 'number') return [el.selectionStart, el.selectionEnd];
    } catch (e) {}
    return [el.value.length, el.value.length];
  }
  // Inserts text at the caret of the focused editable element. Returns false if nothing is editable.
  function insertText(el, text) {
    if (!editable(el) || el.disabled || el.readOnly) return false;
    var d = el.ownerDocument;
    if (isTextInput(el)) {
      var before = el.value;
      var done = false;
      try { done = d.execCommand('insertText', false, text) && el.value !== before; } catch (e) {}
      if (!done && el.value === before) {
        if (!inputEvent(el, 'beforeinput', 'insertText', text)) return true;
        var r = selRange(el);
        var max = el.maxLength > 0 ? el.maxLength : Infinity;
        var next = (before.slice(0, r[0]) + text + before.slice(r[1])).slice(0, max);
        nativeSet(el, next);
        try { var pos = Math.min(r[0] + text.length, next.length); el.setSelectionRange(pos, pos); } catch (e) {}
        inputEvent(el, 'input', 'insertText', text);
      }
      return true;
    }
    var ok = false;
    try { ok = d.execCommand('insertText', false, text); } catch (e) {}
    if (!ok) {
      if (!inputEvent(el, 'beforeinput', 'insertText', text)) return true;
      var sel = d.defaultView.getSelection();
      if (!sel.rangeCount || !el.contains(sel.anchorNode)) {
        var rg = d.createRange(); rg.selectNodeContents(el); rg.collapse(false); sel.removeAllRanges(); sel.addRange(rg);
      }
      var range = sel.getRangeAt(0);
      range.deleteContents();
      var node = d.createTextNode(text);
      range.insertNode(node);
      range.setStartAfter(node); range.collapse(true);
      sel.removeAllRanges(); sel.addRange(range);
      inputEvent(el, 'input', 'insertText', text);
    }
    return true;
  }
  function deleteText(el, forward) {
    if (!editable(el) || el.disabled || el.readOnly) return;
    var d = el.ownerDocument;
    var kind = forward ? 'deleteContentForward' : 'deleteContentBackward';
    if (isTextInput(el)) {
      var before = el.value, done = false;
      try { done = d.execCommand(forward ? 'forwardDelete' : 'delete', false, null) && el.value !== before; } catch (e) {}
      if (!done && el.value === before) {
        var r = selRange(el);
        if (r[0] === r[1]) { if (forward) r[1] = Math.min(before.length, r[1] + 1); else r[0] = Math.max(0, r[0] - 1); }
        if (r[0] === r[1]) return;
        if (!inputEvent(el, 'beforeinput', kind, null)) return;
        nativeSet(el, before.slice(0, r[0]) + before.slice(r[1]));
        try { el.setSelectionRange(r[0], r[0]); } catch (e) {}
        inputEvent(el, 'input', kind, null);
      }
      return;
    }
    try { d.execCommand(forward ? 'forwardDelete' : 'delete', false, null); } catch (e) {}
  }
  var KEYS = {
    enter: ['Enter', 'Enter', 13], 'return': ['Enter', 'Enter', 13], tab: ['Tab', 'Tab', 9],
    escape: ['Escape', 'Escape', 27], esc: ['Escape', 'Escape', 27], backspace: ['Backspace', 'Backspace', 8],
    'delete': ['Delete', 'Delete', 46], del: ['Delete', 'Delete', 46], space: [' ', 'Space', 32],
    arrowup: ['ArrowUp', 'ArrowUp', 38], up: ['ArrowUp', 'ArrowUp', 38], arrowdown: ['ArrowDown', 'ArrowDown', 40], down: ['ArrowDown', 'ArrowDown', 40],
    arrowleft: ['ArrowLeft', 'ArrowLeft', 37], left: ['ArrowLeft', 'ArrowLeft', 37], arrowright: ['ArrowRight', 'ArrowRight', 39], right: ['ArrowRight', 'ArrowRight', 39],
    pageup: ['PageUp', 'PageUp', 33], page_up: ['PageUp', 'PageUp', 33], pagedown: ['PageDown', 'PageDown', 34], page_down: ['PageDown', 'PageDown', 34],
    home: ['Home', 'Home', 36], end: ['End', 'End', 35], insert: ['Insert', 'Insert', 45]
  };
  var PUNCT = { ';': 'Semicolon', '=': 'Equal', ',': 'Comma', '-': 'Minus', '.': 'Period', '/': 'Slash', '`': 'Backquote', '[': 'BracketLeft', '\\': 'Backslash', ']': 'BracketRight', "'": 'Quote', ' ': 'Space' };
  function keyInfo(name) {
    var k = KEYS[name.toLowerCase()];
    if (k) return { key: k[0], code: k[1], kc: k[2], printable: k[0] === ' ' };
    var f = name.match(/^f(\d{1,2})$/i);
    if (f) return { key: 'F' + f[1], code: 'F' + f[1], kc: 111 + Number(f[1]), printable: false };
    if (Array.from(name).length === 1) {
      var up = name.toUpperCase();
      var code = /[a-z]/i.test(name) ? 'Key' + up : /[0-9]/.test(name) ? 'Digit' + name : PUNCT[name] || '';
      return { key: name, code: code, kc: up.charCodeAt(0), printable: true };
    }
    throw fail('Unknown key "' + name + '". Use names like Enter, Tab, Escape, Backspace, Delete, Space, ArrowDown, PageDown, Home, End, F5, or a single character, optionally with modifiers such as cmd+a.');
  }
  function keyEv(el, type, info, m) {
    var W = el.ownerDocument.defaultView || window;
    var cc = type === 'keypress' ? (info.key === 'Enter' ? 13 : info.key.charCodeAt(0)) : 0;
    var kc = type === 'keypress' ? cc : info.kc;
    var ev = new W.KeyboardEvent(type, {
      key: info.key, code: info.code, bubbles: true, cancelable: true, composed: true, view: W,
      ctrlKey: m.ctrlKey, shiftKey: m.shiftKey, altKey: m.altKey, metaKey: m.metaKey,
      keyCode: kc, which: kc, charCode: cc
    });
    function force(name, val) { if (ev[name] !== val) { try { Object.defineProperty(ev, name, { get: function () { return val; } }); } catch (e) {} } }
    force('keyCode', kc); force('which', kc); force('charCode', cc);
    return el.dispatchEvent(ev);
  }
  function tabbables(doc) {
    var list = doc.querySelectorAll(FOCUSABLE);
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      if (el.disabled || el.tabIndex < 0 || !visible(el)) continue;
      if (el.type === 'radio' && el.name && !el.checked && doc.querySelector('input[type="radio"][name="' + CSS.escape(el.name) + '"]:checked')) continue;
      out.push(el);
    }
    return out;
  }
  function moveCaret(el, key, shift) {
    try {
      var s = el.selectionStart, e = el.selectionEnd, n = el.value.length, pos;
      if (key === 'ArrowLeft') pos = s !== e && !shift ? s : Math.max(0, (shift ? e : s) - 1);
      else if (key === 'ArrowRight') pos = s !== e && !shift ? e : Math.min(n, e + 1);
      else if (key === 'Home' || key === 'ArrowUp') pos = 0;
      else pos = n;
      if (shift) el.setSelectionRange(Math.min(s, pos), Math.max(key === 'ArrowLeft' || key === 'Home' || key === 'ArrowUp' ? e : pos, pos));
      else el.setSelectionRange(pos, pos);
    } catch (x) {}
  }
  function defaultAction(el, info, m, notes) {
    var key = info.key, tag = el && el.tagName ? el.tagName.toUpperCase() : '';
    var cmd = m.metaKey || m.ctrlKey;
    var d = el.ownerDocument || document;
    if (cmd) {
      var c = key.toLowerCase();
      if (c === 'a') {
        if (isTextInput(el)) { try { el.select(); } catch (e) {} }
        else if (el.isContentEditable) {
          var host = focusTarget(el) || el, rg = d.createRange(); rg.selectNodeContents(host);
          var sel = d.defaultView.getSelection(); sel.removeAllRanges(); sel.addRange(rg);
        } else { try { d.execCommand('selectAll'); } catch (e) {} }
      } else if (c === 'z') { try { d.execCommand(m.shiftKey ? 'redo' : 'undo'); } catch (e) {} }
      else if (c === 'c' || c === 'x' || c === 'v') notes.push('Clipboard shortcuts cannot be simulated. To enter text use the type action; to read text use get_page_text or javascript_tool.');
      else if (c === 'r' || c === 'l' || c === 't' || c === 'w' || c === 'n' || c === '[' || c === ']') notes.push('Browser shortcuts are not simulated. Use navigate (including "back" and "forward") and the tab tools instead.');
      else if (key === 'Backspace' && editable(el)) deleteText(el, false);
      else if (key === 'ArrowUp') window.scrollTo(0, 0);
      else if (key === 'ArrowDown') window.scrollTo(0, document.documentElement.scrollHeight);
      return;
    }
    if (key === 'Enter') {
      if (tag === 'TEXTAREA') return void insertText(el, '\n');
      if (el.isContentEditable) { try { d.execCommand(m.shiftKey ? 'insertLineBreak' : 'insertParagraph'); } catch (e) {} return; }
      if (tag === 'INPUT') {
        var t = (el.getAttribute('type') || 'text').toLowerCase();
        if (t === 'submit' || t === 'button' || t === 'reset' || t === 'image' || t === 'checkbox' || t === 'radio' || t === 'file') { if (t !== 'checkbox' && t !== 'radio' && t !== 'file') el.click(); return; }
        var form = el.form;
        if (form) {
          var sub = form.querySelector('button:not([type]), button[type="submit"], input[type="submit"], input[type="image"]');
          if (sub && !sub.disabled) sub.click();
          else if (!sub) { try { form.requestSubmit(); } catch (e) { form.submit(); } }
        }
        return;
      }
      if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' || (el.getAttribute && /^(button|link|menuitem|tab|option)$/.test(el.getAttribute('role') || ''))) el.click();
      return;
    }
    if (key === ' ') {
      if (editable(el)) return void insertText(el, ' ');
      if (tag === 'BUTTON' || tag === 'SUMMARY' || (tag === 'INPUT' && /^(checkbox|radio|submit|button|reset)$/.test(el.type)) || (el.getAttribute && /^(button|checkbox|switch|radio|tab)$/.test(el.getAttribute('role') || ''))) return void el.click();
      return void scrollByInstant(document.scrollingElement || document.documentElement, 0, (m.shiftKey ? -1 : 1) * window.innerHeight * 0.85);
    }
    if (key === 'Tab') {
      var list = tabbables(document), i = list.indexOf(el);
      var next = m.shiftKey ? (i <= 0 ? list[list.length - 1] : list[i - 1]) : (i < 0 || i === list.length - 1 ? list[0] : list[i + 1]);
      if (next) { try { next.focus(); if (isTextInput(next)) next.select(); } catch (e) {} }
      return;
    }
    if (key === 'Backspace') return void deleteText(el, false);
    if (key === 'Delete') return void deleteText(el, true);
    if (key === 'Escape') return;
    if (/^Arrow|^Home$|^End$|^Page/.test(key)) {
      if (isTextInput(el) && !/^Page/.test(key)) {
        if (tag === 'INPUT' && el.type === 'number' && (key === 'ArrowUp' || key === 'ArrowDown')) {
          try { key === 'ArrowUp' ? el.stepUp() : el.stepDown(); inputEvent(el, 'input', 'insertReplacementText', null); el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
          return;
        }
        return void moveCaret(el, key, m.shiftKey);
      }
      if (tag === 'SELECT' && (key === 'ArrowUp' || key === 'ArrowDown')) {
        var ni = el.selectedIndex + (key === 'ArrowDown' ? 1 : -1);
        if (ni >= 0 && ni < el.options.length) { el.selectedIndex = ni; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); }
        return;
      }
      if (tag === 'INPUT' && el.type === 'range' && /^Arrow/.test(key)) {
        try { (key === 'ArrowUp' || key === 'ArrowRight') ? el.stepUp() : el.stepDown(); el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); } catch (e) {}
        return;
      }
      if (tag === 'INPUT' && el.type === 'radio' && /^Arrow/.test(key) && el.name) {
        var group = Array.prototype.filter.call(d.querySelectorAll('input[type="radio"][name="' + CSS.escape(el.name) + '"]'), function (r) { return !r.disabled; });
        var gi = group.indexOf(el), step = key === 'ArrowDown' || key === 'ArrowRight' ? 1 : -1;
        var pick = group[(gi + step + group.length) % group.length];
        if (pick) { pick.focus(); pick.click(); }
        return;
      }
      if (el.isContentEditable) {
        try {
          var sl = d.defaultView.getSelection();
          var dir = key === 'ArrowLeft' || key === 'ArrowUp' || key === 'Home' ? 'backward' : 'forward';
          var gran = key === 'ArrowLeft' || key === 'ArrowRight' ? 'character' : key === 'ArrowUp' || key === 'ArrowDown' ? 'line' : 'lineboundary';
          sl.modify(m.shiftKey ? 'extend' : 'move', dir, gran);
        } catch (e) {}
        return;
      }
      var node = scrollerAt(el && el.nodeType === 1 ? el : document.body, key === 'ArrowLeft' ? -1 : key === 'ArrowRight' ? 1 : 0, /Up|Home/.test(key) ? -1 : /Down|End/.test(key) ? 1 : 0);
      var page = (node === document.scrollingElement || node === document.documentElement ? window.innerHeight : node.clientHeight) * 0.85;
      if (key === 'ArrowUp') scrollByInstant(node, 0, -40); else if (key === 'ArrowDown') scrollByInstant(node, 0, 40);
      else if (key === 'ArrowLeft') scrollByInstant(node, -40, 0); else if (key === 'ArrowRight') scrollByInstant(node, 40, 0);
      else if (key === 'PageUp') scrollByInstant(node, 0, -page); else if (key === 'PageDown') scrollByInstant(node, 0, page);
      else if (key === 'Home') node.scrollTop = 0; else node.scrollTop = node.scrollHeight;
      return;
    }
    if (info.printable && !m.altKey) insertText(el, m.shiftKey && key.length === 1 ? key.toUpperCase() : key);
  }
  function pressKey(combo, notes) {
    var parts = combo === '+' ? ['+'] : combo.split('+');
    if (combo.length > 1 && combo.slice(-2) === '++') { parts = combo.slice(0, -2).split('+'); parts.push('+'); }
    var name = parts.pop();
    var m = mods(parts.join('+'));
    var info = keyInfo(name);
    var el = deepActive() || document.body || document.documentElement;
    var go = keyEv(el, 'keydown', info, m);
    if (go && (info.printable || info.key === 'Enter') && !m.metaKey && !m.ctrlKey) go = keyEv(el, 'keypress', info, m);
    if (go) {
      var now = deepActive() || el;
      defaultAction(now.isConnected ? now : el, info, m, notes);
    }
    var after = el.isConnected ? el : (deepActive() || document.body);
    if (after) keyEv(after, 'keyup', info, m);
  }
  S.ops.key = function (a) {
    var notes = [];
    var combos = String(a.text || '').split(/\s+/).filter(Boolean);
    if (!combos.length) throw fail('Provide the key or keys to press in "text".');
    var repeat = Math.max(1, Math.min(100, a.repeat || 1));
    for (var r = 0; r < repeat; r++) for (var i = 0; i < combos.length; i++) pressKey(combos[i], notes);
    var act = deepActive();
    return { focus: act && act !== document.body ? label(act) : '', notes: notes.concat(takeNotes()) };
  };
  S.ops.type = function (a) {
    var text = String(a.text === undefined ? '' : a.text);
    var el = deepActive();
    var notes = [];
    var none = { ctrlKey: false, shiftKey: false, altKey: false, metaKey: false };
    if (!editable(el)) notes.push('No text field is focused, so only key events were sent. Click a field first.');
    var chars = Array.from(text);
    var typed = 0;
    if (chars.length > 400 && editable(el) && text.indexOf('\n') < 0) {
      // Long text goes in as one edit; per-key events add nothing but time.
      insertText(el, text);
      typed = chars.length;
    } else {
      for (var i = 0; i < chars.length; i++) {
        var ch = chars[i];
        el = deepActive() || document.body;
        if (ch === '\n' || ch === '\r') { if (ch === '\r' && chars[i + 1] === '\n') continue; pressKey('Enter', notes); typed++; continue; }
        if (ch === '\t') { pressKey('Tab', notes); typed++; continue; }
        var info;
        try { info = keyInfo(ch); } catch (e) { info = { key: ch, code: '', kc: 0, printable: true }; }
        var shifted = { ctrlKey: false, altKey: false, metaKey: false, shiftKey: ch !== ch.toLowerCase() && ch === ch.toUpperCase() };
        var go = keyEv(el, 'keydown', info, shifted);
        if (go) go = keyEv(el, 'keypress', info, shifted);
        if (go) { var now = deepActive() || el; if (insertText(now, ch)) typed++; }
        keyEv(el.isConnected ? el : document.body, 'keyup', info, none);
      }
    }
    var act = deepActive();
    var value = act && isTextInput(act) && act.type !== 'password' ? squash(act.value, 200) : '';
    return { typed: typed, total: chars.length, focus: act && act !== document.body ? label(act) : '', value: value, notes: notes.concat(takeNotes()) };
  };

  // ---------- forms and files ----------
  S.ops.formInput = function (a) {
    var el = S.el(a.ref);
    var v = a.value;
    var tag = el.tagName.toUpperCase();
    var W = el.ownerDocument.defaultView || window;
    function changed() {
      el.dispatchEvent(new W.Event('input', { bubbles: true }));
      el.dispatchEvent(new W.Event('change', { bubbles: true }));
    }
    if (el.disabled) throw fail('That element is disabled.');
    if (tag === 'SELECT') {
      var want = String(v), opts = Array.prototype.slice.call(el.options);
      var norm = function (s) { return String(s).replace(/\s+/g, ' ').trim().toLowerCase(); };
      var hit = opts.filter(function (o) { return o.value === want; })[0] ||
        opts.filter(function (o) { return norm(o.textContent) === norm(want); })[0] ||
        opts.filter(function (o) { return norm(o.textContent).indexOf(norm(want)) >= 0; })[0];
      if (!hit) throw fail('No option matches "' + want + '". Options: ' + opts.slice(0, 40).map(function (o) { return squash(o.textContent, 40); }).join(' | '));
      if (el.multiple) hit.selected = true; else el.value = hit.value;
      changed();
      return { done: 'Selected "' + squash(hit.textContent, 80) + '" in ' + label(el) };
    }
    if (tag === 'INPUT') {
      var type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'file') throw fail('Use file_upload for file inputs.');
      if (type === 'checkbox' || type === 'radio') {
        var on = v === true || v === 1 || /^(true|1|on|yes|checked)$/i.test(String(v));
        if (el.checked !== on) {
          if (type === 'radio' && !on) throw fail('A radio button cannot be unchecked. Check another option in its group instead.');
          el.click();
          if (el.checked !== on) { el.checked = on; changed(); }
        }
        return { done: (el.checked ? 'Checked ' : 'Unchecked ') + label(el) };
      }
    }
    if (tag === 'INPUT' || tag === 'TEXTAREA') {
      if (el.readOnly) throw fail('That field is read-only.');
      try { el.focus({ preventScroll: true }); } catch (e) {}
      nativeSet(el, String(v));
      changed();
      var shown = el.type === 'password' ? '(hidden)' : squash(el.value, 100);
      var mismatch = el.type !== 'password' && el.value !== String(v) ? ' The field now holds a different value than requested, so check its format.' : '';
      return { done: 'Set ' + label(el) + ' to "' + shown + '".' + mismatch };
    }
    if (el.isContentEditable) {
      el.focus();
      var d = el.ownerDocument, range = d.createRange();
      range.selectNodeContents(el);
      var sel = W.getSelection(); sel.removeAllRanges(); sel.addRange(range);
      var ok = false;
      try { ok = d.execCommand('insertText', false, String(v)); } catch (e) {}
      if (!ok) { el.textContent = String(v); inputEvent(el, 'input', 'insertText', String(v)); }
      return { done: 'Set text of ' + label(el) };
    }
    var role = roleOf(el);
    if (role === 'checkbox' || role === 'switch' || role === 'radio') {
      var want2 = v === true || /^(true|1|on|yes|checked)$/i.test(String(v));
      if ((el.getAttribute('aria-checked') === 'true') !== want2) el.click();
      return { done: 'Toggled ' + label(el) };
    }
    throw fail('That element (' + label(el) + ') is not a form control. Use the computer tool to click it instead.');
  };
  function makeFiles(list) {
    var dt = new DataTransfer();
    list.forEach(function (f) {
      var bin = atob(f.b64), n = bin.length, bytes = new Uint8Array(n);
      for (var i = 0; i < n; i++) bytes[i] = bin.charCodeAt(i);
      dt.items.add(new File([bytes], f.name, { type: f.type || 'application/octet-stream', lastModified: Date.now() }));
    });
    return dt;
  }
  S.ops.upload = function (a) {
    var dt = makeFiles(a.files);
    var el, p;
    if (a.ref) {
      el = S.el(a.ref);
      var input = el.tagName === 'INPUT' && el.type === 'file' ? el : null;
      if (!input && el.tagName === 'LABEL' && el.control && el.control.type === 'file') input = el.control;
      if (!input && el.querySelector) input = el.querySelector('input[type="file"]');
      if (input) {
        if (!input.multiple && dt.files.length > 1) throw fail('That file input accepts one file, but ' + dt.files.length + ' were given.');
        input.files = dt.files;
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        return { done: 'Attached ' + input.files.length + ' file(s) to ' + label(input) };
      }
      var r = el.getBoundingClientRect();
      p = { el: el, x: r.left + r.width / 2, y: r.top + r.height / 2 };
    } else if (a.coordinate) p = deepFromPoint(a.coordinate[0], a.coordinate[1]);
    else throw fail('Provide a ref or a coordinate.');
    ['dragenter', 'dragover', 'drop'].forEach(function (type) {
      p.el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: p.x, clientY: p.y, dataTransfer: dt }));
    });
    return { done: 'Dropped ' + dt.files.length + ' file(s) on ' + label(p.el) };
  };

  // ---------- console and network reads ----------
  S.ops.consoleRead = function (a) {
    var re = null;
    if (a.pattern) { try { re = new RegExp(a.pattern, 'i'); } catch (e) { throw fail('Invalid regex pattern: ' + e.message); } }
    var out = S.console.filter(function (m) {
      if (a.onlyErrors && m.level !== 'error' && m.level !== 'exception') return false;
      return !re || re.test(m.text) || re.test(m.level);
    });
    var total = out.length;
    var limit = a.limit > 0 ? a.limit : 100;
    out = out.slice(-limit).map(function (m) { return { level: m.level, text: m.text.length > 4000 ? m.text.slice(0, 4000) + '...' : m.text, ts: m.ts }; });
    if (a.clear) S.console.length = 0;
    return { messages: out, total: total, host: location.host };
  };
  function redact(u) {
    try {
      var url = new URL(u);
      var touched = false;
      Array.from(url.searchParams.keys()).forEach(function (k) {
        if (/token|key|secret|pass|auth|sig|session|credential|jwt|code$/i.test(k)) { url.searchParams.set(k, 'REDACTED'); touched = true; }
      });
      if (url.password) { url.password = 'REDACTED'; touched = true; }
      return touched ? url.href : u;
    } catch (e) { return u; }
  }
  S.ops.netRead = function (a) {
    var rows = [];
    var seen = {};
    S.net.forEach(function (r) {
      seen[r.url] = (seen[r.url] || 0) + 1;
      rows.push({ url: r.url, method: r.method, type: r.type, status: r.status === undefined ? (r.error ? 'failed' : 'pending') : r.status, dur: r.dur, t: r.t0 });
    });
    try {
      var entries = performance.getEntriesByType('navigation').concat(performance.getEntriesByType('resource'));
      entries.forEach(function (e) {
        var kind = e.entryType === 'navigation' ? 'document' : e.initiatorType || 'other';
        if ((kind === 'fetch' || kind === 'xmlhttprequest') && seen[e.name]) { seen[e.name]--; return; }
        rows.push({ url: e.name, method: 'GET', type: kind === 'xmlhttprequest' ? 'xhr' : kind, status: e.responseStatus || '', dur: Math.round(e.duration), size: e.transferSize || undefined, t: e.startTime, assumed: kind !== 'document' });
      });
    } catch (e) {}
    rows.sort(function (x, y) { return (x.t || 0) - (y.t || 0); });
    rows.forEach(function (r) { r.url = redact(r.url); delete r.t; });
    if (a.urlPattern) rows = rows.filter(function (r) { return r.url.indexOf(a.urlPattern) >= 0; });
    var total = rows.length;
    var limit = a.limit > 0 ? a.limit : 100;
    rows = rows.slice(-limit);
    if (a.clear) { S.net.length = 0; try { performance.clearResourceTimings(); } catch (e) {} }
    return { requests: rows, total: total };
  };
}

export const RUNTIME_SOURCE = pageRuntime.toString();
