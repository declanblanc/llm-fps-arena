// npm run reset: archives the current game, then clears it so the next start begins from the seed game.
// The arena has to be stopped. Players can do the same from inside the game with a reset vote.

import { config } from './config.js';
import { archiveStopped, clearGame } from './archive.js';
import { assertPortFree } from './ports.js';

try {
  await assertPortFree(config.port, '0.0.0.0');
  const name = await archiveStopped();
  await clearGame();
  console.log(name ? `Archived the current game as ${name}.` : 'There was no game to archive.');
  console.log('The next start begins from the seed game in game/.');
  if (name) console.log(`To bring the old one back: npm run restore -- ${name}`);
} catch (err) {
  console.error(`Nothing was reset: ${err.message}`);
  process.exit(1);
}
