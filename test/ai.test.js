import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import readline from 'node:readline';
import { describe, test } from 'node:test';
import { config } from '../supervisor/config.js';
import { startArena, until } from './arena.js';

const { root, seed } = config.paths;

describe('AI rounds', { concurrency: true }, () => {
  test('a change that fails the checks is sent back, fixed, and measured', async (t) => {
    const arena = await startArena(t, { AI_MOCK: '', CLAUDE_BIN: path.join(root, 'test', 'fakeClaude.js') });
    const alice = await arena.join('Alice');
    alice.send({ type: 'start' });
    await alice.waitFor('state', (s) => s.phase === 'prompting');
    alice.send({ type: 'submitPrompt', text: 'a fake feature' });
    const log = path.join(arena.runtime, 'logs', 'rounds.jsonl');
    const row = JSON.parse(await until(() => fs.readFile(log, 'utf8').catch(() => null), 'round metrics'));

    assert.equal(row.ok, true, row.error);
    assert.equal(row.sessions, 2);
    assert.equal(row.checkFailures, 1);
    assert.equal(row.turns, 6);
    assert.equal(row.outputTokens, 40);
    assert.deepEqual(row.filesRead, ['shared/constants.js']);
    assert.deepEqual(row.filesEdited, ['shared/constants.js']);
  });

  test('the AI can run the deploy checks on its own edits', async (t) => {
    const runtime = await fs.mkdtemp(path.join(root, 'runtime-test-'));
    t.after(() => fs.rm(runtime, { recursive: true, force: true }));
    await fs.cp(seed, path.join(runtime, 'staging'), { recursive: true });
    await fs.appendFile(path.join(runtime, 'staging', 'client', 'hud.js'), "import { nope } from './net.js';\n");

    const server = spawn(process.execPath, [path.join(root, 'supervisor', 'checksServer.js')], { env: { ...process.env, RUNTIME_DIR: runtime } });
    t.after(() => server.kill());
    const replies = readline.createInterface({ input: server.stdout });
    const call = async (id, method, params) => {
      server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
      return JSON.parse((await once(replies, 'line'))[0]).result;
    };
    const { tools } = await call(1, 'tools/list');
    const { content } = await call(2, 'tools/call', { name: tools[0].name });
    assert.match(content[0].text, /nope/);
  });
});
