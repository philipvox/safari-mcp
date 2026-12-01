// Lets the chat page run inside the Safari panel. Requests go through the extension to the app;
// events are fetched by polling, since the panel cannot hold a connection to the app open.
(() => {
  const tabId = Number((location.hash.match(/tab=(\d+)/) || [])[1]);
  // Gives up after a while, so the panel can say what is wrong instead of waiting forever.
  const within = (p, ms, what) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(what)), ms))]);
  // Talk to the extension's native half directly; fall back to going through the background script.
  const relay = async (msg) => {
    const ms = msg.launch === false ? 8000 : 30000;
    const late = 'Safari Sidekick did not answer. Open it from your Applications folder, then close and reopen this panel.';
    try {
      if (browser.runtime.sendNativeMessage) return await within(browser.runtime.sendNativeMessage('com.philipglenn.safarisidekick', msg), ms, late);
    } catch (e) {
      if (String(e && e.message) === late) throw e;
    }
    return within(browser.runtime.sendMessage({ type: 'native', msg }), ms, late);
  };
  async function api(path, body, { launch = true } = {}) {
    const r = await relay({ action: 'api', method: body === undefined ? 'GET' : 'POST', path, body, launch });
    if (!r) throw new Error('Safari Sidekick did not answer.');
    if (r.error) throw new Error(r.error);
    const j = r.body ? JSON.parse(r.body) : {};
    if (r.status >= 400) throw new Error(j.error || 'Request failed');
    return j;
  }
  let kick = null, paused = false;
  // The panel's frame tells us when it is hidden, so a hidden panel stops checking for news.
  window.addEventListener('message', (e) => {
    if (e.source !== window.parent || !e.data || typeof e.data.sidekick !== 'string') return;
    paused = e.data.sidekick === 'hidden';
    if (!paused && kick) kick();
  });
  window.SidekickTransport = {
    sidebar: true,
    api,
    subscribe(handle) {
      let since = 0, epoch = 0, busy = false, timer = null;
      const tick = async () => {
        clearTimeout(timer);
        if (paused) return;
        try {
          // Never starts the app: if you quit it, it stays quit until you send something.
          const p = await api(`/api/poll?since=${since}&epoch=${epoch}`, undefined, { launch: false });
          if (p.replay) handle({ type: 'replay', events: p.events, busy: p.busy });
          else p.events.forEach(handle);
          since = p.last; epoch = p.epoch; busy = p.busy;
        } catch (e) {
          busy = false;
        }
        timer = setTimeout(tick, busy ? 400 : 2500);
      };
      kick = tick;
      tick();
    },
    kick() { if (kick) setTimeout(kick, 150); },
    getContext() {
      return browser.runtime.sendMessage({ type: 'getContext', tabId }).then((c) => {
        if (!c || !c.url) throw new Error('This page cannot be read.');
        return c;
      });
    },
    close() { browser.runtime.sendMessage({ type: 'closePanel', tabId }); },
    openApp() { relay({ action: 'open' }).catch(() => {}); }
  };
})();
