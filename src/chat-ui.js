// The chat page's script. The same file runs in the app window, in the browser, and in the
// Safari sidebar, where window.SidekickTransport carries requests through the extension.
(function () {
  var token = new URLSearchParams(location.search).get('t') || '';
  // In the Safari sidebar, the extension provides this. Elsewhere the page talks to its server directly.
  var T = window.SidekickTransport || null;
  var sidebar = !!(T && T.sidebar);
  if (sidebar) { document.body.classList.add('sidebar'); document.getElementById('title').textContent = 'Safari Sidekick'; }
  var $ = function (id) { return document.getElementById(id); };
  var log = $('log'), input = $('input');
  var current = null, steps = null, text = '', busy = false, stepEls = {};

  function api(path, body) {
    if (T) return T.api(path, body);
    return fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { 'x-chat-token': token, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body)
    }).then(function (r) { return r.json().then(function (j) { if (!r.ok) throw new Error(j.error || 'Request failed'); return j; }); });
  }
  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; }
  function atBottom() { return log.scrollHeight - log.scrollTop - log.clientHeight < 80; }
  function add(node) { var stick = atBottom(); $('empty').hidden = true; log.appendChild(node); if (stick) log.scrollTop = log.scrollHeight; return node; }

  // A small, safe Markdown subset: everything is escaped first, then a few patterns become tags.
  function esc(s) { return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function inline(s) {
    return esc(s)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  }
  function render(md) {
    var out = [], lines = md.split('\n'), i = 0, para = [], list = null;
    function flush() {
      if (para.length) { out.push('<p>' + inline(para.join(' ')) + '</p>'); para = []; }
      if (list) { out.push('<' + list.tag + '>' + list.items.map(function (x) { return '<li>' + inline(x) + '</li>'; }).join('') + '</' + list.tag + '>'); list = null; }
    }
    for (; i < lines.length; i++) {
      var line = lines[i];
      if (/^```/.test(line)) {
        flush();
        var code = [];
        for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
        out.push('<pre><code>' + esc(code.join('\n')) + '</code></pre>');
        continue;
      }
      var m;
      if (!line.trim()) { flush(); continue; }
      if ((m = line.match(/^#{1,6}\s+(.*)$/))) { flush(); out.push('<h3>' + inline(m[1]) + '</h3>'); continue; }
      if ((m = line.match(/^\s*[-*]\s+(.*)$/))) { if (para.length || (list && list.tag !== 'ul')) flush(); list = list || { tag: 'ul', items: [] }; list.items.push(m[1]); continue; }
      if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) { if (para.length || (list && list.tag !== 'ol')) flush(); list = list || { tag: 'ol', items: [] }; list.items.push(m[1]); continue; }
      if (list) flush();
      para.push(line.trim());
    }
    flush();
    return out.join('');
  }

  function setBusy(b) {
    busy = b;
    $('send').hidden = b;
    $('stop').hidden = !b;
    if (!b) { current = null; steps = null; text = ''; }
  }
  function handle(ev) {
    var stick;
    switch (ev.type) {
      case 'replay':
        resetLog();
        ev.events.forEach(handle);
        setBusy(ev.busy);
        break;
      case 'reset': resetLog(); setBusy(false); break;
      case 'user':
        add(el('div', 'msg user', ev.text));
        if (ev.page) add(el('div', 'about', 'With ' + (ev.page.title || ev.page.url)));
        setBusy(true);
        break;
      case 'break': current = null; text = ''; break;
      case 'text':
        if (!current) { current = add(el('div', 'msg claude')); steps = null; }
        text += ev.text;
        stick = atBottom();
        current.innerHTML = render(text);
        if (stick) log.scrollTop = log.scrollHeight;
        break;
      case 'tool':
        if (!steps) { steps = add(el('div', 'steps')); current = null; text = ''; }
        stepEls[ev.id] = el('div', 'step running', ev.label);
        stick = atBottom();
        steps.appendChild(stepEls[ev.id]);
        if (stick) log.scrollTop = log.scrollHeight;
        break;
      case 'tool_done':
        if (stepEls[ev.id]) {
          stepEls[ev.id].classList.remove('running');
          if (!ev.ok) { stepEls[ev.id].classList.add('failed'); stepEls[ev.id].textContent += ' (did not work' + (ev.note ? ': ' + ev.note : '') + ')'; }
        }
        break;
      case 'done':
        Object.keys(stepEls).forEach(function (k) { stepEls[k].classList.remove('running'); });
        if (ev.stopped) add(el('div', 'note', 'Stopped.'));
        else if (!ev.ok) add(el('div', 'note error', ev.error || 'Something went wrong.'));
        setBusy(false);
        break;
    }
  }
  function resetLog() {
    Array.prototype.slice.call(log.children).forEach(function (c) { if (c.id !== 'empty') c.remove(); });
    $('empty').hidden = false;
    current = null; steps = null; text = ''; stepEls = {};
  }

  // ----- setup: install Claude Code, sign in, and (in the app) check Safari -----
  var bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.app;
  var gateKey = '', gateMode = '', gateCode = '', polling = null, inFlight = false, pressed = false;
  function poll(ms) { if (polling) clearInterval(polling); polling = setInterval(checkStatus, ms); }
  function gate(mode, s, check) {
    $('connecting').hidden = true;
    var key = [mode, s.installing, s.installError, check && check.code, pressed].join('|');
    $('gate').hidden = false; log.hidden = true; $('form').hidden = true; $('new').hidden = true;
    $('account').textContent = s.profile ? 'profile ' + s.profile : '';
    if (key === gateKey) return;
    gateKey = key; gateMode = mode; gateCode = (check && check.code) || '';
    var o = { title: '', text: '', steps: [], button: '', disabled: false, small: '', alt: '' };
    if (mode === 'install' && s.app) {
      o.title = 'Install Claude Code';
      o.text = s.installing ? 'Installing Claude Code. This takes about a minute.'
        : s.installError ? 'The install did not finish: ' + s.installError
        : 'This app talks to Claude through Claude Code, a free program from Anthropic. It installs into your home folder and needs no password.';
      o.button = s.installing ? 'Installing' : s.installError ? 'Try again' : 'Install';
      o.disabled = !!s.installing;
    } else if (mode === 'install') {
      o.title = 'Claude Code is needed';
      o.text = 'This chat uses Claude Code for your Claude account. Install it from claude.com/claude-code, then reload this page.';
    } else if (mode === 'signin') {
      o.title = 'Use your Claude Code sign-in';
      o.text = pressed ? (s.app ? 'Finish signing in to Claude Code in your browser. This window will continue on its own.' : 'Finish signing in to Claude Code in the Terminal window that just opened. This page will continue on its own.')
        : 'This app works through Claude Code, Anthropic\'s own program, on your Mac. Sign in to Claude Code with your own Claude account, for your own use, on Anthropic\'s sign-in page. This app never sees your password.';
      o.button = pressed ? 'Open the sign-in page again' : 'Sign in to Claude Code';
      if (s.app && bridge) o.alt = 'Use an API key instead';
      else if (sidebar) o.small = '';
      else o.small = 'Using an API key instead? Quit this chat, set ANTHROPIC_API_KEY, and start it again.';
    } else if (mode === 'safari' && gateCode === 'NOT_AUTHORIZED') {
      o.title = 'Allow control of Safari';
      o.text = 'macOS asks whether this app may control Safari. If you chose "Don\'t Allow", open System Settings, go to Privacy & Security, then Automation, and switch on Safari for this app.';
      o.button = 'Open System Settings';
    } else if (mode === 'safari' && gateCode === 'JS_DISABLED') {
      o.title = 'One Safari setting';
      o.text = 'Safari needs permission to let this app read and click pages. You only do this once.';
      o.steps = ['In Safari, open the Safari menu and choose Settings.', 'Click Advanced and tick "Show features for web developers".', 'Click the Developer tab that appears and tick "Allow JavaScript from Apple Events".'];
      o.button = 'Open Safari';
    } else if (mode === 'safari' && gateCode === 'TIMEOUT') {
      // The first check waits while macOS asks for permission, so a slow answer looks like a timeout.
      o.title = 'Waiting for Safari';
      o.text = 'macOS may be asking whether Safari Sidekick can control Safari. Look for that message, which can be behind other windows, and choose Allow. If there is no message, open Safari, then check again.';
      o.button = 'Check again';
    } else {
      o.title = 'Safari did not answer';
      o.text = (check && check.message) || 'Something went wrong while checking Safari.';
      o.button = 'Check again';
    }
    // The sidebar is small and short-lived, so setup happens in the app's own window.
    if (sidebar) { o.text = 'Finish setting up in the Safari Sidekick window, then come back to this page.'; o.steps = []; o.button = 'Open Safari Sidekick'; o.disabled = false; o.small = ''; o.alt = ''; }
    $('gate-title').textContent = o.title;
    $('gate-text').textContent = o.text;
    var ol = $('gate-steps');
    ol.textContent = '';
    o.steps.forEach(function (t) { ol.appendChild(el('li', '', t)); });
    ol.hidden = !o.steps.length;
    $('signin').textContent = o.button; $('signin').hidden = !o.button; $('signin').disabled = o.disabled;
    $('gate-small').textContent = o.small; $('gate-small').hidden = !o.small;
    $('gate-alt').textContent = o.alt; $('gate-alt-row').hidden = !o.alt;
    if (mode !== 'signin') $('keybox').hidden = true;
  }
  function ready(s) {
    $('connecting').hidden = true;
    if (polling) { clearInterval(polling); polling = null; }
    var was = !$('gate').hidden;
    $('gate').hidden = true; log.hidden = false; $('form').hidden = false; $('new').hidden = false;
    gateKey = ''; pressed = false;
    // Short, so it fits under the name: "Max plan", "API key", or "Claude account".
    var bits = [s.viaKey ? 'API key' : s.plan ? s.plan.charAt(0).toUpperCase() + s.plan.slice(1) + ' plan' : 'Claude account'];
    if (s.profile) bits.push('profile ' + s.profile);
    $('account').textContent = bits.join(', ');
    $('account').title = s.account || '';
    if (s.update) { $('update-version').textContent = s.update.version; $('update-link').href = s.update.url; $('update').hidden = false; }
    if (was) input.focus();
    return true;
  }
  function unreachable(e) {
    $('connecting').hidden = true;
    $('gate').hidden = false; log.hidden = true; $('form').hidden = true; $('new').hidden = true;
    gateKey = 'unreachable'; gateMode = 'unreachable';
    $('gate-title').textContent = 'Can\'t reach Safari Sidekick';
    $('gate-text').textContent = (e && e.message) || 'The app did not answer.';
    $('gate-steps').hidden = true; $('gate-small').hidden = true; $('gate-alt-row').hidden = true;
    $('signin').textContent = 'Open Safari Sidekick'; $('signin').hidden = false; $('signin').disabled = false;
    if (!polling) poll(4000);
  }
  function checkStatus() {
    if (inFlight) return Promise.resolve(false);
    inFlight = true;
    return api('/api/status').then(function (s) {
      if (s.app) { document.querySelector('header h1').textContent = 'Safari Sidekick'; document.title = 'Safari Sidekick'; }
      if (!s.installed) { gate('install', s); if (s.installing && !polling) poll(2000); return false; }
      if (!s.signedIn) { if (gateMode === 'install') pressed = false; gate('signin', s); return false; }
      if (s.app && !s.safariOk) {
        return api('/api/safari-check', {}).then(function (c) {
          if (c.ok) return ready(s);
          gate('safari', s, c);
          if (!polling) poll(3000);
          return false;
        });
      }
      return ready(s);
    }).catch(function (e) {
      // The sidebar cannot reach the app: say so, instead of leaving an empty panel.
      if (sidebar) unreachable(e);
      return false;
    }).then(function (r) { inFlight = false; return r; });
  }
  $('signin').addEventListener('click', function () {
    var fail = function (e) { $('gate-text').textContent = e.message; };
    if (sidebar) { T.openApp(); poll(3000); return; }
    if (gateMode === 'install') api('/api/install', {}).then(function () { poll(2000); checkStatus(); }).catch(fail);
    else if (gateMode === 'signin') api('/api/login', {}).then(function () { pressed = true; poll(2500); checkStatus(); }).catch(fail);
    else if (gateCode === 'NOT_AUTHORIZED') api('/api/open', { what: 'automation' }).catch(fail);
    else if (gateCode === 'JS_DISABLED') api('/api/open', { what: 'safari' }).catch(fail);
    else checkStatus();
  });
  $('gate-alt').addEventListener('click', function () { $('keybox').hidden = false; $('gate-alt-row').hidden = true; $('key').focus(); });
  function saveKey() {
    var k = $('key').value.trim();
    if (!k || !bridge) return;
    $('key').value = '';
    $('gate-text').textContent = 'Saving the key in your Mac\'s keychain.';
    // The app stores the key and restarts this page. The key never goes to the local server.
    bridge.postMessage({ type: 'setKey', key: k });
  }
  $('savekey').addEventListener('click', saveKey);
  $('key').addEventListener('keydown', function (e) { if (e.key === 'Enter') saveKey(); });

  function grow() { input.style.height = 'auto'; input.style.height = Math.min(160, input.scrollHeight) + 'px'; }
  input.addEventListener('input', grow);
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('form').requestSubmit(); }
  });
  // ----- the page you are on -----
  // In the sidebar it is the page the sidebar is open on. In the app window, "Add current page"
  // takes the page in Safari's front window. Either way it is read again when you send.
  var pageOn = false;
  function showPage(info) {
    pageOn = !!info;
    $('page').hidden = !pageOn;
    $('add-page').hidden = pageOn;
    if (info) { $('page-label').textContent = info.title || info.url; $('page-label').title = info.url || ''; }
  }
  function addPage() {
    var get = sidebar ? T.getContext() : api('/api/front-page');
    return get.then(showPage).catch(function (err) { add(el('div', 'note error', err.message)); });
  }
  $('add-page').addEventListener('click', addPage);
  $('page-remove').addEventListener('click', function () { showPage(null); input.focus(); });

  $('form').addEventListener('submit', function (e) {
    e.preventDefault();
    var t = input.value.trim();
    if (!t || busy) return;
    input.value = '';
    grow();
    var body = { text: t };
    var ready = Promise.resolve();
    if (pageOn && sidebar) ready = T.getContext().then(function (c) { body.context = c; showPage(c); });
    else if (pageOn) body.front = true;
    ready.then(function () { return api('/api/send', body); }).then(function () { if (T && T.kick) T.kick(); }).catch(function (err) {
      add(el('div', 'note error', err.message));
      if (!input.value) { input.value = t; grow(); }
    });
  });
  if (sidebar) {
    document.querySelector('#empty h2').textContent = 'Ask about this page';
    $('empty-text').textContent = 'I can read this page and the text you highlight on it, or do things on it for you: click, type and fill in forms.';
    $('add-page').textContent = 'Add this page';
    $('close').hidden = false;
    $('close').addEventListener('click', function () { T.close(); });
    addPage();
  }
  $('stop').addEventListener('click', function () { api('/api/stop', {}); });
  $('new').addEventListener('click', function () { api('/api/new', {}); input.focus(); });

  checkStatus().then(function (ok) { if (ok) input.focus(); });
  if (T) T.subscribe(handle);
  else {
    var es = new EventSource('/api/events?t=' + encodeURIComponent(token));
    es.onmessage = function (m) { handle(JSON.parse(m.data)); };
  }
})();
