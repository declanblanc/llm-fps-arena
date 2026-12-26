// Shared plumbing for the agent CLIs: spawn, feed the prompt on stdin, hand every JSON line on stdout to
// `onMessage`. Resolves with the exit code and the tail of stderr once the process closes; rejects only if the
// binary couldn't be started. Aborting `signal` kills the process and still resolves on close.

import { spawn } from 'node:child_process';

const KILL_AFTER_MS = 5000;

export function runJsonl({ bin, args, cwd, stdin, signal, onMessage }) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'], signal });
    let killTimer = null;
    const onAbort = () => {
      killTimer = setTimeout(() => child.kill('SIGKILL'), KILL_AFTER_MS);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdin.on('error', () => {}); // EPIPE if the CLI dies before reading the prompt
    child.stdin.end(stdin);

    let buf = '';
    let stderr = '';
    let failed = false;

    child.stdout.on('data', (chunk) => {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try {
          msg = JSON.parse(line);
        } catch {
          continue;
        }
        onMessage(msg);
      }
    });
    child.stderr.on('data', (d) => {
      stderr = (stderr + d).slice(-4000);
    });
    child.on('error', (err) => {
      if (err.name === 'AbortError') return; // cancelled by us; 'close' follows
      failed = true;
      reject(new Error(`Could not start "${bin}": ${err.message}`));
    });
    child.on('close', (code) => {
      clearTimeout(killTimer);
      signal?.removeEventListener('abort', onAbort);
      if (!failed) resolve({ code, stderr: stderr.trim() });
    });
  });
}
