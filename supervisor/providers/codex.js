// OpenAI Codex CLI as the AI developer: `codex exec --json` in the workspace-write sandbox.
//
// UNTESTED. This was written against the documented `codex exec` interface without a Codex install to run it
// on. Flag names, the JSONL event shapes and `codex exec resume` are the parts most likely to need adjusting.
//
// Codex differs from Claude Code in one important way: it has no Read/Edit tools, it works entirely through shell
// commands and patches. The shell can't be turned off, so containment is the OS sandbox (Landlock/seccomp on
// Linux, Seatbelt on macOS): writes are confined to the working directory and the network is off.

import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { config } from '../config.js';
import { runJsonl } from './cli.js';

// Codex runs commands as `bash -lc "<cmd>"`; strip that and summarize the command for the ticker.
export function describeCommand(command) {
  let cmd = String(command || '').trim();
  cmd = cmd.replace(/^(?:\/bin\/|\/usr\/bin\/)?(?:ba|z)?sh\s+-l?c\s+/, '');
  cmd = cmd.replace(/^(['"])([\s\S]*)\1$/, '$2').trim();
  const words = cmd.split(/\s+/).filter(Boolean);
  const first = words[0] || '';
  const operands = words.slice(1).filter((w) => !w.startsWith('-'));
  const clip = (s, n = 80) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  switch (first) {
    case 'cat':
    case 'head':
    case 'tail':
    case 'less':
    case 'more':
    case 'nl':
    case 'sed':
    case 'awk':
      return operands.length ? `Reading ${clip(operands[operands.length - 1], 60)}` : `Running: ${clip(cmd)}`;
    case 'grep':
    case 'rg':
    case 'ag':
      return `Searching for ${operands[0] ? clip(operands[0], 60) : 'text'}`;
    case 'ls':
    case 'find':
    case 'fd':
    case 'tree':
      return 'Looking for files';
    case 'wc':
      return 'Sizing up the code';
    case 'git':
      return `Running git ${words[1] ?? ''}`.trim();
    case 'apply_patch':
      return 'Applying a patch';
    case 'node':
      return `Running node ${clip(operands.join(' '), 50)}`.trim();
    default:
      return `Running: ${clip(cmd)}`;
  }
}

export const codex = {
  name: 'codex',
  label: 'Codex',
  guideFile: 'AGENTS.md',
  rules:
    'Only change files inside the current directory. Your shell is sandboxed to it with no network access: do not try to ' +
    'install packages, reach the web, or touch files elsewhere.',

  // Codex reads AGENTS.md the way Claude Code reads CLAUDE.md. Staging is a fresh clone every round, so give it a copy
  // (not committed: it goes in .git/info/exclude) and keep game/CLAUDE.md the single source of truth.
  async prepare(cwd) {
    const agents = path.join(cwd, 'AGENTS.md');
    const exists = await fs.access(agents).then(() => true, () => false);
    if (!exists) {
      await fs.copyFile(path.join(cwd, 'CLAUDE.md'), agents);
      await fs.appendFile(path.join(cwd, '.git', 'info', 'exclude'), '\nAGENTS.md\n').catch(() => {});
    }
  },

  // Resolves {sessionId, result, metrics}. Codex has no system-prompt flag, so `system` is prepended to the first turn's prompt
  // (a resumed thread already has it). Throws with code 'RESUME_FAILED' when a resume produced nothing at all, so the
  // caller can fall back to a fresh session.
  async run({ system, prompt, cwd, resumeId, signal, onEvent }) {
    // The final message is also written to a file, as a backstop in case the agent_message event isn't where the
    // text ends up in this Codex version.
    const lastFile = path.join(os.tmpdir(), `arena-codex-${process.pid}-${Date.now()}.txt`);
    const args = [
      'exec',
      '--json',
      '--sandbox', 'workspace-write',
      '--skip-git-repo-check',
      '--output-last-message', lastFile,
      '-c', 'sandbox_workspace_write.network_access=false',
    ];
    if (config.aiModel) args.push('--model', config.aiModel);
    // `-` reads the prompt from stdin (player prompts can start with a dash, and can be long).
    if (resumeId) args.push('resume', resumeId, '-');
    else args.push('-');

    let sessionId = resumeId;
    let lastMessage = null;
    let result = null;
    let metrics = {};
    let isError = false;
    const seen = new Set();

    const logItem = (item) => {
      if (!item || seen.has(item.id)) return;
      if (item.id) seen.add(item.id);
      switch (item.type) {
        case 'command_execution':
          onEvent({ kind: 'tool', text: describeCommand(item.command) });
          break;
        case 'file_change':
          for (const c of item.changes ?? []) {
            const file = c.path ? path.relative(cwd, c.path) || c.path : '';
            const verb = c.kind === 'add' ? 'Writing' : c.kind === 'delete' ? 'Deleting' : 'Editing';
            onEvent({ kind: 'tool', text: `${verb} ${file}`, file: c.kind === 'delete' ? undefined : file });
          }
          break;
        case 'reasoning':
          if (item.text?.trim()) onEvent({ kind: 'think', text: item.text });
          break;
        case 'agent_message':
          if (item.text?.trim()) {
            lastMessage = item.text;
            onEvent({ kind: 'think', text: item.text });
          }
          break;
        default:
          break;
      }
    };

    let exit;
    try {
      exit = await runJsonl({
        bin: config.codexBin,
        args,
        cwd,
        stdin: resumeId ? prompt : `${system}\n\n${prompt}`,
        signal,
        onMessage: (msg) => {
          if (msg.type === 'thread.started' && msg.thread_id) sessionId = msg.thread_id;
          else if (msg.type === 'item.started' || msg.type === 'item.completed') logItem(msg.item);
          else if (msg.type === 'turn.completed') {
            result = lastMessage ?? '';
            const u = msg.usage;
            if (u) {
              metrics = { turns: 1, inputTokens: u.input_tokens, cacheReadTokens: u.cached_input_tokens, outputTokens: u.output_tokens };
              const tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0);
              onEvent({ kind: 'status', text: `Codex turn finished (${tokens.toLocaleString()} tokens)` });
            }
          } else if (msg.type === 'turn.failed') {
            isError = true;
            result = msg.error?.message ?? 'turn failed';
          } else if (msg.type === 'error') {
            isError = true;
            result = msg.message ?? 'unknown error';
          }
        },
      });
      if (!isError) {
        const fromFile = await fs.readFile(lastFile, 'utf8').catch(() => '');
        if (fromFile.trim() && (!result || !result.trim())) result = fromFile;
      }
    } finally {
      await fs.rm(lastFile, { force: true }).catch(() => {});
    }

    if (result === null || (!isError && !String(result).trim())) {
      const err = new Error(`Codex exited (code ${exit.code}) without a result. ${exit.stderr.slice(-800)}`);
      if (resumeId) err.code = 'RESUME_FAILED';
      throw err;
    }
    if (isError) throw new Error(`Codex reported an error: ${String(result).slice(0, 800)}`);
    return { sessionId, result, metrics };
  },
};
