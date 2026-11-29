// The toolbar button opens a Safari Sidekick panel on the current page. The panel talks to the
// app through this script and the extension's native half, because Safari does not let a web page,
// or a panel inside one, reach the app's local server directly.
const APP = 'com.philipglenn.safarisidekick';
const native = (msg) => browser.runtime.sendNativeMessage(APP, msg);
const panelPage = browser.runtime.getURL('sidebar.html');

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
  // Only the panel itself may talk to the app or read its page.
  if (!sender || !String(sender.url || '').startsWith(panelPage)) return;
  if (msg.type === 'native') return native(msg.msg);
  if (msg.type === 'getContext') return browser.tabs.sendMessage(msg.tabId, { type: 'collect' });
  if (msg.type === 'closePanel') return browser.tabs.sendMessage(msg.tabId, { type: 'close' });
});
