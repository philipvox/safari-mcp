# Changelog

## 0.7.4 (beta)

- The panel's close button works. Closing, and reading the page you are on, now go straight between the panel and the page, instead of through the part of the extension that Safari was not passing messages to.

## 0.7.3 (beta)

- The Safari panel could stay blank: its requests were dropped before reaching the app. It now talks to the app directly, shows "Connecting" while it waits, and says what is wrong if the app does not answer.
- A tidier header in the panel and the app: the plan sits under the name, and New chat and Close are matching icon buttons.
- Local builds no longer take over Safari's toolbar button from the installed app.
- Setup: if the first Safari check is slow because macOS is still asking whether Safari Sidekick may control Safari, the app now says so, and that the message can be hidden behind other windows. It used to blame a page dialog.

## 0.7.2 (beta)

- While Claude acts on a page, a "Claude is working here" bar shows at the top of it, with a glow around the page. Its Stop button stops Claude at the next step. The bar is never part of what Claude reads, clicks or screenshots, and it leaves when Claude finishes. Turn it off with `SAFARI_MCP_INDICATOR=0`.

## 0.7.1 (beta)

- The sign-in step is now "Use your Claude Code sign-in", and says plainly that you sign in to Anthropic's own Claude Code, with your own account, for your own use.
- The README and download page explain how accounts work: your own plan for ordinary personal use, and an API key for heavier or automated use, with a link to Anthropic's rules.

## 0.7.0 (beta)

- Stop now says "Stopped." instead of reporting an error.
- Errors from Claude Code, such as a rejected API key or a signed-out account, are shown once, in plain words, with what to do.
- New Allow Screenshots menu item. When a screenshot fails, Claude names the app and the menu item.
- New Report a Problem menu item, which opens a GitHub issue with the app and macOS versions filled in.
- The app tells you when a newer version is out.
- If you quit the app while a Safari panel is open, the panel no longer starts it again in the background. Hidden panels stop checking for news.
- The app now ships with Node's licence, and the repository lists third-party notices.

## 0.6.0

- A Safari panel: click the toolbar button on any page to ask about it. The page and any highlighted text go with your message.
- Claude can act in the tab the panel is on, without touching your other tabs.
- Add current page in the app's window.

## 0.5.0

- Safari toolbar button that opens the app.
- Download page and Homebrew install.

## 0.4.1

- The Mac app, renamed Safari Sidekick.

## 0.4.0

- First Mac app release, with setup inside the window: install Claude Code, sign in or use an API key, and the Safari setting.
