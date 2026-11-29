// AppleScript operations on Safari windows and tabs.
import { osa, run, withSource, SafariError } from './osa.js';

const MARK = '@@SMCP:';

const DO_JS = `
on run argv
  set wid to (item 1 of argv) as integer
  set idx to (item 2 of argv) as integer
  set expectCount to (item 3 of argv) as integer
  set src to item 5 of argv
  if (item 4 of argv) is "file" then set src to (read POSIX file src as «class utf8»)
  tell application "Safari"
    if not (exists window id wid) then return "${MARK}NOWINDOW"
    set n to count of tabs of window id wid
    if expectCount > 0 and n is not expectCount then return "${MARK}COUNT"
    if idx > n then return "${MARK}COUNT"
    with timeout of 45 seconds
      set r to do JavaScript src in tab idx of window id wid
    end timeout
  end tell
  if r is missing value then return "${MARK}NOVALUE"
  return r as text
end run`;

// Runs JavaScript in a tab. Returns the string result, or throws SafariError.
// code "COUNT" means the tab list changed and the caller should resync.
export async function doJS(windowId, index, source, expectCount = 0) {
  const out = await withSource(source, (mode, payload) =>
    osa(DO_JS, [windowId, index, expectCount, mode, payload])
  );
  if (out.startsWith(MARK)) {
    const code = out.slice(MARK.length);
    if (code === 'NOWINDOW') throw new SafariError('The Safari automation window was closed.', 'NOWINDOW');
    if (code === 'COUNT') throw new SafariError('The tab list changed.', 'COUNT');
    if (code === 'NOVALUE') {
      throw new SafariError(
        'This tab cannot run scripts right now (an empty start page, a PDF, an error page, or a page still loading). Navigate it to a web page first.',
        'NOVALUE'
      );
    }
  }
  return out;
}

const LIST = `
on run argv
  set wid to (item 1 of argv) as integer
  set sep to (character id 9)
  tell application "Safari"
    if not (exists window id wid) then return "${MARK}NOWINDOW"
    set out to "cur=" & (index of current tab of window id wid) & linefeed
    repeat with t in tabs of window id wid
      set u to URL of t
      if u is missing value then set u to ""
      set nm to name of t
      if nm is missing value then set nm to ""
      set out to out & (index of t) & sep & u & sep & nm & linefeed
    end repeat
    return out
  end tell
end run`;

// Returns null when the window is gone, else { current, tabs: [{index,url,title}] }.
export async function listTabs(windowId) {
  const out = await osa(LIST, [windowId]);
  if (out.startsWith(MARK)) return null;
  const lines = out.split('\n');
  const current = Number((lines.shift() || '').replace('cur=', '')) || 1;
  const tabs = [];
  for (const line of lines) {
    const m = line.match(/^(\d+)\t([^\t]*)\t(.*)$/);
    if (m) tabs.push({ index: Number(m[1]), url: m[2], title: m[3] });
    else if (tabs.length && line) tabs[tabs.length - 1].title += ' ' + line;
  }
  return { current, tabs };
}

const ALL_TABS = `
on run argv
  set sep to (character id 9)
  set out to ""
  tell application "Safari"
    repeat with w in windows
      try
        set out to out & "W" & sep & (id of w) & sep & (index of current tab of w) & linefeed
        repeat with t in tabs of w
          set u to URL of t
          if u is missing value then set u to ""
          set nm to name of t
          if nm is missing value then set nm to ""
          set out to out & "T" & sep & (index of t) & sep & u & sep & nm & linefeed
        end repeat
      end try
    end repeat
  end tell
  return out
end run`;

// Every Safari window, front to back: [{ windowId, current, tabs: [{index,url,title}] }].
export async function allTabs() {
  const out = await osa(ALL_TABS);
  const wins = [];
  for (const line of out.split('\n')) {
    let m;
    if ((m = line.match(/^W\t(\d+)\t(\d+)$/))) wins.push({ windowId: Number(m[1]), current: Number(m[2]), tabs: [] });
    else if ((m = line.match(/^T\t(\d+)\t([^\t]*)\t(.*)$/)) && wins.length) wins[wins.length - 1].tabs.push({ index: Number(m[1]), url: m[2], title: m[3] });
  }
  return wins;
}

const web = (u) => /^https?:/i.test(u || '');
const sameURL = (a, b) => String(a || '').replace(/#.*$/, '') === String(b || '').replace(/#.*$/, '');

// The tab showing url, preferring the frontmost window's current tab. Windows in skip are ignored.
export function pickTab(wins, url, skip = []) {
  const usable = wins.filter((w) => !skip.includes(w.windowId));
  for (const w of usable) {
    const t = w.tabs.find((x) => x.index === w.current);
    if (t && sameURL(t.url, url)) return { windowId: w.windowId, ...t };
  }
  for (const w of usable) {
    const t = w.tabs.find((x) => sameURL(x.url, url));
    if (t) return { windowId: w.windowId, ...t };
  }
  return null;
}

// The web page in the frontmost window that is not in skip.
export function pickFront(wins, skip = []) {
  for (const w of wins) {
    if (skip.includes(w.windowId)) continue;
    const t = w.tabs.find((x) => x.index === w.current);
    if (t && web(t.url)) return { windowId: w.windowId, ...t };
  }
  return null;
}

const NEW_WINDOW = `
on run argv
  set w to (item 1 of argv) as integer
  set h to (item 2 of argv) as integer
  tell application "Safari"
    set existing to {}
    try
      set existing to id of every window
    end try
    make new document with properties {URL:"about:blank"}
    set found to 0
    repeat 40 times
      repeat with x in windows
        set xi to id of x
        if existing does not contain xi then
          try
            if (count of tabs of x) > 0 then set found to xi
          end try
        end if
        if found is not 0 then exit repeat
      end repeat
      if found is not 0 then exit repeat
      delay 0.05
    end repeat
    if found is 0 then error "Safari did not open a new window."
    try
      set b to bounds of window id found
      set px to item 1 of b
      set py to item 2 of b
      if (count of argv) > 3 then
        if ((item 3 of argv) as integer) is not -1 then
          set px to (item 3 of argv) as integer
          set py to (item 4 of argv) as integer
        end if
      end if
      set bounds of window id found to {px, py, px + w, py + h}
    end try
    -- A chat window asked to stay in front of the window it controls.
    if (count of argv) > 4 then
      set keep to (item 5 of argv) as integer
      if keep > 0 then
        try
          if exists window id keep then set index of window id keep to 1
        end try
      end if
    end if
    return found
  end tell
end run`;

export async function newWindow(width = 1280, height = 900, { x = -1, y = -1, keepFront = 0 } = {}) {
  return Number(await osa(NEW_WINDOW, [width, height, Math.round(x), Math.round(y), Math.round(keepFront) || 0]));
}

const NEW_TAB = `
on run argv
  set wid to (item 1 of argv) as integer
  tell application "Safari"
    if not (exists window id wid) then return "${MARK}NOWINDOW"
    tell window id wid
      set keep to current tab
      make new tab with properties {URL:"about:blank"}
      set n to count of tabs
      set current tab to keep
    end tell
    return n
  end tell
end run`;

export async function newTab(windowId) {
  const out = await osa(NEW_TAB, [windowId]);
  if (out.startsWith(MARK)) throw new SafariError('The Safari automation window was closed.', 'NOWINDOW');
  return Number(out);
}

const TAB_CMD = (body) => `
on run argv
  set wid to (item 1 of argv) as integer
  set idx to (item 2 of argv) as integer
  tell application "Safari"
    if not (exists window id wid) then return "${MARK}NOWINDOW"
    if idx > (count of tabs of window id wid) then return "${MARK}COUNT"
    ${body}
  end tell
  return "ok"
end run`;

async function tabCmd(body, windowId, index, extra = []) {
  const out = await osa(TAB_CMD(body), [windowId, index, ...extra]);
  if (out === MARK + 'NOWINDOW') throw new SafariError('The Safari automation window was closed.', 'NOWINDOW');
  if (out === MARK + 'COUNT') throw new SafariError('The tab list changed.', 'COUNT');
  return out;
}

export const closeTab = (w, i) => tabCmd('close tab idx of window id wid', w, i);
export const setURL = (w, i, url) => tabCmd('set URL of tab idx of window id wid to (item 3 of argv)', w, i, [url]);
export const showTab = (w, i) =>
  tabCmd(
    `if miniaturized of window id wid then set miniaturized of window id wid to false
    if (index of current tab of window id wid) is not idx then set current tab of window id wid to tab idx of window id wid`,
    w,
    i
  );

const BOUNDS = `
on run argv
  set wid to (item 1 of argv) as integer
  tell application "Safari"
    if not (exists window id wid) then return "${MARK}NOWINDOW"
    if (count of argv) > 1 then
      set b to bounds of window id wid
      set bounds of window id wid to {item 1 of b, item 2 of b, (item 1 of b) + ((item 2 of argv) as integer), (item 2 of b) + ((item 3 of argv) as integer)}
    end if
    set b to bounds of window id wid
    return ((item 1 of b) as text) & "," & (item 2 of b) & "," & (item 3 of b) & "," & (item 4 of b)
  end tell
end run`;

// Returns { x, y, width, height } of the window in screen points; sets the size first if given.
export async function windowBounds(windowId, width, height) {
  const out = await osa(BOUNDS, width ? [windowId, Math.round(width), Math.round(height)] : [windowId]);
  if (out.startsWith(MARK)) throw new SafariError('The Safari automation window was closed.', 'NOWINDOW');
  const [x1, y1, x2, y2] = out.split(',').map(Number);
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

// Safari stops painting a window that is completely covered. This looks for screen area that no
// window in front of ours covers and, if there is some, slides our window so a corner shows there.
// It never changes window order or focus. Returns { state: 'visible' | 'moved' | 'covered' | 'offscreen' }.
// Pure geometry, shared with the JXA script below and unit-tested on its own. Rectangles are
// { x, y, w, h } in screen points. Finds the smallest slide that puts a free 32pt cell under `mine`.
export function planReveal(mine, cover, areas) {
  var CELL = 32, best = null, bestCost = Infinity, any = false;
  for (var s = 0; s < areas.length; s++) {
    var a = areas[s];
    for (var y = a.y; y + CELL <= a.y + a.h; y += CELL) {
      for (var x = a.x; x + CELL <= a.x + a.w; x += CELL) {
        var hit = false;
        for (var c = 0; c < cover.length && !hit; c++) {
          var k = cover[c];
          hit = x < k.x + k.w && x + CELL > k.x && y < k.y + k.h && y + CELL > k.y;
        }
        if (hit) continue;
        any = true;
        var dx = x < mine.x ? x - mine.x : x + CELL > mine.x + mine.w ? x + CELL - (mine.x + mine.w) : 0;
        var dy = y < mine.y ? y - mine.y : y + CELL > mine.y + mine.h ? y + CELL - (mine.y + mine.h) : 0;
        var cost = Math.abs(dx) + Math.abs(dy);
        if (cost < bestCost) { bestCost = cost; best = { dx: dx, dy: dy }; }
      }
    }
  }
  if (!any) return { state: 'covered' };
  if (bestCost === 0) return { state: 'visible' };
  return { state: 'moved', dx: best.dx, dy: best.dy };
}

const REVEAL = `
ObjC.import('CoreGraphics'); ObjC.import('AppKit');
function run(argv) {
  var wid = Number(argv[0]);
  var opts = $.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements;
  var list = ObjC.deepUnwrap(ObjC.castRefToObject($.CGWindowListCopyWindowInfo(opts, 0)));
  var mine = null, cover = [];
  for (var i = 0; i < list.length; i++) {
    var w = list[i], b = w.kCGWindowBounds;
    if (w.kCGWindowNumber === wid) { mine = { x: b.X, y: b.Y, w: b.Width, h: b.Height }; break; }
    if (w.kCGWindowAlpha > 0.05 && b.Width >= 24 && b.Height >= 24) cover.push({ x: b.X, y: b.Y, w: b.Width, h: b.Height });
  }
  if (!mine) return JSON.stringify({ state: 'offscreen' });
  var screens = ObjC.unwrap($.NSScreen.screens);
  var top = screens[0].frame.size.height;
  var areas = [];
  for (var s = 0; s < screens.length; s++) {
    var v = screens[s].visibleFrame;
    areas.push({ x: v.origin.x, y: top - (v.origin.y + v.size.height), w: v.size.width, h: v.size.height });
  }
  var plan = (${planReveal.toString()})(mine, cover, areas);
  if (plan.state !== 'moved') return JSON.stringify(plan);
  var win = Application('Safari').windows.byId(wid);
  win.bounds = { x: mine.x + plan.dx, y: mine.y + plan.dy, width: mine.w, height: mine.h };
  return JSON.stringify({ state: 'moved' });
}`;

export async function reveal(windowId) {
  try {
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', REVEAL, String(windowId)], { timeout: 20000 });
    return JSON.parse(stdout.trim());
  } catch {
    return { state: 'unknown' };
  }
}

// Brings the session window to the front of everything, so Safari paints it. Only used when the
// user opts in with SAFARI_MCP_FOREGROUND=auto, because it takes keyboard focus for a moment.
export async function raise(windowId) {
  const out = await osa(
    `on run argv
  set wid to (item 1 of argv) as integer
  tell application "Safari"
    if not (exists window id wid) then return "${MARK}NOWINDOW"
    set index of window id wid to 1
    activate
  end tell
  return "ok"
end run`,
    [windowId]
  );
  if (out.startsWith(MARK)) throw new SafariError('The Safari automation window was closed.', 'NOWINDOW');
}

export async function safariVersion() {
  return osa('tell application "Safari" to return version');
}
