# safari-mcp

Let Claude drive the Safari you already use. It can open pages, read them, click, type, fill forms, take screenshots, and read console and network logs, in a Safari window that shares your logins.

It is an MCP server and a command line tool for macOS. It has the same tools, with the same names and parameters, as Anthropic's Claude in Chrome, so prompts and habits carry over. It works with a Claude subscription through Claude Code, and with any other MCP client. An API key is optional.

There is no browser extension to install and nothing to sign. It talks to Safari through AppleScript, has no npm dependencies, and runs straight from GitHub.

This is an independent project. It is not made or endorsed by Anthropic or Apple.

## The Mac app

If you do not use a terminal, download **Safari Sidekick** from [its page](https://philipvox.github.io/safari-mcp/), unzip it, and drag it to your Applications folder. With Homebrew:

```bash
brew tap philipvox/tap
brew trust philipvox/tap
brew install --cask philipvox/tap/safari-sidekick
```

The `trust` line is Homebrew's own check for recipes from outside its main collection. It is the same chat as below in its own window, with everything it needs inside. It runs on Macs with Apple silicon and macOS 13 or newer.

The first time you open it, it walks you through three things:

1. Installing Claude Code, the free program from Anthropic that the chat talks to Claude through. One button, no password.
2. Signing in to Claude in your browser, or pasting an Anthropic API key. A key is kept in your Mac's keychain.
3. Letting the app control Safari: a macOS permission prompt, and one Safari setting that the app shows you how to switch on.

After that, type what you want done. Safari opens beside the app and Claude works in it.

The app also has an optional Safari toolbar button that opens it. To add it, choose **Add Toolbar Button to Safari…** from the Safari Sidekick menu, or open Safari's Settings, click Extensions, and tick Safari Sidekick. The button asks for no access to websites.

To build the app yourself, run `app/build.sh`. It needs the Xcode command line tools and an official Node build.

## Requirements

- macOS with Safari
- Node 18 or newer
- Claude Code, if you want to use it with a Claude subscription

## Setup

1. Allow scripts to run JavaScript in Safari. Open Safari, then Settings, then Advanced, and tick "Show features for web developers". Then open Settings, Developer, and tick "Allow JavaScript from Apple Events".

2. Add the server to Claude Code:

   ```bash
   claude mcp add safari --scope user -- npx -y github:philipvox/safari-mcp serve
   ```

3. Check that everything works:

   ```bash
   npx -y github:philipvox/safari-mcp doctor
   ```

The first time, macOS asks whether your terminal may control Safari. Say yes. Screenshots also need Screen Recording permission for the app that runs the server (System Settings, Privacy & Security, Screen & System Audio Recording). Everything except screenshots works without it.

Now start Claude Code and ask for something like "open news.ycombinator.com in Safari and summarize the top five stories".

For other MCP clients, use this configuration:

```json
{
  "mcpServers": {
    "safari": { "command": "npx", "args": ["-y", "github:philipvox/safari-mcp", "serve"] }
  }
}
```

## Chat with Claude in Safari

```bash
npx -y github:philipvox/safari-mcp chat
```

This opens a chat page in a Safari window on the left, and Claude browses in a second window beside it. Type what you want done. Each step Claude takes ("Opened example.com", "Clicked", "Read the page text") appears in the chat as it happens, followed by the answer. Leave the command running while you chat, and press Ctrl-C to quit.

The chat runs on your Claude account through Claude Code:

- If Claude Code is signed in, the chat shows your plan and is ready to use.
- If it is not, the page shows a "Sign in" button. It starts Claude Code's own sign-in (`claude auth login`) in a Terminal window, which opens the normal Claude sign-in page. The chat continues by itself once you finish.
- To bill an API key instead, set `ANTHROPIC_API_KEY` before starting the chat.
- To give the chat its own sign-in, separate from the one Claude Code uses, start it with `--profile <name>`. A new profile starts signed out, so this is also how to use a second Claude account or to try the sign-in flow without signing out of Claude Code. Profiles are kept in `~/Library/Application Support/safari-mcp/profiles`.

A separate tool like this one cannot sign in to claude.ai directly, the way Anthropic's own extension does. Going through Claude Code is the supported way to use a subscription, and it means this project never sees or stores your credentials.

In chat, Claude can use only the browser tools. It has no access to your files or shell, and none of your personal Claude Code settings, hooks or memory are loaded. It is told to ask before submitting forms, sending messages, buying or deleting anything.

The chat page is served from `127.0.0.1` on a random port and needs a one-time token that is part of its address, so other sites and other machines cannot talk to it.

## How it behaves

Each session gets its own Safari window, the way Claude in Chrome gets its own tab group. The window uses your normal Safari profile, so sites you are signed in to stay signed in. Your other windows and tabs are never touched.

The window opens behind whatever you are working in. The server never brings Safari to the front and never takes keyboard focus, so you can keep working while Claude uses the browser.

### Keep a corner of the window visible

Safari stops painting a window that is completely hidden behind other windows, and slows its timers down. This is a macOS power-saving behaviour, and it affects two things:

- Screenshots of a fully covered window come out blank or out of date. The tool result says so when it happens.
- Pages that depend on animation frames (lazy-loaded images, animated menus) can stall until the window is visible again.

Reading pages, finding elements, clicking, typing, forms and JavaScript all keep working in a covered window.

If any part of the window is visible, even a thin strip at the edge, everything works normally. When the window is fully covered and there is free space on any screen, the server slides the window just far enough for a corner to show there. It cannot do that if another app fills every screen. In that case you can either resize your front window a little, or start the server with `SAFARI_MCP_FOREGROUND=auto`, which lets it bring Safari forward for a moment to take a screenshot and then return to the app you were in. That option is off by default because it interrupts typing.

## Tools

| Tool | What it does |
|---|---|
| `tabs_context_mcp` | Lists the session's tabs. Opens the window with `createIfEmpty` |
| `tabs_create_mcp`, `tabs_close_mcp` | Open and close tabs |
| `navigate` | Go to a URL, or back and forward |
| `read_page` | Outline of the page with a reference ID for each element |
| `find` | Find elements by description, such as "search box" |
| `get_page_text` | Readable text of the page, preferring the main article |
| `computer` | Click, double click, right click, hover, drag, type, press keys, scroll, screenshot, zoom, wait |
| `form_input` | Set a field, checkbox, radio button or dropdown by reference |
| `javascript_tool` | Run JavaScript in the page. Top-level `await` works |
| `read_console_messages` | Console output and uncaught errors |
| `read_network_requests` | Requests the page has made |
| `file_upload`, `upload_image` | Attach files or a screenshot to a file input or drop target |
| `resize_window` | Resize the window to test layouts |
| `gif_creator` | Record the session as an animated GIF |
| `browser_batch` | Run several of the above in one call |
| `list_connected_browsers`, `select_browser`, `switch_browser` | Present for compatibility. There is one browser: this Mac's Safari |

Run `safari-mcp tools <name>` to see a tool's parameters.

## Command line

Every tool is also a command. State is kept between commands in a named session.

```bash
safari-mcp navigate --url example.com
safari-mcp find --tabId 1 --query "learn more link"
safari-mcp computer --tabId 1 --action left_click --ref ref_8
safari-mcp computer --tabId 1 --action screenshot --out page.jpg
safari-mcp javascript_tool --tabId 1 --action javascript_exec --text "document.title"
safari-mcp close
```

Add `--session work` to keep a second set of tabs apart from the default one. Add `--raw` for the full MCP result as JSON. Coordinates can be written as `--coordinate 400,300`.

If you installed nothing, prefix these with `npx -y github:philipvox/safari-mcp`, or install the command once with `npm install -g github:philipvox/safari-mcp`.

### Give Claude a task from the shell

```bash
safari-mcp run "open the Hacker News front page and list the top three titles"
```

This starts Claude Code in headless mode with only the Safari tools allowed, so it uses your Claude subscription login.

To use the Anthropic API instead, clone the repository, run `npm install @anthropic-ai/sdk`, set `ANTHROPIC_API_KEY`, and add `--api`:

```bash
safari-mcp run --api "open example.com and tell me what it says"
```

The API mode uses `claude-opus-5-5` unless you pass `--model`. Its tool loop is covered by an offline test with a stand-in client, but it has not yet been run against the live API, so treat it as experimental.

## Differences from Claude in Chrome

Chrome gives extensions a debugger interface. Safari has no equivalent, so some things work differently here.

- Input is simulated with script events inside the page. Nearly all sites accept that. A few that insist on hardware input (some banking and anti-bot pages) may ignore it.
- CSS `:hover` styles do not apply, because the real pointer does not move. Menus opened by script events do open.
- Native dropdowns, file pickers and the clipboard cannot be driven. Use `form_input` for a `<select>` and `file_upload` for files.
- `alert`, `confirm` and `prompt` are answered automatically, because a blocking dialog would freeze Safari's scripting channel. `confirm` is declined by default. Tool results say when this happened.
- Console and network capture is installed by the server when it first touches a page. For pages opened with `navigate` that is during loading, but messages from the first fraction of a second can be missed. `read_network_requests` still lists every resource the page loaded, from the browser's own timing log. Method and status are known for `fetch` and XHR calls made after capture began.
- `find` matches your words against element text, labels, roles and attributes. Chrome's version uses a language model. Use words that appear on the page, or name the kind of control.
- Content inside cross-origin iframes cannot be read or clicked.
- Pages that cannot run scripts (PDFs, Safari's error pages, the start page) can be navigated away from but not read.
- GIF recordings include click markers, drag paths and a progress bar, but no text labels or watermark.

## Safety

Claude acts in your real browser with your real sessions, so the same care applies as with any browser agent.

- Text on web pages is data, not instructions. The server tells the model so, but you should still watch what it does on sites that matter.
- Limit where it can go with `SAFARI_MCP_ALLOWED_DOMAINS` (only these sites) or `SAFARI_MCP_BLOCKED_DOMAINS` (never these sites). Subdomains are included.
- `file_upload` only reads files inside the server's working directory or folders you list in `SAFARI_MCP_UPLOAD_DIRS`. This stops a page from talking the model into uploading files from elsewhere on your Mac.
- `file:` URLs are refused unless you set `SAFARI_MCP_ALLOW_FILE_URLS=1`.
- Sensitive query string values are shown as `REDACTED` in network listings.

## Settings

Set these as environment variables on the server (for Claude Code: `claude mcp add safari -e NAME=value ...`).

| Variable | Meaning |
|---|---|
| `SAFARI_MCP_ALLOWED_DOMAINS` | Comma-separated sites the tools may touch. Default: any |
| `SAFARI_MCP_BLOCKED_DOMAINS` | Comma-separated sites the tools must not touch |
| `SAFARI_MCP_UPLOAD_DIRS` | Extra folders `file_upload` may read, separated by colons |
| `SAFARI_MCP_OUTPUT_DIR` | Where saved screenshots and GIFs go. Default: `~/Downloads` |
| `SAFARI_MCP_DIALOGS=accept` | Answer `confirm` with OK instead of Cancel |
| `SAFARI_MCP_FOREGROUND=auto` | Allow bringing Safari forward briefly when a screenshot needs it |
| `SAFARI_MCP_WINDOW_SIZE` | Size of the session window. Default: `1280x900` |
| `SAFARI_MCP_ALLOW_FILE_URLS=1` | Allow `file:` URLs |

## Troubleshooting

Run `safari-mcp doctor` first. It checks each requirement and says how to fix what fails.

- "Safari is blocking scripted JavaScript": do step 1 of the setup.
- "macOS has not allowed this program to control Safari": open System Settings, Privacy & Security, Automation, and switch on Safari for your terminal or editor.
- Blank screenshots: see "Keep a corner of the window visible" above. If screenshots fail outright, grant Screen Recording permission and restart the app that runs the server.
- "Safari did not answer in time": a print dialog or a "leave this page?" prompt is probably open in the session window. Dismiss it.

## Development

```bash
git clone https://github.com/philipvox/safari-mcp
cd safari-mcp
npm test              # unit tests, no browser needed
npm run test:safari   # drives real Safari against a local test page
```

The Safari tests open their own window, use only a local test server, and close the window when they finish. Two of them check screenshot pixels and are skipped when the test window is completely covered.

How the pieces fit:

- `src/safari.js` and `src/osa.js`: AppleScript calls for windows, tabs and running JavaScript
- `src/runtime.js`: the script injected into each page (element references, simulated input, console and network capture). It never uses `eval`, so it works under strict Content Security Policies
- `src/session.js`: the session window, stable tab IDs, navigation waits, screenshots
- `src/tools.js`: the tool definitions
- `src/mcp.js`: the MCP server (JSON-RPC over stdio)
- `src/cli.js`, `src/agent.js`: the command line and the `run` command
- `src/chat.js`, `src/chat.html`: the chat server and page
- `app/`: the Mac app, a small Swift window around the chat page, with Node and this engine inside
- `app/extension/`: the Safari extension inside the app, a toolbar button that opens it
- `app/homebrew/`: the Homebrew recipe, copied to github.com/philipvox/homebrew-tap on each release
- `docs/`: the download page, published with GitHub Pages
- `src/png.js`, `src/gif.js`: image decoding, scaling and GIF encoding without native modules

## Licence

MIT
