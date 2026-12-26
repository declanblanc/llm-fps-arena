import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, test } from 'node:test';
import { validate } from '../supervisor/deploy.js';
import { config } from '../supervisor/config.js';

async function gameWith(t, file, edit) {
  const dir = await fs.mkdtemp(path.join(config.paths.root, 'runtime-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  await fs.cp(config.paths.seed, dir, { recursive: true });
  if (file) {
    const full = path.join(dir, file);
    const source = await fs.readFile(full, 'utf8');
    const edited = edit(source);
    assert.notEqual(edited, source);
    await fs.writeFile(full, edited);
  }
  return dir;
}

describe('deploy checks', { concurrency: true }, () => {
  test('the seed game passes the deploy checks', async (t) => {
    assert.deepEqual(await validate(await gameWith(t)), { ok: true, errors: [] });
  });

  test('a server error that only happens on a kill fails the deploy checks', async (t) => {
    const dir = await gameWith(t, 'server/game.js', (s) => s.replace(/  kill\(victim.*\{\n/, '$&    missingFunction();\n'));
    const { ok, errors } = await validate(dir);
    assert.equal(ok, false);
    assert.match(errors.join('\n'), /missingFunction/);
  });
});
