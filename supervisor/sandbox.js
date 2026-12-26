import { fork } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const supports = (flag) => process.allowedNodeEnvironmentFlags.has(flag);
const nodeModules = path.join(config.paths.root, 'node_modules');

export const sandboxed = supports('--permission');

function permissionFlags(dir) {
  if (!sandboxed) return [];
  const flags = ['--permission', `--allow-fs-read=${path.join(dir, '*')}`, `--allow-fs-read=${path.join(nodeModules, '*')}`];
  if (supports('--allow-net')) flags.push('--allow-net');
  return flags;
}

export function forkGame(dir, { port, map = '' }) {
  const cwd = fs.realpathSync(dir);
  return fork(path.join(cwd, 'server', 'index.js'), [], {
    cwd,
    env: { PATH: process.env.PATH, GAME_PORT: String(port), GAME_MAP: map },
    execArgv: permissionFlags(cwd),
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  });
}
