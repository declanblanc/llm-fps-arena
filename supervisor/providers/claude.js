// Claude Code as the AI developer: `claude -p` in acceptEdits mode with nothing but file tools and the deploy checks,
// so the only thing it can do is read and edit files inside the staging directory.

import path from 'node:path';
import { config } from '../config.js';
import { runJsonl } from './cli.js';

const FILE_TOOLS = 'Read,Edit,Write,Glob,Grep';
const CHECKS_TOOL = 'mcp__arena__run_checks';
const CHECKS_SERVER = JSON.stringify({
  mcpServers: {
    arena: {
      command: process.execPath,
      args: [path.join(config.paths.root, 'supervisor', 'checksServer.js')],
      env: { RUNTIME_DIR: config.paths.runtime },
    },
  },
});

export const toolFlags = ['--tools', FILE_TOOLS, '--strict-mcp-config', '--mcp-config', CHECKS_SERVER, '--allowedTools', CHECKS_TOOL];

function describeTool(cwd, name, input = {}) {
  const file = input.file_path ? path.relative(cwd, input.file_path) || input.file_path : '';
  switch (name) {
    case 'Read':
      return `Reading ${file}`;
    case 'Edit':
    case 'MultiEdit':
      return `Editing ${file}`;
    case 'Write':
      return `Writing ${file}`;
    case 'Glob':
      return `Looking for files: ${input.pattern ?? ''}`;
    case 'Grep':
      return `Searching for "${input.pattern ?? ''}"`;
    case CHECKS_TOOL:
      return 'Running the deploy checks';
    default:
      return `Using ${name}`;
  }
}

const LIMIT_LABELS = { session: 'Session', weekly_all: 'Week' };

export const claude = {
  name: 'claude',
  label: 'Claude',
  guideFile: 'CLAUDE.md',
  rules:
    'Only change files inside the current directory. You have no shell, web access, or package installs. When your edits are ' +
    'done, call run_checks once and fix anything it reports.',

  // Resolves {sessionId, result, metrics}. `system` goes in as an appended system prompt; `resumeId` continues a session.
  async run({ system, prompt, cwd, resumeId, signal, onEvent }) {
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', 'acceptEdits',
      ...toolFlags,
      '--model', config.aiModel || 'opus',
      '--effort', config.aiEffort,
      '--setting-sources', 'project',
      '--append-system-prompt', system,
    ];
    if (resumeId) args.push('--resume', resumeId);

    let sessionId = resumeId;
    let result = null;
    let metrics = {};
    let isError = false;

    const { code, stderr } = await runJsonl({
      bin: config.claudeBin,
      args,
      cwd,
      stdin: prompt,
      signal,
      onMessage: (msg) => {
        if (msg.session_id) sessionId = msg.session_id;
        if (msg.type === 'assistant') {
          for (const block of msg.message?.content ?? []) {
            if (block.type === 'tool_use') {
              const text = describeTool(cwd, block.name, block.input);
              const file = /^(Editing|Writing) /.test(text) ? text.replace(/^\w+ /, '') : undefined;
              const read = block.name === 'Read' ? text.replace('Reading ', '') : undefined;
              onEvent({ kind: 'tool', text, file, read });
            } else if (block.type === 'text' && block.text.trim()) {
              onEvent({ kind: 'think', text: block.text });
            }
          }
        } else if (msg.type === 'result') {
          result = msg.result ?? '';
          isError = !!msg.is_error;
          metrics = {
            turns: msg.num_turns,
            costUsd: msg.total_cost_usd,
            inputTokens: msg.usage?.input_tokens,
            cacheWriteTokens: msg.usage?.cache_creation_input_tokens,
            cacheReadTokens: msg.usage?.cache_read_input_tokens,
            outputTokens: msg.usage?.output_tokens,
          };
          if (msg.total_cost_usd) onEvent({ kind: 'status', text: `Claude session finished ($${msg.total_cost_usd.toFixed(2)})` });
        }
      },
    });

    if (result === null) throw new Error(`Claude exited (code ${code}) without a result. ${stderr.slice(-800)}`);
    if (isError) throw new Error(`Claude reported an error: ${String(result).slice(0, 800)}`);
    return { sessionId, result, metrics };
  },

  // Plan limits as [{label, percent, resetsAt}], or null if the account has none. `/usage` is answered by the CLI
  // itself, so this doesn't use up any tokens.
  async usage() {
    let limits = null;
    await runJsonl({
      bin: config.claudeBin,
      args: [
        '-p',
        '--output-format', 'stream-json',
        '--verbose',
        '--tools', '',
        '--strict-mcp-config',
        '--no-session-persistence',
        '--setting-sources', 'project',
      ],
      cwd: config.paths.runtime,
      stdin: '/usage',
      signal: AbortSignal.timeout(20000),
      onMessage: (msg) => {
        limits = msg.usage_report?.rate_limits?.limits ?? limits;
      },
    });
    const known = (limits ?? [])
      .filter((l) => LIMIT_LABELS[l.kind] && Number.isFinite(l.percent))
      .map((l) => ({ label: LIMIT_LABELS[l.kind], percent: l.percent, resetsAt: Date.parse(l.resets_at) || null }));
    return known.length ? known : null;
  },
};
