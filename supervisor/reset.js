// Wipes runtime/ (live game history, staging, state, logs) so the next start begins from the seed game.

import fs from 'node:fs/promises';
import { config } from './config.js';

await fs.rm(config.paths.runtime, { recursive: true, force: true });
console.log(`Removed ${config.paths.runtime}. Next "npm start" begins from the seed game in game/.`);
