// `safari-mcp run "<task>"`: hand a task to Claude and let it drive Safari.
// Default: Claude Code in headless mode, which uses your Claude subscription login.
// --api: the Anthropic API directly, which needs an API key and the @anthropic-ai/sdk package.
import { spawn } from 'node:child_process';
import { writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Session } from './session.js';
import { TOOLS, INSTRUCTIONS, callTool } from './tools.js';

const BIN = fileURLToPath(new URL('../bin/safari-mcp.js', import.meta.url));

export function serverCommand() {
  return { command: process.execPath, args: [BIN, 'serve'] };
}

// Subscription path. Claude Code starts this server over MCP and may use only its tools.
export function runWithClaudeCode(task, { model, verbose } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'safari-mcp-run-'));
  const cfg = join(dir, 'mcp.json');
  writeFileSync(cfg, JSON.stringify({ mcpServers: { safari: serverCommand() } }));
  const args = ['-p', task, '--mcp-config', cfg, '--strict-mcp-config', '--allowedTools', 'mcp__safari'];
  if (model) args.push('--model', model);
  if (verbose) args.push('--verbose');
  return new Promise((resolve) => {
    const child = spawn('claude', args, { stdio: ['ignore', 'inherit', 'inherit'] });
    child.on('error', (e) => {
      console.error(
        e.code === 'ENOENT'
          ? 'The `claude` command was not found. Install Claude Code (https://claude.com/claude-code) and sign in, or use --api with an API key.'
          : `Could not start claude: ${e.message}`
      );
      resolve(127);
    });
    child.on('close', (code) => {
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
      resolve(code === null ? 1 : code);
    });
  });
}

function toResultContent(content) {
  return content.map((c) =>
    c.type === 'image'
      ? { type: 'image', source: { type: 'base64', media_type: c.mimeType, data: c.data } }
      : { type: 'text', text: c.text }
  );
}

// One tool-use loop on the Messages API. `client` is injectable so the loop can be tested offline.
export async function agentLoop({ client, session, task, model = 'claude-opus-5-5', maxSteps = 60, log = () => {} }) {
  const tools = TOOLS.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
  const messages = [{ role: 'user', content: task }];
  for (let step = 0; step < maxSteps; step++) {
    const response = await client.beta.messages.create({
      model,
      max_tokens: 16000,
      system: INSTRUCTIONS,
      tools,
      messages,
      cache_control: { type: 'ephemeral' },
      // If a safety classifier declines the request, let the API retry it on a fallback model.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default'
    });
    for (const block of response.content) if (block.type === 'text' && block.text.trim()) log(block.text.trim());
    if (response.stop_reason === 'refusal') return { ok: false, reason: 'The model declined this task.', messages };
    if (response.stop_reason === 'pause_turn') {
      messages.push({ role: 'assistant', content: response.content });
      continue;
    }
    const calls = response.content.filter((b) => b.type === 'tool_use');
    if (!calls.length) {
      const final = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim();
      return { ok: response.stop_reason === 'end_turn', reason: response.stop_reason, text: final, messages };
    }
    if (response.stop_reason === 'max_tokens') return { ok: false, reason: 'A tool call was cut off by the output limit.', messages };
    messages.push({ role: 'assistant', content: response.content });
    const results = [];
    for (const call of calls) {
      log(`> ${call.name} ${JSON.stringify(call.input).slice(0, 160)}`);
      const r = await callTool(session, call.name, call.input);
      results.push({ type: 'tool_result', tool_use_id: call.id, content: toResultContent(r.content), ...(r.isError ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
  }
  return { ok: false, reason: `Stopped after ${maxSteps} steps.`, messages };
}

export async function runWithAPI(task, { model, maxSteps } = {}) {
  let Anthropic;
  try {
    ({ default: Anthropic } = await import('@anthropic-ai/sdk'));
  } catch {
    console.error('API mode needs the Anthropic SDK. Install it next to safari-mcp with: npm install @anthropic-ai/sdk');
    return 1;
  }
  const client = new Anthropic(); // reads ANTHROPIC_API_KEY or ANTHROPIC_AUTH_TOKEN from the environment
  const session = new Session();
  try {
    const out = await agentLoop({ client, session, task, model: model || 'claude-opus-5-5', maxSteps, log: (s) => console.error(s) });
    if (out.text) console.log(out.text);
    if (!out.ok) console.error(`Run ended early: ${out.reason}`);
    return out.ok ? 0 : 1;
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) console.error('The API rejected the credentials. Set ANTHROPIC_API_KEY to a valid key.');
    else if (e instanceof Anthropic.RateLimitError) console.error('Rate limited by the API. Wait a little and run it again.');
    else if (e instanceof Anthropic.APIError) console.error(`API error ${e.status || ''}: ${e.message}`);
    else console.error(String((e && e.stack) || e));
    return 1;
  } finally {
    session.dispose();
  }
}
