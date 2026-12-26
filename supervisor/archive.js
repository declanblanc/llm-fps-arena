// Whole-game archives in runtime/archives/<date>-round-<n>/: the code with its git history (live/), state.json, logs/,
// and meta.json saying what it is. Resetting and restoring always archive the current game first.

import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from './config.js';
import { git } from './deploy.js';

const { live, staging, next, previous, state: stateFile, logs, archives } = config.paths;
const copy = (from, to) => fs.cp(from, to, { recursive: true, preserveTimestamps: true });
const remove = (p) => fs.rm(p, { recursive: true, force: true });
const exists = (p) => fs.access(p).then(() => true, () => false);

// The logs that belong to a game, as opposed to the supervisor's and the tunnel's own.
async function gameLogs(dir) {
  const names = await fs.readdir(dir).catch(() => []);
  return names.filter((f) => f === 'game.log' || f === 'game.old.log' || f === 'rounds.jsonl' || /^round-\d+-ai\.log$/.test(f));
}

export async function clearGameLogs() {
  for (const f of await gameLogs(logs)) await fs.rm(path.join(logs, f), { force: true });
}

// Copies the current game into a new archive and returns its name. The archive gets its final name only once it's
// complete, so a crash halfway never leaves something that looks like a usable backup.
export async function archiveGame(state) {
  const now = new Date();
  const day = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((n) => String(n).padStart(2, '0')).join('-');
  const base = `${day}-round-${state.round || 0}`;
  let name = base;
  for (let i = 2; await exists(path.join(archives, name)); i++) name = `${base}-${i}`;

  const tmp = path.join(archives, `.incomplete-${name}`);
  await remove(tmp);
  await fs.mkdir(path.join(tmp, 'logs'), { recursive: true });
  try {
    await copy(live, path.join(tmp, 'live'));
    await fs.writeFile(path.join(tmp, 'state.json'), JSON.stringify(state, null, 2));
    for (const f of await gameLogs(logs)) await copy(path.join(logs, f), path.join(tmp, 'logs', f));
    const meta = {
      archivedAt: now.toISOString(),
      round: state.round || 0,
      features: (state.changelog || []).filter((c) => c.ok && !c.reverted && !c.rolledBack).length,
      head: await git(live, 'rev-parse', 'HEAD'),
      seed: state.seed ?? null, // the version of game/ it started from; null if it's older than this record
    };
    await fs.writeFile(path.join(tmp, 'meta.json'), JSON.stringify(meta, null, 2));
    await fs.rename(tmp, path.join(archives, name));
  } catch (err) {
    await remove(tmp).catch(() => {});
    throw err;
  }
  return name;
}

export const deleteArchive = (name) => remove(path.join(archives, name));

export async function listArchives() {
  const names = (await fs.readdir(archives).catch(() => [])).filter((n) => !n.startsWith('.'));
  const list = await Promise.all(
    names.map(async (name) => {
      const meta = await fs.readFile(path.join(archives, name, 'meta.json'), 'utf8').then(JSON.parse).catch(() => null);
      return meta && { name, ...meta };
    }),
  );
  return list.filter(Boolean).sort((a, b) => a.archivedAt.localeCompare(b.archivedAt));
}

// Puts runtime/next in place as the live game. The old one stays in runtime/previous until dropPrevious().
export async function swapIn() {
  await remove(previous);
  await fs.rename(live, previous);
  try {
    await fs.rename(next, live);
  } catch (err) {
    await fs.rename(previous, live);
    throw err;
  }
}

export async function swapBack() {
  await remove(live);
  await fs.rename(previous, live);
}

export const dropPrevious = () => remove(previous);

// ---------- while the arena is stopped (npm run reset / restore) ----------

// Archives the current game, if there is one, and returns the archive's name.
export async function archiveStopped() {
  if (!(await exists(path.join(live, '.git')))) return null;
  // An unreadable state file is an error on purpose: better to stop than to archive a game without its data.
  const state = (await exists(stateFile)) ? JSON.parse(await fs.readFile(stateFile, 'utf8')) : {};
  return archiveGame(state);
}

export async function clearGame() {
  for (const p of [live, staging, next, previous, stateFile]) await remove(p);
  await clearGameLogs();
}

// Makes an archived game the live one. The archive itself is kept. Returns the name the replaced game was archived under.
export async function restoreArchive(name) {
  const from = path.join(archives, name);
  await remove(next);
  await copy(path.join(from, 'live'), next);
  await git(next, 'rev-parse', 'HEAD'); // is it readable, before anything is replaced?
  const replaced = await archiveStopped();
  if (replaced) await swapIn();
  else {
    await remove(live);
    await fs.rename(next, live);
  }
  await copy(path.join(from, 'state.json'), stateFile);
  await clearGameLogs();
  await fs.mkdir(logs, { recursive: true });
  for (const f of await gameLogs(path.join(from, 'logs'))) await copy(path.join(from, 'logs', f), path.join(logs, f));
  await remove(staging);
  await dropPrevious();
  return replaced;
}
