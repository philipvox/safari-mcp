// Tests that need no browser. Run with: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { decodePNG, encodePNG, resample, fillRect } from '../src/png.js';
import { encodeGIF } from '../src/gif.js';
import { replBody } from '../src/repl.js';
import { normalizeURL, TOOLS } from '../src/tools.js';
import { parseArgs } from '../src/cli.js';
import { handle } from '../src/mcp.js';
import { agentLoop } from '../src/agent.js';
import { explain } from '../src/osa.js';
import { RUNTIME_SOURCE } from '../src/runtime.js';
import { planReveal } from '../src/safari.js';
import { mapClaudeEvent, describeTool, startChat, profileDir, withClaudePath, withPage, newerVersion, friendlyError } from '../src/chat.js';

const AsyncFunction = (async () => {}).constructor;
const evalRepl = (code) => new AsyncFunction(replBody(code))();

function gradient(w, h) {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    data[i] = (x * 7) & 255; data[i + 1] = (y * 5) & 255; data[i + 2] = (x + y) & 255; data[i + 3] = 255;
  }
  return { width: w, height: h, data };
}

test('png round trip keeps every pixel', () => {
  const img = gradient(37, 23);
  const back = decodePNG(encodePNG(img));
  assert.equal(back.width, 37);
  assert.equal(back.height, 23);
  assert.ok(back.data.equals(img.data));
});

test('resample crops and averages', () => {
  const img = { width: 4, height: 2, data: Buffer.alloc(32, 255) };
  fillRect(img, 0, 0, 2, 2, [0, 0, 0]);
  const half = resample(img, 0, 0, 4, 2, 2, 1);
  assert.deepEqual([...half.data.subarray(0, 3)], [0, 0, 0]);
  assert.deepEqual([...half.data.subarray(4, 7)], [255, 255, 255]);
  const mixed = resample(img, 1, 0, 2, 2, 1, 1);
  assert.ok(mixed.data[0] > 100 && mixed.data[0] < 150);
});

// A small GIF reader, so the encoder is checked by decoding what it wrote.
function decodeGIF(buf) {
  assert.equal(buf.toString('latin1', 0, 6), 'GIF89a');
  const width = buf.readUInt16LE(6), height = buf.readUInt16LE(8);
  const palette = buf.subarray(13, 13 + 768);
  let p = 13 + 768;
  const frames = [];
  while (buf[p] !== 0x3b) {
    if (buf[p] === 0x21) {
      p += 2;
      while (buf[p]) p += buf[p] + 1;
      p++;
    } else if (buf[p] === 0x2c) {
      p += 10;
      const min = buf[p++];
      const bytes = [];
      while (buf[p]) { bytes.push(...buf.subarray(p + 1, p + 1 + buf[p])); p += buf[p] + 1; }
      p++;
      const clear = 1 << min, eoi = clear + 1;
      let size = min + 1, dict = [], prev = null, cur = 0, bits = 0;
      const out = [];
      const reset = () => { dict = []; for (let i = 0; i < clear; i++) dict[i] = [i]; dict[clear] = []; dict[eoi] = null; size = min + 1; prev = null; };
      reset();
      for (const b of bytes) {
        cur |= b << bits; bits += 8;
        while (bits >= size) {
          const code = cur & ((1 << size) - 1);
          cur >>>= size; bits -= size;
          if (code === clear) { reset(); continue; }
          if (code === eoi) { bits = -1e9; break; }
          let entry;
          if (code < dict.length) entry = dict[code];
          else { assert.equal(code, dict.length, 'bad LZW code'); entry = prev.concat(prev[0]); }
          out.push(...entry);
          if (prev && dict.length < 4096) dict.push(prev.concat(entry[0]));
          if (dict.length === (1 << size) && size < 12) size++;
          prev = entry;
        }
      }
      frames.push(out);
    } else throw new Error('unexpected block ' + buf[p]);
  }
  return { width, height, palette, frames };
}

test('gif encoder output decodes back to the right colours', () => {
  const a = { width: 60, height: 40, data: Buffer.alloc(60 * 40 * 4, 255), delay: 100 };
  fillRect(a, 0, 0, 30, 40, [255, 0, 0]);
  const b = gradient(60, 40);
  b.delay = 200;
  const gif = decodeGIF(encodeGIF([a, b]));
  assert.equal(gif.width, 60);
  assert.equal(gif.frames.length, 2);
  assert.equal(gif.frames[0].length, 2400);
  assert.equal(gif.frames[1].length, 2400);
  const rgb = (frame, x, y) => { const i = frame[y * 60 + x] * 3; return [gif.palette[i], gif.palette[i + 1], gif.palette[i + 2]]; };
  const red = rgb(gif.frames[0], 5, 5), white = rgb(gif.frames[0], 50, 5);
  assert.ok(red[0] > 240 && red[1] < 16 && red[2] < 16, `red was ${red}`);
  assert.ok(white.every((v) => v > 240), `white was ${white}`);
  // Gradient pixels should land near their true colour.
  const got = rgb(gif.frames[1], 20, 10), want = [140, 50, 30];
  assert.ok(got.every((v, i) => Math.abs(v - want[i]) < 40), `gradient pixel was ${got}`);
});

test('repl: last expression is returned', async () => {
  assert.equal(await evalRepl('1 + 1'), 2);
  assert.equal(await evalRepl('const a = 2; a * 21'), 42);
  assert.equal(await evalRepl('const a = 2\nconst b = 3\na + b'), 5);
  assert.equal(await evalRepl('let s = 0; for (const n of [1,2,3]) { s += n }\ns'), 6);
  assert.equal(await evalRepl('"a;b"'), 'a;b');
  assert.deepEqual(await evalRepl('({ a: 1 })'), { a: 1 });
  assert.deepEqual(await evalRepl('[1, 2].map(x => x * 2)'), [2, 4]);
  assert.equal(await evalRepl('`multi\nline;` + 1'), 'multi\nline;1');
});

test('repl: await, statements, and explicit return', async () => {
  assert.equal(await evalRepl('await Promise.resolve(7)'), 7);
  assert.equal(await evalRepl('const v = await Promise.resolve(3); v + 1;'), 4);
  assert.equal(await evalRepl('const x = 5'), undefined);
  assert.equal(await evalRepl('if (true) { 1 }'), undefined);
  assert.equal(await evalRepl('return 9'), 9);
  assert.equal(await evalRepl('function f() { return 4 }\nf()'), 4);
  assert.equal(await evalRepl('// comment\n8 // trailing'), 8);
  assert.equal(await evalRepl(''), undefined);
  assert.throws(() => replBody('const = ;'), SyntaxError);
  await assert.rejects(evalRepl('throw new Error("boom")'), /boom/);
});

test('normalizeURL', () => {
  assert.equal(normalizeURL('example.com'), 'https://example.com');
  assert.equal(normalizeURL('http://a.test/x'), 'http://a.test/x');
  assert.equal(normalizeURL('localhost:3000/app'), 'http://localhost:3000/app');
  assert.equal(normalizeURL('127.0.0.1:8080'), 'http://127.0.0.1:8080');
  assert.equal(normalizeURL('about:blank'), 'about:blank');
  assert.equal(normalizeURL(' Back '), 'back');
  assert.throws(() => normalizeURL('javascript:alert(1)'), /not allowed/);
  assert.throws(() => normalizeURL('file:///etc/passwd'), /off by default/);
  assert.throws(() => normalizeURL(''), /required/);
});

test('cli argument parsing follows the tool schema', () => {
  const computer = TOOLS.find((t) => t.name === 'computer');
  const a = parseArgs(['--tabId', '3', '--action', 'left_click', '--coordinate', '100,200', '--session', 'x'], computer);
  assert.deepEqual(a.input, { tabId: 3, action: 'left_click', coordinate: [100, 200] });
  assert.equal(a.opts.session, 'x');
  const b = parseArgs(['--tab-id=4', '--action', 'screenshot', '--save_to_disk', '--out', 'a.jpg'], computer);
  assert.deepEqual(b.input, { tabId: 4, action: 'screenshot', save_to_disk: true });
  assert.equal(b.opts.out, 'a.jpg');
  const c = parseArgs(['--tabId', '1', '--action', 'type', '--text', '12345'], computer);
  assert.equal(c.input.text, '12345');
  const form = TOOLS.find((t) => t.name === 'form_input');
  assert.equal(parseArgs(['--ref', 'ref_1', '--value', 'true', '--tabId', '1'], form).input.value, true);
  assert.equal(parseArgs(['--ref', 'ref_1', '--value', 'hello', '--tabId', '1'], form).input.value, 'hello');
  const ctx = TOOLS.find((t) => t.name === 'tabs_context_mcp');
  assert.deepEqual(parseArgs(['--createIfEmpty'], ctx).input, { createIfEmpty: true });
  assert.deepEqual(parseArgs(['--json', '{"createIfEmpty":true}'], ctx).input, { createIfEmpty: true });
  assert.throws(() => parseArgs(['--nope', '1'], ctx), /Unknown option/);
});

test('tool list matches the Claude in Chrome tool names', () => {
  const names = TOOLS.map((t) => t.name).sort();
  assert.deepEqual(names, [
    'browser_batch', 'computer', 'file_upload', 'find', 'form_input', 'get_page_text', 'gif_creator', 'javascript_tool',
    'list_connected_browsers', 'navigate', 'read_console_messages', 'read_network_requests', 'read_page', 'resize_window',
    'select_browser', 'switch_browser', 'tabs_close_mcp', 'tabs_context_mcp', 'tabs_create_mcp', 'upload_image'
  ]);
  for (const t of TOOLS) {
    assert.equal(t.inputSchema.type, 'object');
    for (const r of t.inputSchema.required || []) assert.ok(t.inputSchema.properties[r], `${t.name}.${r}`);
  }
});

test('mcp protocol basics', async () => {
  const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, null);
  assert.equal(init.result.protocolVersion, '2025-03-26');
  assert.equal(init.result.serverInfo.name, 'safari-mcp');
  const unknownVersion = await handle({ jsonrpc: '2.0', id: 2, method: 'initialize', params: { protocolVersion: '1999-01-01' } }, null);
  assert.equal(unknownVersion.result.protocolVersion, '2025-06-18');
  assert.equal(await handle({ jsonrpc: '2.0', method: 'notifications/initialized' }, null), null);
  const list = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/list' }, null);
  assert.equal(list.result.tools.length, 20);
  assert.ok(list.result.tools.every((t) => t.inputSchema && t.description));
  const missing = await handle({ jsonrpc: '2.0', id: 4, method: 'nope/nope' }, null);
  assert.equal(missing.error.code, -32601);
  const bad = await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'not_a_tool' } }, null);
  assert.equal(bad.result.isError, true);
});

test('osascript errors become setup instructions', () => {
  assert.equal(explain("execution error: Safari got an error: You must enable 'Allow JavaScript from Apple Events' in the Developer section (8)").code, 'JS_DISABLED');
  assert.equal(explain('execution error: Not authorized to send Apple events to Safari. (-1743)').code, 'NOT_AUTHORIZED');
  assert.equal(explain('execution error: Safari got an error: AppleEvent timed out. (-1712)').code, 'TIMEOUT');
  assert.match(explain('12:20: execution error: Something odd (-99)').message, /Something odd/);
});

test('page runtime is self-contained and never uses eval', () => {
  assert.ok(RUNTIME_SOURCE.startsWith('function pageRuntime'));
  assert.ok(!/\beval\s*\(|new Function\s*\(/.test(RUNTIME_SOURCE));
  new Function(`return (${RUNTIME_SOURCE})`);
});

test('api agent loop runs tools and stops at end_turn', async () => {
  const seen = [];
  const replies = [
    { stop_reason: 'tool_use', content: [{ type: 'text', text: 'Listing browsers.' }, { type: 'tool_use', id: 't1', name: 'select_browser', input: { deviceId: 'safari-local' } }, { type: 'tool_use', id: 't2', name: 'select_browser', input: { deviceId: 'other' } }] },
    { stop_reason: 'end_turn', content: [{ type: 'text', text: 'All done.' }] }
  ];
  const client = { beta: { messages: { create: async (req) => { seen.push(JSON.parse(JSON.stringify(req))); return replies.shift(); } } } };
  const out = await agentLoop({ client, session: null, task: 'do it' });
  assert.equal(out.ok, true);
  assert.equal(out.text, 'All done.');
  assert.equal(seen[0].model, 'claude-opus-5-5');
  assert.equal(seen[0].tools.length, 20);
  const results = seen[1].messages[2].content;
  assert.equal(results.length, 2);
  assert.equal(results[0].tool_use_id, 't1');
  assert.equal(results[0].is_error, undefined);
  assert.equal(results[1].is_error, true);
  const refused = { beta: { messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } } };
  assert.equal((await agentLoop({ client: refused, session: null, task: 'x' })).ok, false);
});

test('planReveal slides the window only as far as needed to show a corner', () => {
  const screen = [{ x: 0, y: 39, w: 1800, h: 1130 }];
  const mine = { x: 300, y: 100, w: 1280, h: 900 };
  // A maximized window in front: nothing is free.
  assert.deepEqual(planReveal(mine, [{ x: 0, y: 39, w: 1800, h: 1130 }], screen), { state: 'covered' });
  // Nothing in front: already visible, so no move.
  assert.deepEqual(planReveal(mine, [], screen), { state: 'visible' });
  // A window in front that leaves part of ours showing.
  assert.deepEqual(planReveal(mine, [{ x: 0, y: 39, w: 900, h: 1130 }], screen), { state: 'visible' });
  // A front window covering the left 1600pt: slide right until 32pt of ours is in the free strip.
  const plan = planReveal(mine, [{ x: 0, y: 39, w: 1600, h: 1130 }], screen);
  assert.equal(plan.state, 'moved');
  assert.equal(plan.dy, 0);
  const right = mine.x + plan.dx + mine.w;
  assert.ok(right >= 1632 && right <= 1664, `right edge ended at ${right}`);
  // Free space only on a second display to the right.
  const two = [{ x: 0, y: 39, w: 1800, h: 1130 }, { x: 1800, y: 0, w: 1920, h: 1080 }];
  const far = planReveal(mine, [{ x: 0, y: 39, w: 1800, h: 1130 }], two);
  assert.equal(far.state, 'moved');
  assert.ok(mine.x + far.dx + mine.w > 1800);
});

test('chat: tool calls are described in plain words', () => {
  assert.equal(describeTool('mcp__safari__navigate', { url: 'https://en.wikipedia.org/wiki/Cat' }), 'Opened en.wikipedia.org');
  assert.equal(describeTool('mcp__safari__navigate', { url: 'example.com' }), 'Opened example.com');
  assert.equal(describeTool('mcp__safari__computer', { action: 'type', text: 'hello' }), 'Typed "hello"');
  assert.equal(describeTool('mcp__safari__computer', { action: 'left_click', ref: 'ref_1' }), 'Clicked');
  assert.equal(describeTool('mcp__safari__find', { query: 'search box' }), 'Looked for "search box"');
  assert.equal(describeTool('mcp__safari__browser_batch', { actions: [{ name: 'navigate', input: { url: 'a.com' } }, { name: 'find', input: {} }, { name: 'computer', input: {} }] }), 'Opened a.com, then 2 more steps');
});

test('chat: Claude Code stream events become page events', () => {
  const state = { sessionId: null, tools: {}, streamed: false };
  const feed = (m) => mapClaudeEvent(m, state);
  assert.deepEqual(feed({ type: 'system', subtype: 'hook_started', session_id: 's1' }), []);
  assert.deepEqual(feed({ type: 'system', subtype: 'init', model: 'claude-opus-5-5', session_id: 's1' }), [{ type: 'init', model: 'claude-opus-5-5' }]);
  assert.equal(state.sessionId, 's1');
  assert.deepEqual(feed({ type: 'stream_event', event: { type: 'message_start' } }), [{ type: 'break' }]);
  assert.deepEqual(feed({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hi' } } }), [{ type: 'text', text: 'Hi' }]);
  // The full assistant message repeats streamed text, so only its tool calls are forwarded.
  const tool = feed({ type: 'assistant', message: { content: [{ type: 'text', text: 'Hi' }, { type: 'tool_use', id: 't1', name: 'mcp__safari__navigate', input: { url: 'example.com' } }] } });
  assert.deepEqual(tool, [{ type: 'tool', id: 't1', label: 'Opened example.com' }]);
  assert.deepEqual(feed({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', is_error: true, content: [{ type: 'text', text: 'Tab 9 does not exist.' }] }] } }),
    [{ type: 'tool_done', id: 't1', ok: false, note: 'Tab 9 does not exist.' }]);
  // Without partial deltas, whole text blocks are forwarded.
  assert.deepEqual(feed({ type: 'assistant', message: { content: [{ type: 'text', text: 'Whole' }] } }), [{ type: 'break' }, { type: 'text', text: 'Whole' }]);
  assert.deepEqual(feed({ type: 'result', is_error: false, result: 'x' }), [{ type: 'done', ok: true, error: '' }]);
  assert.deepEqual(feed({ type: 'result', is_error: true, result: 'Something else failed' }), [{ type: 'done', ok: false, error: 'Something else failed' }]);
  assert.match(feed({ type: 'result', is_error: true, result: 'Not logged in' })[0].error, /claude auth login/);
});

test('chat server only answers this machine with the right token', { skip: process.platform !== 'darwin' ? 'macOS only' : false }, async () => {
  const chat = await startChat({ open: false });
  try {
    const base = `http://127.0.0.1:${chat.port}`;
    assert.equal((await fetch(`${base}/api/status`)).status, 403);
    assert.equal((await fetch(`${base}/api/status`, { headers: { 'x-chat-token': 'wrong' } })).status, 403);
    assert.equal((await fetch(`${base}/?t=nope`)).status, 403);
    const ok = await fetch(`${base}/api/status`, { headers: { 'x-chat-token': chat.token } });
    assert.equal(ok.status, 200);
    const status = await ok.json();
    assert.equal(typeof status.signedIn, 'boolean');
    assert.equal(status.busy, false);
    const page = await fetch(chat.url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Claude in Safari/);
    assert.match(page.headers.get('content-security-policy'), /default-src 'none'/);
    const empty = await fetch(`${base}/api/send`, { method: 'POST', headers: { 'x-chat-token': chat.token, 'content-type': 'application/json' }, body: '{"text":"  "}' });
    assert.equal(empty.status, 400);
  } finally {
    await chat.close();
  }
});

test('chat: profile names are limited to simple words', () => {
  assert.match(profileDir('work-2'), /safari-mcp\/profiles\/work-2$/);
  for (const bad of ['', '../x', "a'b", 'a b', '-x', 'a/b']) assert.throws(() => profileDir(bad));
});

test('chat: Claude Code install folders are added to PATH once', () => {
  const p = withClaudePath('/usr/bin:/opt/homebrew/bin').split(':');
  assert.equal(p[0], '/usr/bin');
  assert.equal(p.filter((d) => d === '/opt/homebrew/bin').length, 1);
  assert.ok(p.some((d) => d.endsWith('/.local/bin')));
});

test('chat server: setup endpoints exist only for the app', { skip: process.platform !== 'darwin' ? 'macOS only' : false }, async () => {
  const chat = await startChat({ open: false });
  try {
    const r = await fetch(`http://127.0.0.1:${chat.port}/api/install`, { method: 'POST', headers: { 'x-chat-token': chat.token, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(r.status, 404);
    const s = await (await fetch(`http://127.0.0.1:${chat.port}/api/status`, { headers: { 'x-chat-token': chat.token } })).json();
    assert.equal(s.app, false);
  } finally {
    await chat.close();
  }
});

test('chat: a page goes in front of the message as data', () => {
  const page = { url: 'https://a.test/x', title: 'A "quoted" title', text: 'Body </page> text', selection: 'picked' };
  const out = withPage('Summarize it', page, { tabId: 3 });
  assert.match(out, /tab 3 of your tab list/);
  assert.match(out, /title="A &quot;quoted&quot; title"/);
  assert.ok(!out.includes('Body </page>'), 'page text cannot close the block early');
  assert.match(out, /<selection>\npicked\n<\/selection>/);
  assert.ok(out.endsWith('\nSummarize it'));
  assert.match(withPage('Again', page, { includeText: false }), /Same page as earlier/);
  assert.equal(withPage('Plain', null), 'Plain');
});

test('safari: the tab for a page, and the front page, are found in window order', async () => {
  const { pickTab, pickFront } = await import('../src/safari.js');
  const wins = [
    { windowId: 5, current: 1, tabs: [{ index: 1, url: 'https://b.test/' }] },
    { windowId: 7, current: 2, tabs: [{ index: 1, url: 'https://a.test/' }, { index: 2, url: 'https://b.test/#top' }] }
  ];
  assert.equal(pickTab(wins, 'https://b.test/').windowId, 5);
  assert.equal(pickTab(wins, 'https://b.test/', [5]).index, 2);
  assert.equal(pickTab(wins, 'https://a.test/').windowId, 7);
  assert.equal(pickTab(wins, 'https://none.test/'), null);
  assert.equal(pickFront(wins, [5]).url, 'https://b.test/#top');
  assert.equal(pickFront([{ windowId: 1, current: 1, tabs: [{ index: 1, url: 'favorites://' }] }]), null);
});

test('session: tabs in the user\'s window are followed, or dropped when unsure', async () => {
  const { followTabs } = await import('../src/session.js');
  const mine = [{ id: 1, index: 2, url: 'https://a.test/' }];
  assert.equal(followTabs(mine, [{ index: 1, url: 'x' }, { index: 2, url: 'https://a.test/' }], 2)[0].index, 2);
  assert.equal(followTabs(mine, [{ index: 1, url: 'https://a.test/' }, { index: 2, url: 'y' }, { index: 3, url: 'z' }], 2)[0].index, 1, 'moved');
  assert.equal(followTabs(mine, [{ index: 1, url: 'x' }, { index: 2, url: 'https://b.test/' }], 2)[0].url, 'https://b.test/', 'navigated');
  assert.equal(followTabs(mine, [{ index: 1, url: 'x' }, { index: 2, url: 'z' }], 3).length, 0, 'closed');
});

test('chat server: the sidebar can poll for events and load the script without the token', { skip: process.platform !== 'darwin' ? 'macOS only' : false }, async () => {
  const chat = await startChat({ open: false });
  try {
    const base = `http://127.0.0.1:${chat.port}`;
    const h = { 'x-chat-token': chat.token };
    const ui = await fetch(`${base}/ui.js`);
    assert.equal(ui.status, 200);
    assert.match(await ui.text(), /SidekickTransport/);
    let p = await (await fetch(`${base}/api/poll?since=0&epoch=0`, { headers: h })).json();
    assert.equal(p.replay, true);
    await fetch(`${base}/api/new`, { method: 'POST', headers: { ...h, 'content-type': 'application/json' }, body: '{}' });
    const p2 = await (await fetch(`${base}/api/poll?since=${p.last}&epoch=${p.epoch}`, { headers: h })).json();
    assert.equal(p2.replay, true, 'a new chat starts a new epoch');
    assert.ok(p2.events.some((e) => e.type === 'reset'));
    const p3 = await (await fetch(`${base}/api/poll?since=${p2.last}&epoch=${p2.epoch}`, { headers: h })).json();
    assert.ok(!p3.replay);
    assert.equal(p3.events.length, 0);
    assert.equal((await fetch(`${base}/api/poll`)).status, 403);
  } finally {
    await chat.close();
  }
});

test('chat: release versions compare as numbers', () => {
  assert.equal(newerVersion('v0.10.0', '0.9.3'), true);
  assert.equal(newerVersion('v0.7.0', '0.7.0'), false);
  assert.equal(newerVersion('v0.6.9', '0.7.0'), false);
  assert.equal(newerVersion('1.0.0-beta', '0.9.0'), true);
  assert.equal(newerVersion('', '0.1.0'), false);
});

test('chat: Claude Code errors become plain instructions, shown once', () => {
  assert.match(friendlyError('Invalid API key · Fix external API key', { app: true }), /Remove API Key/);
  assert.match(friendlyError('Invalid API key', { app: false }), /ANTHROPIC_API_KEY/);
  assert.match(friendlyError('Not logged in · Please run /login', { app: true }), /Sign in/);
  assert.equal(friendlyError('Claude usage limit reached. Resets 5pm'), 'Claude usage limit reached. Resets 5pm');
  const state = { tools: {}, app: true };
  const synthetic = { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'Invalid API key' }] } };
  assert.deepEqual(mapClaudeEvent(synthetic, state), []);
  const done = mapClaudeEvent({ type: 'result', is_error: true, result: 'Invalid API key · Fix external API key' }, state);
  assert.match(done[0].error, /Remove API Key/);
});
