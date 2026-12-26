// npm run restore                 lists the archived games
// npm run restore -- <name>       archives the current game and brings an old one back. The arena has to be stopped.

import { config } from './config.js';
import { listArchives, restoreArchive } from './archive.js';
import { assertPortFree } from './ports.js';

const name = process.argv[2];
const archives = await listArchives();

if (!name) {
  if (!archives.length) console.log('No archived games yet.');
  for (const a of archives) console.log(`${a.name}   ${a.features} features, archived ${new Date(a.archivedAt).toLocaleString()}`);
  if (archives.length) console.log('\nStop the arena, then: npm run restore -- <name>');
} else {
  try {
    if (!archives.some((a) => a.name === name)) throw new Error(`there is no archive called "${name}". Run "npm run restore" to list them.`);
    await assertPortFree(config.port, '0.0.0.0');
    const replaced = await restoreArchive(name);
    if (replaced) console.log(`Archived the current game as ${replaced}.`);
    console.log(`Restored ${name}. It will be live on the next start.`);
  } catch (err) {
    console.error(`Restore failed: ${err.message}`);
    process.exit(1);
  }
}
