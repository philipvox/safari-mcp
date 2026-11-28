// MCP server over stdio (newline-delimited JSON-RPC 2.0), written by hand to stay dependency-free.
import { createInterface } from 'node:readline';
import { readFileSync } from 'node:fs';
import { Session } from './session.js';
import { TOOLS, INSTRUCTIONS, callTool } from './tools.js';

const VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
export const PKG = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

export function toolList() {
  return TOOLS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema }));
}

// Handles one JSON-RPC message. Returns the response object, or null for notifications.
export async function handle(msg, session) {
  const { id, method, params } = msg || {};
  const isRequest = id !== undefined && id !== null;
  const ok = (result) => (isRequest ? { jsonrpc: '2.0', id, result } : null);
  const err = (code, message) => (isRequest ? { jsonrpc: '2.0', id, error: { code, message } } : null);
  if (typeof method !== 'string') return err(-32600, 'Invalid request');
  switch (method) {
    case 'initialize': {
      const asked = params && params.protocolVersion;
      return ok({
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'safari-mcp', title: 'Safari', version: PKG.version },
        instructions: INSTRUCTIONS
      });
    }
    case 'ping':
      return ok({});
    case 'tools/list':
      return ok({ tools: toolList() });
    case 'tools/call': {
      if (!params || typeof params.name !== 'string') return err(-32602, 'Missing tool name');
      return ok(await callTool(session, params.name, params.arguments || {}));
    }
    case 'resources/list':
      return ok({ resources: [] });
    case 'prompts/list':
      return ok({ prompts: [] });
    default:
      return method.startsWith('notifications/') ? null : err(-32601, `Method not found: ${method}`);
  }
}

// sessionName keeps the window and tab IDs on disk, so several server processes (one per chat
// message, for example) carry on in the same Safari window.
export function serve({ input = process.stdin, output = process.stdout, sessionName = null } = {}) {
  const session = new Session({ name: sessionName });
  const rl = createInterface({ input, crlfDelay: Infinity });
  // Safari can only do one thing at a time, so requests run strictly in order.
  let queue = Promise.resolve();
  const send = (obj) => output.write(JSON.stringify(obj) + '\n');
  rl.on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    queue = queue.then(async () => {
      try {
        const res = await handle(msg, session);
        if (res) send(res);
      } catch (e) {
        if (msg && msg.id !== undefined && msg.id !== null) {
          send({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: String((e && e.message) || e) } });
        }
      }
    });
  });
  const stop = () => queue.finally(() => { session.dispose(); process.exit(0); });
  rl.on('close', stop);
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  return session;
}
