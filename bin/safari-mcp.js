#!/usr/bin/env node
import { main } from '../src/cli.js';

main(process.argv.slice(2)).then(
  (code) => {
    // null means a server is running and owns the process lifetime.
    if (code !== null && code !== undefined) process.exit(code);
  },
  (err) => {
    console.error((err && err.stack) || String(err));
    process.exit(1);
  }
);
