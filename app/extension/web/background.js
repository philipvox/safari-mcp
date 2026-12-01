// The toolbar button opens a Safari Sidekick panel on the current page. The panel talks to the
// app through this script and the extension's native half, because Safari does not let a web page,
// or a panel inside one, reach the app's local server directly.
const APP = 'com.philipglenn.safarisidekick';
const native = (msg) => browser.runtime.sendNativeMessage(APP, msg);

browser.action.onClicked.addListener(async (tab) => {
  try {
    await browser.scripting.executeScript({ target: { tabId: tab.id }, func: (id) => { window.__sidekickTab = id; }, args: [tab.id] });
    await browser.scripting.executeScript({ target: { tabId: tab.id }, files: ['panel.js'] });
  } catch (e) {
    // Safari's own pages (start page, settings, PDFs) cannot hold a panel: open the app instead.
    native({ action: 'open' }).catch(() => {});
  }
});

browser.runtime.onMessage.addListener((msg, sender) => {
  if (!msg || typeof msg !== 'object') return;
  // Only this extension's own parts can send these: web pages have no access to runtime messages.
  if (!sender || sender.id !== browser.runtime.id) return;
  if (msg.type === 'native') return native(msg.msg);
  if (msg.type === 'getContext') return browser.tabs.sendMessage(msg.tabId, { type: 'collect' });
  if (msg.type === 'closePanel') return browser.tabs.sendMessage(msg.tabId, { type: 'close' });
});
