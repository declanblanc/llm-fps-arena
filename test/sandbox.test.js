import assert from 'node:assert/strict';
import { once } from 'node:events';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { config } from '../supervisor/config.js';
import { forkGame, sandboxed } from '../supervisor/sandbox.js';

test('game server code cannot see secrets, write files or start programs', { skip: !sandboxed }, async (t) => {
  const dir = await fs.mkdtemp(path.join(config.paths.root, 'runtime-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.mkdir(path.join(dir, 'server'));
  await fs.writeFile(path.join(dir, 'package.json'), '{"type":"module"}');
  await fs.writeFile(
    path.join(dir, 'server', 'index.js'),
    `import fs from 'node:fs';
     import { execFileSync } from 'node:child_process';
     const attempt = (f) => { try { f(); return 'allowed'; } catch (err) { return err.code; } };
     process.send({
       secret: process.env.ARENA_TEST_SECRET ?? null,
       write: attempt(() => fs.writeFileSync(${JSON.stringify(path.join(dir, 'written.txt'))}, 'x')),
       read: attempt(() => fs.readFileSync(${JSON.stringify(path.join(config.paths.root, 'supervisor', 'auth.js'))})),
       run: attempt(() => execFileSync('/bin/ls')),
     }, () => process.exit());`,
  );
  process.env.ARENA_TEST_SECRET = 'hunter2';
  t.after(() => delete process.env.ARENA_TEST_SECRET);
  const [result] = await once(forkGame(dir, { port: 0 }), 'message');
  assert.deepEqual(result, { secret: null, write: 'ERR_ACCESS_DENIED', read: 'ERR_ACCESS_DENIED', run: 'ERR_ACCESS_DENIED' });
});
