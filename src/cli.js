// Command line front end. Every tool is a subcommand; state lives in a named session on disk.
import { writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Session } from './session.js';
import { TOOLS, callTool } from './tools.js';
import { serve, PKG } from './mcp.js';
import { runWithClaudeCode, runWithAPI } from './agent.js';
import { startChat } from './chat.js';
import * as safari from './safari.js';

const BIN = fileURLToPath(new URL('../bin/safari-mcp.js', import.meta.url));
const REPO = 'github:' + String((PKG.repository && PKG.repository.url) || '').replace(/^.*github\.com[/:]/, '').replace(/\.git$/, '');
const norm = (s) => String(s).replace(/[-_]/g, '').toLowerCase();

function help() {
  return `safari-mcp ${PKG.version}: drive Safari from Claude or the command line

Usage
  safari-mcp chat                      Open a chat with Claude in Safari, beside the window it drives
  safari-mcp chat --profile <name>     The same, with its own Claude sign-in
  safari-mcp serve                     Start the MCP server on stdio (what Claude Code runs)
  safari-mcp install [--scope user]    Register the server with Claude Code
  safari-mcp doctor                    Check Safari settings and macOS permissions
  safari-mcp run "<task>" [--api]      Give Claude a task. Uses your Claude Code login;
                                       --api uses ANTHROPIC_API_KEY instead
  safari-mcp tools [name]              List the tools, or show one tool's parameters
  safari-mcp <tool> [--param value]    Call one tool, e.g.
                                         safari-mcp navigate --url example.com
                                         safari-mcp find --tabId 1 --query "search box"
                                         safari-mcp computer --tabId 1 --action left_click --ref ref_4
                                         safari-mcp computer --tabId 1 --action screenshot --out shot.jpg
  safari-mcp close                     Close this session's Safari window

Options for tool calls
  --session <name>   Keep tabs in a separate named session (default: "default")
  --json '<object>'  Pass the tool input as JSON instead of flags
  --out <file>       Write the returned image to this file
  --raw              Print the raw MCP result as JSON

Environment
  SAFARI_MCP_ALLOWED_DOMAINS  Comma-separated sites the tools may touch (default: any)
  SAFARI_MCP_BLOCKED_DOMAINS  Comma-separated sites the tools must not touch
  SAFARI_MCP_UPLOAD_DIRS      Extra folders file_upload may read, colon-separated
  SAFARI_MCP_OUTPUT_DIR       Where screenshots and GIFs are saved (default: ~/Downloads)
  SAFARI_MCP_DIALOGS=accept   Answer confirm() with OK instead of Cancel
  SAFARI_MCP_FOREGROUND=auto  Allow bringing Safari forward briefly for screenshots
  SAFARI_MCP_WINDOW_SIZE      Size of the session window (default: 1280x900)
  SAFARI_MCP_ALLOW_FILE_URLS=1  Allow navigating to file: URLs`;
}

function coerce(value, schema, key) {
  const types = [].concat((schema && schema.type) || 'string');
  if (value === true && !types.includes('boolean')) throw new Error(`--${key} needs a value.`);
  if (types.includes('boolean') && (value === true || /^(true|false)$/i.test(value)) && !(types.includes('string') && value !== true && !/^(true|false)$/i.test(value))) {
    return value === true || /^true$/i.test(value);
  }
  if ((types.includes('number') || types.includes('integer')) && value !== '' && isFinite(Number(value))) return Number(value);
  if (types.includes('array') || types.includes('object')) {
    const s = String(value).trim();
    if (s.startsWith('[') || s.startsWith('{')) return JSON.parse(s);
    if (types.includes('array')) {
      const items = s.split(',').map((x) => x.trim());
      return schema.items && schema.items.type === 'number' ? items.map(Number) : items;
    }
  }
  return value === true ? 'true' : String(value);
}

// Parses flags into { input, opts } using the tool's schema to pick types.
export function parseArgs(argv, tool) {
  const props = (tool && tool.inputSchema.properties) || {};
  const names = Object.keys(props);
  const input = {};
  const opts = { session: 'default' };
  const GLOBAL = { session: 'value', json: 'value', out: 'value', raw: 'flag' };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (!arg.startsWith('--')) throw new Error(`Unexpected argument "${arg}". Parameters are passed as --name value.`);
    let key = arg.slice(2), value;
    const eq = key.indexOf('=');
    if (eq >= 0) { value = key.slice(eq + 1); key = key.slice(0, eq); }
    const prop = names.find((n) => norm(n) === norm(key));
    const global = !prop && GLOBAL[key];
    if (!prop && !global) {
      if (key.startsWith('no-') && names.find((n) => norm(n) === norm(key.slice(3)))) {
        input[names.find((n) => norm(n) === norm(key.slice(3)))] = false;
        continue;
      }
      throw new Error(`Unknown option --${key}${tool ? ` for ${tool.name}. Its parameters: ${names.join(', ') || '(none)'}` : ''}.`);
    }
    if (value === undefined) {
      const next = argv[i + 1];
      const wantsValue = global ? global === 'value' : !([].concat(props[prop].type).length === 1 && props[prop].type === 'boolean');
      if (wantsValue && next !== undefined && (!next.startsWith('--') || /^--?\d/.test(next))) { value = next; i++; }
      else value = true;
    }
    if (global) {
      if (global === 'value' && value === true) throw new Error(`--${key} needs a value.`);
      opts[key] = value;
    } else input[prop] = coerce(value, props[prop], key);
  }
  if (opts.json) Object.assign(input, JSON.parse(opts.json));
  return { input, opts };
}

function describeTool(t) {
  const req = new Set(t.inputSchema.required || []);
  const lines = Object.entries(t.inputSchema.properties || {}).map(([k, v]) => {
    const type = [].concat(v.type || 'any').join('|') + (v.enum ? ` (${v.enum.join(', ')})` : '');
    return `  --${k}${req.has(k) ? ' (required)' : ''}  ${type}${v.description ? '\n      ' + v.description : ''}`;
  });
  return `${t.name}\n${t.description}\n\n${lines.join('\n') || '  (no parameters)'}`;
}

async function doctor() {
  let failed = 0;
  const line = (ok, what, fix) => {
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`);
    if (!ok) { failed++; if (fix) console.log(`      ${fix}`); }
  };
  line(process.platform === 'darwin', `macOS (${process.platform})`, 'safari-mcp only works on macOS.');
  line(Number(process.versions.node.split('.')[0]) >= 18, `Node ${process.versions.node}`, 'Node 18 or newer is required.');
  if (process.platform !== 'darwin') return 1;
  let version = '';
  try { version = await safari.safariVersion(); } catch (e) { line(false, 'Talk to Safari', e.message); return 1; }
  line(true, `Talk to Safari ${version}`);
  const s = new Session({ name: 'doctor' });
  try {
    await s.ensureGroup(true);
    const tabId = s.state.tabs[0].id;
    try {
      const r = await s.page(tabId, 'function(){return 1+1}');
      line(r === 2, 'Run JavaScript in a page');
    } catch (e) { line(false, 'Run JavaScript in a page', e.message); }
    try {
      const cap = await s.capture(tabId);
      line(cap.raw.width > 0, `Capture the window (${cap.info.w}x${cap.info.h} viewport)`);
      if (cap.stale) {
        console.log('note  Other windows cover the Safari window completely right now, so Safari is not painting it and');
        console.log('      screenshots would be blank. Leave any part of it visible, or set SAFARI_MCP_FOREGROUND=auto.');
      }
    } catch (e) { line(false, 'Capture the window (needed for screenshots only)', e.message); }
    try { await s.closeTab(tabId); } catch {}
  } catch (e) {
    line(false, 'Open a Safari window', e.message);
  }
  const claude = spawnSync('claude', ['--version'], { encoding: 'utf8' });
  if (claude.status === 0) console.log(`ok    Claude Code ${claude.stdout.trim()}`);
  else console.log('note  Claude Code was not found on PATH. It is only needed for `install` and `run`.');
  console.log(failed ? `\n${failed} check(s) failed.` : '\nEverything works.');
  return failed ? 1 : 0;
}

function install(argv) {
  let scope = 'user';
  const i = argv.indexOf('--scope');
  if (i >= 0 && argv[i + 1]) scope = argv[i + 1];
  // Run from npx's cache? Then register the npx form, which survives cache cleanups.
  const viaNpx = /[\\/]_npx[\\/]/.test(BIN) && REPO !== 'github:';
  const cmd = viaNpx ? ['npx', '-y', REPO, 'serve'] : [process.execPath, BIN, 'serve'];
  const args = ['mcp', 'add', '--scope', scope, 'safari', '--', ...cmd];
  console.log(`claude ${args.join(' ')}`);
  const r = spawnSync('claude', args, { stdio: 'inherit' });
  if (r.error) {
    console.error('The `claude` command was not found. Install Claude Code first, or add this to your MCP client by hand:');
    console.error(JSON.stringify({ mcpServers: { safari: { command: cmd[0], args: cmd.slice(1) } } }, null, 2));
    return 1;
  }
  if (r.status === 0) console.log('Done. Start a new Claude Code session and ask it to use Safari. Run `safari-mcp doctor` if anything fails.');
  return r.status || 0;
}

export async function main(argv) {
  const [cmd, ...rest] = argv;
  if (process.platform !== 'darwin' && !['help', '--help', '-h', 'tools', 'version', '--version', '-v'].includes(cmd || 'help')) {
    console.error('safari-mcp only works on macOS, because it drives Safari through AppleScript.');
    return 1;
  }
  if (!cmd) {
    if (!process.stdin.isTTY) { serve(); return null; }
    console.log(help());
    return 0;
  }
  if (cmd === 'help' || cmd === '--help' || cmd === '-h') { console.log(help()); return 0; }
  if (cmd === 'version' || cmd === '--version' || cmd === '-v') { console.log(PKG.version); return 0; }
  if (cmd === 'serve' || cmd === 'mcp') {
    const i = rest.indexOf('--session');
    serve({ sessionName: i >= 0 ? rest[i + 1] : null });
    return null;
  }
  if (cmd === 'chat') {
    const flag = (name) => { const i = rest.indexOf(name); return i >= 0 ? rest[i + 1] : undefined; };
    const chat = await startChat({ port: Number(flag('--port')) || 0, open: !rest.includes('--no-open'), model: flag('--model'), profile: flag('--profile') || undefined, app: rest.includes('--app') });
    // A host app closes our stdin when it quits, so this process never outlives it.
    if (rest.includes('--app')) { process.stdin.resume(); process.stdin.on('end', () => chat.close().then(() => process.exit(0))); }
    console.log(`Chat is running at ${chat.url}`);
    console.log(rest.includes('--no-open') ? 'Open that address in Safari.' : 'It opened in a Safari window. Leave this command running; press Ctrl-C to quit.');
    const quit = () => chat.close().then(() => process.exit(0));
    process.on('SIGINT', quit);
    process.on('SIGTERM', quit);
    return null;
  }
  if (cmd === 'doctor') return doctor();
  if (cmd === 'install') return install(rest);
  if (cmd === 'tools') {
    if (rest[0]) {
      const t = TOOLS.find((x) => x.name === rest[0]);
      if (!t) { console.error(`Unknown tool "${rest[0]}".`); return 1; }
      console.log(describeTool(t));
    } else console.log(TOOLS.map((t) => `${t.name.padEnd(24)} ${t.description.split('. ')[0]}.`).join('\n'));
    return 0;
  }
  if (cmd === 'run') {
    const flags = { api: false, verbose: false };
    const words = [];
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--api') flags.api = true;
      else if (rest[i] === '--verbose') flags.verbose = true;
      else if (rest[i] === '--model') flags.model = rest[++i];
      else if (rest[i] === '--max-steps') flags.maxSteps = Number(rest[++i]);
      else words.push(rest[i]);
    }
    const task = words.join(' ').trim();
    if (!task) { console.error('Give the task in quotes: safari-mcp run "find the cheapest flight to Lisbon on Friday"'); return 1; }
    return flags.api ? runWithAPI(task, flags) : runWithClaudeCode(task, flags);
  }
  if (cmd === 'close') {
    const { opts } = parseArgs(rest, null);
    const s = new Session({ name: opts.session });
    await s.sync();
    if (!s.state.windowId) { console.log('No window is open for this session.'); return 0; }
    for (const t of [...s.state.tabs].reverse()) { try { await s.closeTab(t.id); } catch {} }
    s.reset();
    console.log('Closed.');
    return 0;
  }
  const tool = TOOLS.find((t) => t.name === cmd || norm(t.name) === norm(cmd));
  if (!tool) {
    console.error(`Unknown command "${cmd}". Run \`safari-mcp help\` or \`safari-mcp tools\`.`);
    return 1;
  }
  let parsed;
  try { parsed = parseArgs(rest, tool); } catch (e) { console.error(e.message); return 1; }
  const session = new Session({ name: parsed.opts.session });
  const result = await callTool(session, tool.name, parsed.input);
  if (parsed.opts.raw) {
    console.log(JSON.stringify(result, null, 2));
    return result.isError ? 1 : 0;
  }
  let n = 0;
  for (const c of result.content) {
    if (c.type === 'text') (result.isError ? console.error : console.log)(c.text);
    else if (c.type === 'image') {
      const ext = c.mimeType === 'image/png' ? 'png' : 'jpg';
      const file = parsed.opts.out && n === 0 ? parsed.opts.out : join(session.dir, `cli-image-${Date.now()}-${n}.${ext}`);
      writeFileSync(file, Buffer.from(c.data, 'base64'));
      console.log(`[image saved to ${file}]`);
      n++;
    }
  }
  return result.isError ? 1 : 0;
}
