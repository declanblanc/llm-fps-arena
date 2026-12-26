// The agent CLI that implements feature requests. Every provider has the same shape:
//   name, label, guideFile (the file it reads on its own: CLAUDE.md / AGENTS.md), rules (sandbox sentence for the
//   system prompt), optional prepare(cwd), and run({system, prompt, cwd, resumeId, signal, onEvent}) -> {sessionId, result}.
// Optional usage() -> [{label, percent, resetsAt}] | null reports the account's plan limits for the usage bar.
// onEvent gets {kind: 'tool'|'think'|'status', text, file?} entries for the in-game ticker.

import { claude } from './claude.js';
import { codex } from './codex.js';

const providers = { claude, codex };

export function getProvider(name) {
  const provider = providers[name];
  if (!provider) throw new Error(`Unknown AI_PROVIDER "${name}" (expected one of: ${Object.keys(providers).join(', ')})`);
  return provider;
}
