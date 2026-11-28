// Turns a snippet into an async function body with REPL semantics: top-level await works and the
// value of the last expression is returned. Candidates are test-compiled here in Node (never run),
// so the page itself never needs eval, which strict Content Security Policies block.
const AsyncFunction = (async () => {}).constructor;

function compiles(body) {
  try {
    new AsyncFunction(body);
    return true;
  } catch {
    return false;
  }
}

const STATEMENT = /^(const|let|var|function|async\s+function|class|if|for|while|do|switch|try|throw|return|break|continue|import|export|debugger)\b/;

export function replBody(code) {
  const c = String(code).replace(/^\s+/, '').replace(/[\s;]+$/, '');
  if (!c) return 'return undefined';
  if (!STATEMENT.test(c) && compiles(`return (\n${c}\n)`)) return `return (\n${c}\n)`;
  let tries = 0;
  for (let pos = c.length - 1; pos >= 0 && tries < 400; pos--) {
    const chr = c[pos];
    if (chr !== ';' && chr !== '\n' && chr !== '}') continue;
    const prefix = c.slice(0, pos + 1);
    const last = c.slice(pos + 1).replace(/^\s+/, '');
    if (!last) continue;
    tries++;
    if (!compiles(prefix)) continue;
    if (STATEMENT.test(last)) {
      if (compiles(`${prefix}\n${last}`)) return `${prefix}\n${last}`;
      continue;
    }
    const body = `${prefix}\nreturn (\n${last}\n)`;
    if (compiles(body)) return body;
  }
  // No expression to return. Compile once more so a real syntax error is reported.
  new AsyncFunction(c);
  return c;
}
