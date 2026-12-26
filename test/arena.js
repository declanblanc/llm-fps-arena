import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

export async function until(check, what, ms = 20000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await sleep(25);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

export async function connect(url) {
  const ws = new WebSocket(url);
  const messages = [];
  ws.on('message', (data) => messages.push(JSON.parse(data)));
  await once(ws, 'open');
  return {
    ws,
    messages,
    send: (msg) => ws.send(JSON.stringify(msg)),
    last: (type) => messages.findLast((m) => m.type === type),
    waitFor: (type, matches = () => true, ms) => until(() => messages.findLast((m) => m.type === type && matches(m)), `"${type}" message`, ms),
  };
}

export async function startArena(t, env = {}) {
  const [port, gamePort] = [await freePort(), await freePort()];
  const runtime = await fs.mkdtemp(path.join(ROOT, 'runtime-test-'));
  const child = spawn(process.execPath, ['supervisor/index.js'], {
    cwd: ROOT,
    env: { ...process.env, AI_MOCK: '1', RUNTIME_DIR: runtime, PORT: String(port), GAME_PORT: String(gamePort), ...env },
  });
  let output = '';
  child.stdout.on('data', (d) => (output += d));
  child.stderr.on('data', (d) => (output += d));
  t.after(async () => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await once(child, 'exit');
    }
    await fs.rm(runtime, { recursive: true, force: true });
  });
  await until(() => {
    if (child.exitCode !== null) throw new Error(`Arena exited:\n${output}`);
    return output.includes('LLM Arena running');
  }, 'the arena to start');

  return {
    port,
    gamePort,
    runtime,
    child,
    output: () => output,
    url: (p) => `http://127.0.0.1:${port}${p}`,
    async join(name, clientId = `secret-${name}`) {
      const client = await connect(`ws://127.0.0.1:${port}/__meta/ws`);
      client.send({ type: 'hello', clientId, name });
      await client.waitFor('state');
      return client;
    },
    async play(name, session) {
      const client = await connect(`ws://127.0.0.1:${port}/ws`);
      client.send({ type: 'hello', name, session });
      client.id = (await client.waitFor('welcome')).id;
      return client;
    },
  };
}
