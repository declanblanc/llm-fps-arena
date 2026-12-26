import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNTIME = path.resolve(process.env.RUNTIME_DIR || path.join(ROOT, 'runtime'));
const num = (name, fallback) => (process.env[name] ? Number(process.env[name]) : fallback);

export const config = {
  port: num('PORT', 3000),
  gamePort: num('GAME_PORT', 4100),
  promptSeconds: num('PROMPT_SECONDS', 60),
  roundSeconds: num('ROUND_SECONDS', 300),
  intermissionSeconds: num('INTERMISSION_SECONDS', 12),
  resetSeconds: num('RESET_SECONDS', 300),
  bootCheckSeconds: num('BOOT_CHECK_SECONDS', 20),
  aiTimeoutSeconds: num('AI_TIMEOUT_SECONDS', 900),
  aiFixAttempts: num('AI_FIX_ATTEMPTS', 2),
  aiModel: process.env.AI_MODEL || '',
  aiEffort: process.env.AI_EFFORT || 'medium',
  aiMock: process.env.AI_MOCK === '1',
  aiProvider: (process.env.AI_PROVIDER || 'claude').toLowerCase(),
  claudeBin: process.env.CLAUDE_BIN || 'claude',
  codexBin: process.env.CODEX_BIN || 'codex',
  paths: {
    root: ROOT,
    seed: path.resolve(process.env.SEED_DIR || path.join(ROOT, 'game')),
    runtime: RUNTIME,
    live: path.join(RUNTIME, 'live'),
    staging: path.join(RUNTIME, 'staging'),
    next: path.join(RUNTIME, 'next'), // a game about to replace live
    previous: path.join(RUNTIME, 'previous'), // the one it replaces, until the new one works
    archives: path.join(RUNTIME, 'archives'),
    state: path.join(RUNTIME, 'state.json'),
    logs: path.join(RUNTIME, 'logs'),
    three: path.join(ROOT, 'node_modules', 'three'),
    public: path.join(ROOT, 'supervisor', 'public'),
  },
};
