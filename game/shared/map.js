// The maps players can choose from, and MAP: the one being played.
//
// Each map in maps/ exports { id, name, about, scenery, wetness, size, boxes, spawns, skyColor, jumpPads? }:
//   boxes     every solid, as an axis-aligned box: { min:[x,y,z], max:[x,y,z], color, tex }. y is up; the floor top is
//             at y = 0. Used for rendering, collision, bullet occlusion and light baking.
//   scenery   what surrounds the arena and is painted on its floor: a key of SCENERY in client/world.js
//   wetness   0 is bone dry, 1 leaves puddles on the floor
//   jumpPads  optional, see shared/features/jumppads.js
//
// tex picks how client/world.js dresses a box up (the solid shape stays exactly the box):
//   floor      worn slabs, with puddles if wet       wall     concrete, with pillars and trim when it's long and tall
//   container  stack of shipping containers          crate    wooden crate
//   barrier    concrete road barriers                step     concrete step with a yellow metal edge
//   rail       painted steel parapet                 roof     corrugated sheet on steel beams
//   plaster    sandstone building, wall, ledge or step (gets windows if tall)
//   door       wooden door leaf                      block    plain painted metal (the default)
// color tints the material; surfaces are photographed, so whites and muted colors look best.
// Plaster boxes can carry signs: [{ name, face, at, y, size, turn }], see DECALS and decal() in client/world.js.

import sandbox from './maps/sandbox.js';
import dust from './maps/dust.js';

export const MAPS = [sandbox, dust]; // the first one is the default

// The supervisor picks the map (players choose it in its overlay) and starts the server with GAME_MAP set.
// server/index.js passes that on to the page as ARENA_MAP. The map never changes while a server or page is running.
const selected = globalThis.process?.env?.GAME_MAP || globalThis.ARENA_MAP;

export const MAP = MAPS.find((m) => m.id === selected) || MAPS[0];
