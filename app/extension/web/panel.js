// Runs in the page when the toolbar button is clicked: shows or hides the Safari Sidekick panel,
// and reads the page for it. The page's own scripts cannot see the panel or this code.
(() => {
  if (window.__sidekickPanel) { window.__sidekickPanel.toggle(); return; }
  const tabId = window.__sidekickTab;
  const host = document.createElement('div');
  host.style.cssText = 'all: initial; position: fixed; top: 10px; right: 10px; bottom: 10px; width: 400px; ' +
    'max-width: calc(100vw - 20px); z-index: 2147483647; border-radius: 14px; overflow: hidden; ' +
    'box-shadow: 0 10px 40px rgba(0, 0, 0, 0.28), 0 0 0 1px rgba(0, 0, 0, 0.08);';
  const root = host.attachShadow({ mode: 'closed' });
  const frame = document.createElement('iframe');
  frame.src = browser.runtime.getURL('sidebar.html') + '#tab=' + tabId;
  frame.title = 'Safari Sidekick';
  frame.style.cssText = 'border: 0; width: 100%; height: 100%; display: block;';
  root.appendChild(frame);
  document.documentElement.appendChild(host);

  // The page's address, title, highlighted text and main text, read fresh each time.
  function collect() {
    const sel = String(window.getSelection ? window.getSelection() : '').trim();
    const main = document.querySelector('article, main, [role=main]') || document.body;
    const text = ((main && main.innerText) || '').replace(/\n{3,}/g, '\n\n').trim();
    return { url: location.href, title: document.title, selection: sel.slice(0, 10000), text: text.slice(0, 40000) };
  }
  browser.runtime.onMessage.addListener((msg) => {
    if (!msg) return;
    if (msg.type === 'collect') return Promise.resolve(collect());
    if (msg.type === 'close') { show(false); return Promise.resolve(true); }
  });
  const show = (on) => {
    host.style.display = on ? '' : 'none';
    try { frame.contentWindow.postMessage({ sidekick: on ? 'shown' : 'hidden' }, '*'); } catch (e) {}
  };
  window.__sidekickPanel = { toggle() { show(host.style.display === 'none'); } };

  // The direct line from the panel's frame: close it, or read the page for it. Only messages that
  // really come from our own frame count; the page cannot pose as it.
  const panelOrigin = new URL(browser.runtime.getURL('')).origin;
  window.addEventListener('message', (e) => {
    if (e.source !== frame.contentWindow || !e.data || typeof e.data.sidekick !== 'string') return;
    if (e.data.sidekick === 'close') show(false);
    if (e.data.sidekick === 'context') {
      frame.contentWindow.postMessage({ sidekick: 'context-reply', id: e.data.id, ctx: collect() }, panelOrigin);
    }
  });
})();
