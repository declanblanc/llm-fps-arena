#!/usr/bin/env node
import fs from 'node:fs';
import { text } from 'node:stream/consumers';

const prompt = await text(process.stdin);
const say = (msg) => console.log(JSON.stringify({ session_id: 'fake', ...msg }));
if (prompt.startsWith('/usage')) process.exit(0);

const firstTry = !process.argv.includes('--resume');
const file = 'shared/constants.js';
const source = fs.readFileSync(file, 'utf8').replace(/\nbroken\(\n$/, '\n');
fs.writeFileSync(file, firstTry ? `${source}broken(\n` : `${source}export const FAKE_FEATURE = true;\n`);
say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: `${process.cwd()}/${file}` } }] } });
say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Edit', input: { file_path: `${process.cwd()}/${file}` } }] } });
say({ type: 'result', result: 'A fake feature.', num_turns: 3, total_cost_usd: 0.1, usage: { input_tokens: 10, output_tokens: 20 } });
