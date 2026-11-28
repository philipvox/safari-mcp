// Thin wrapper around osascript. Every Safari interaction goes through here.
import { execFile } from 'node:child_process';
import { writeFileSync, unlinkSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export class SafariError extends Error {
  constructor(message, code) {
    super(message);
    this.name = 'SafariError';
    this.code = code;
  }
}

const SETUP_JS =
  'Safari is blocking scripted JavaScript. Turn it on once: Safari > Settings > Advanced > ' +
  'tick "Show features for web developers", then Settings > Developer > tick ' +
  '"Allow JavaScript from Apple Events". Then try again.';
const SETUP_AUTOMATION =
  'macOS has not allowed this program to control Safari. Open System Settings > Privacy & Security > ' +
  'Automation, find the app that runs this command (Terminal, iTerm, Claude, your editor) and switch on ' +
  'Safari. Then try again.';

export function explain(stderr) {
  const s = String(stderr || '');
  if (/Allow JavaScript from Apple Events/i.test(s)) return new SafariError(SETUP_JS, 'JS_DISABLED');
  if (/-1743|Not authori[sz]ed to send Apple events/i.test(s)) return new SafariError(SETUP_AUTOMATION, 'NOT_AUTHORIZED');
  if (/-1712|timed out/i.test(s)) {
    return new SafariError(
      'Safari did not answer in time. A page dialog (alert, confirm, print, or a "leave page?" prompt) may be open in the Safari window; dismiss it and retry.',
      'TIMEOUT'
    );
  }
  if (/-1728|-1719|Can.t get (tab|window)|Invalid index/i.test(s)) return new SafariError('That tab or window no longer exists.', 'GONE');
  if (/-600|isn.t running/i.test(s)) return new SafariError('Safari is not running.', 'NOT_RUNNING');
  const m = s.match(/execution error: (.*?)(?: \((-?\d+)\))?\s*$/s);
  return new SafariError(m ? m[1].trim() : s.trim() || 'osascript failed', 'OSA');
}

export function osa(script, args = [], { timeout = 90000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(
      '/usr/bin/osascript',
      ['-e', script, ...args.map(String)],
      { timeout, maxBuffer: 256 * 1024 * 1024, encoding: 'utf8' },
      (err, stdout, stderr) => {
        if (err) {
          if (err.killed) return reject(explain('timed out'));
          return reject(explain(stderr || err.message));
        }
        resolve(stdout.endsWith('\n') ? stdout.slice(0, -1) : stdout);
      }
    );
  });
}

export function run(cmd, args, { timeout = 60000, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = execFile(cmd, args, { timeout, maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        err.stderr = String(stderr || '');
        return reject(err);
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

let scratch;
export function scratchDir() {
  if (!scratch) scratch = mkdtempSync(join(tmpdir(), 'safari-mcp-'));
  return scratch;
}

// Large scripts (file uploads) exceed the argv limit, so they travel by temp file.
const ARG_LIMIT = 120000;
let seq = 0;
export function withSource(src, fn) {
  if (Buffer.byteLength(src) < ARG_LIMIT) return fn('arg', src);
  const p = join(scratchDir(), `js-${process.pid}-${++seq}.js`);
  writeFileSync(p, src, 'utf8');
  return Promise.resolve(fn('file', p)).finally(() => {
    try { unlinkSync(p); } catch {}
  });
}
