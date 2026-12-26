// Git-backed runtime copies of the game (live + staging), promote and rollback.

import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { config } from './config.js';

const exec = promisify(execFile);
const { live, staging, seed, runtime } = config.paths;

export async function git(cwd, ...args) {
  const { stdout } = await exec('git', ['-c', 'user.name=Arena AI', '-c', 'user.email=arena-ai@localhost', ...args], {
    cwd,
    maxBuffer: 10 * 1024 * 1024,
  });
  return stdout.trim();
}

async function exists(p) {
  return fs.access(p).then(() => true, () => false);
}

// Makes `dir` a new game from the seed in game/. Returns which version of the seed that was, null if it isn't in git.
export async function seedGame(dir) {
  await fs.rm(dir, { recursive: true, force: true });
  await fs.cp(seed, dir, { recursive: true });
  await git(dir, 'init', '-q', '-b', 'main');
  await git(dir, 'add', '-A');
  await git(dir, 'commit', '-q', '-m', 'Seed game');
  try {
    const commit = await git(seed, 'rev-parse', 'HEAD');
    const changes = await git(seed, '--no-optional-locks', 'status', '--porcelain', '--', '.');
    return { commit, uncommittedChanges: !!changes };
  } catch {
    return null;
  }
}

// Makes the live game if there isn't one yet.
export async function ensureLive() {
  await fs.mkdir(runtime, { recursive: true });
  await fs.mkdir(config.paths.logs, { recursive: true });
  if (await exists(path.join(live, '.git'))) return { created: false };
  return { created: true, seed: await seedGame(live) };
}

export async function liveHead() {
  return git(live, 'rev-parse', 'HEAD');
}

export async function prepareStaging() {
  await fs.rm(staging, { recursive: true, force: true });
  await git(runtime, 'clone', '-q', live, staging);
  return git(staging, 'rev-parse', 'HEAD');
}

export async function commitStaging(message) {
  await git(staging, 'add', '-A');
  const status = await git(staging, 'status', '--porcelain');
  if (!status) return { changed: false };
  await git(staging, 'commit', '-q', '-m', message.slice(0, 500));
  const sha = await git(staging, 'rev-parse', 'HEAD');
  const stat = await git(staging, 'diff', '--shortstat', 'HEAD~1', 'HEAD');
  const files = (await git(staging, 'diff', '--name-only', 'HEAD~1', 'HEAD')).split('\n').filter(Boolean);
  return { changed: true, sha, stat, files };
}

// Applies the staging commit on top of live. Returns the live sha from before the deploy.
export async function promote() {
  const before = await liveHead();
  await git(live, 'fetch', '-q', staging, 'HEAD');
  const base = await git(live, 'rev-parse', 'FETCH_HEAD~1');
  if (base === before) {
    await git(live, 'merge', '-q', '--ff-only', 'FETCH_HEAD');
  } else {
    try {
      await git(live, 'cherry-pick', 'FETCH_HEAD');
    } catch (err) {
      await git(live, 'cherry-pick', '--abort').catch(() => {});
      throw new Error(`Could not apply change on top of live code: ${err.message}`);
    }
  }
  return before;
}

export async function rollbackTo(sha) {
  await git(live, 'reset', '-q', '--hard', sha);
}

// True if `sha` is still part of live history (i.e. it hasn't been rolled back or reverted already).
export async function liveHas(sha) {
  if (!sha) return false;
  return git(live, 'merge-base', '--is-ancestor', sha, 'HEAD').then(() => true, () => false);
}

// Undoes one shipped commit with a revert commit on top of live, keeping everything built after it.
// Returns the live sha from before the revert, so the caller can undo it if the result doesn't work.
export async function revertCommit(sha, message) {
  const before = await liveHead();
  try {
    await git(live, 'revert', '--no-edit', sha);
  } catch (err) {
    await git(live, 'revert', '--abort').catch(() => {});
    await git(live, 'reset', '-q', '--hard', before);
    const conflict = /conflict/i.test(err.stdout || err.stderr || err.message);
    throw new Error(conflict ? 'later features are built on top of it' : `git revert failed: ${(err.stderr || err.message).trim().slice(0, 300)}`);
  }
  return before;
}
