// Claude Code as the AI developer: `claude -p` in acceptEdits mode with the shell/web tools removed, so the
// only thing it can do is read and edit files inside the staging directory.

import path from 'node:path';
import { config } from '../config.js';
import { runJsonl } from './cli.js';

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
    case 'TodoWrite':
      return 'Planning the work';
    default:
      return `Using ${name}`;
  }
}

const LIMIT_LABELS = { session: 'Session', weekly_all: 'Week' };

export const claude = {
  name: 'claude',
  label: 'Claude',
  guideFile: 'CLAUDE.md',
  rules: 'Only change files inside the current directory. You have no shell, web access, or package installs.',

  // Resolves {sessionId, result}. `system` goes in as an appended system prompt; `resumeId` continues a session.
  async run({ system, prompt, cwd, resumeId, signal, onEvent }) {
    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--permission-mode', 'acceptEdits',
      '--disallowedTools', 'Bash,WebFetch,WebSearch,NotebookEdit',
      '--setting-sources', 'project',
      '--append-system-prompt', system,
    ];
    if (config.aiModel) args.push('--model', config.aiModel);
    if (resumeId) args.push('--resume', resumeId);

    let sessionId = resumeId;
    let result = null;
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
              onEvent({ kind: 'tool', text, file });
            } else if (block.type === 'text' && block.text.trim()) {
              onEvent({ kind: 'think', text: block.text });
            }
          }
        } else if (msg.type === 'result') {
          result = msg.result ?? '';
          isError = !!msg.is_error;
          if (msg.total_cost_usd) onEvent({ kind: 'status', text: `Claude session finished ($${msg.total_cost_usd.toFixed(2)})` });
        }
      },
    });

    if (result === null) throw new Error(`Claude exited (code ${code}) without a result. ${stderr.slice(-800)}`);
    if (isError) throw new Error(`Claude reported an error: ${String(result).slice(0, 800)}`);
    return { sessionId, result };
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
