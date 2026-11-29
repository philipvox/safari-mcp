// The toolbar button. Safari passes the message to the extension's native half inside the app,
// which opens Safari Sidekick. The extension asks for no access to websites.
browser.action.onClicked.addListener(async () => {
  try {
    const reply = await browser.runtime.sendNativeMessage('com.philipglenn.safarisidekick', { action: 'open' });
    if (reply && reply.ok === false) console.error('Safari Sidekick did not open:', reply.error);
  } catch (e) {
    console.error('Safari Sidekick did not open:', e);
  }
});
