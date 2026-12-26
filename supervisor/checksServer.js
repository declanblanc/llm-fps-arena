import readline from 'node:readline';
import { config } from './config.js';
import { validate } from './checks.js';

const TOOL = {
  name: 'run_checks',
  description:
    'Runs the automated deploy checks on your current edits: syntax, browser imports, and a bot match on every map. Takes about 5 seconds. Returns the problems found, or "All checks passed."',
  inputSchema: { type: 'object', properties: {} },
};

async function runChecks() {
  const { ok, errors } = await validate(config.paths.staging);
  return ok ? 'All checks passed.' : errors.join('\n\n').slice(0, 6000);
}

const handlers = {
  initialize: ({ protocolVersion }) => ({ protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'arena', version: '1.0.0' } }),
  ping: () => ({}),
  'tools/list': () => ({ tools: [TOOL] }),
  'tools/call': async ({ name }) => {
    if (name !== TOOL.name) throw new Error(`Unknown tool: ${name}`);
    return { content: [{ type: 'text', text: await runChecks() }] };
  },
};

const reply = (msg) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...msg })}\n`);

const lines = readline.createInterface({ input: process.stdin });
lines.on('line', async (line) => {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    return;
  }
  const { id, method, params = {} } = request;
  if (id === undefined) return;
  const handler = Object.hasOwn(handlers, method) ? handlers[method] : null;
  if (!handler) return reply({ id, error: { code: -32601, message: `Unknown method: ${method}` } });
  try {
    reply({ id, result: await handler(params) });
  } catch (err) {
    reply({ id, error: { code: -32603, message: err.message } });
  }
});
lines.on('close', () => process.exit(0));
