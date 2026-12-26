// Dust Town: a desert town with two bomb sites, in the style of Counter-Strike. See ../map.js for the box format.
//
// North is -z: T plaza in the south, CT spawn in the north, B site north-west, A site (raised) north-east.
// Tunnels in the west lead to B, mid runs through the double doors to CT, long runs up the east side to A,
// and the catwalk ("short") goes from mid to A. The roof between mid and long is reached by jump pads.

const boxes = [];

// Corner to corner: x0..x1, z0..z1, y0..y1
function solid(x0, x1, z0, z1, y0, y1, color, tex = 'plaster', signs) {
  boxes.push({ min: [x0, y0, z0], max: [x1, y1, z1], color, tex, ...(signs ? { signs } : {}) });
}

const HALF = 40;
const WALL_H = 9;

const C = {
  floor: 0xffe9c4,
  sand: 0xffd9a3,
  pale: 0xffe6c0,
  clay: 0xf0b98a,
  stone: 0xeacb9c,
  door: 0x7fa39a,
  crate: 0xffe9cf,
  crateDark: 0xd9c0a4,
  cover: 0xffecd0,
};

const LEFT = Math.PI / 2; // turns the arrow decal
const RIGHT = -Math.PI / 2;

// Floor and town walls
solid(-HALF, HALF, -HALF, HALF, -1, 0, C.floor, 'floor');
solid(-HALF - 1, HALF + 1, -HALF - 1, -HALF, 0, WALL_H, C.sand, 'plaster', [
  { name: 'B', face: 4, at: -24, y: 2.6, size: 3 },
  { name: 'A', face: 4, at: 20, y: 3.2, size: 3 },
]);
solid(-HALF - 1, HALF + 1, HALF, HALF + 1, 0, WALL_H, C.sand);
solid(-HALF - 1, -HALF, -HALF, HALF, 0, WALL_H, C.pale);
solid(HALF, HALF + 1, -HALF, HALF, 0, WALL_H, C.pale);

// Buildings between the lanes
solid(-28, -5, 9, 24, 0, 6.5, C.pale, 'plaster', [
  { name: 'B', face: 4, at: -23.5, y: 1.9, size: 1.8 },
  { name: 'arrow', face: 4, at: -25.6, y: 1.9, size: 1.5, turn: LEFT },
]);
solid(-28, -5, -10, 4, 0, 6, C.clay);
solid(-40, -36, -10, 18, 0, 7, C.sand);
solid(5, 28, 11, 24, 0, 7.5, C.clay, 'plaster', [
  { name: 'A', face: 4, at: 23.5, y: 1.9, size: 1.8 },
  { name: 'arrow', face: 4, at: 25.6, y: 1.9, size: 1.5, turn: RIGHT },
]);
solid(10, 28, -12, 11, 0, 6, C.sand, 'plaster', [
  { name: 'A', face: 0, at: -4, y: 1.9, size: 1.8 },
  { name: 'arrow', face: 0, at: -6.1, y: 1.9, size: 1.5, turn: RIGHT },
]);
solid(-26, -16, 31, 40, 0, 5.5, C.stone);
solid(14, 22, 32, 40, 0, 5.5, C.pale);
solid(-6, 3, -40, -35, 0, 5.5, C.clay);

// Tunnels: rooms above the passages, open to the sky where the two meet
solid(-36, -28, 8, 18, 3.4, 6.2, C.stone);
solid(-36, -28, -10, 3, 3.4, 6.2, C.stone);
solid(-28, -13, 4, 9, 3.4, 5.8, C.stone);

// Mid doors
solid(-5, -1.3, -11, -10, 0, 5, C.pale);
solid(1.3, 5, -11, -10, 0, 5, C.pale);
solid(-1.3, 1.3, -11, -10, 3, 5, C.pale);
solid(-1.45, -1.3, -10, -8.6, 0, 2.9, C.door, 'door');
solid(1.3, 1.45, -10, -8.6, 0, 2.9, C.door, 'door');

// Long doors
solid(28, 31.5, 20, 21.5, 0, 6, C.stone);
solid(36.5, 40, 20, 21.5, 0, 6, C.stone);
solid(31.5, 36.5, 20, 21.5, 3.2, 6, C.stone);
solid(31.35, 31.5, 17.6, 20, 0, 3, C.door, 'door');
solid(36.5, 36.65, 17.6, 20, 0, 3, C.door, 'door');

// Wall between B and CT, with a window and a doorway
solid(-14, -12, -40, -33, 0, 6, C.sand);
solid(-14, -12, -33, -30, 0, 1.1, C.sand);
solid(-14, -12, -33, -30, 3.3, 6, C.sand);
solid(-14, -12, -30, -24, 0, 6, C.sand);
solid(-14, -12, -24, -20, 3, 6, C.sand);
solid(-14, -12, -20, -10, 0, 6, C.sand);
solid(-15.8, -14, -24.15, -24, 0, 2.9, C.door, 'door');
solid(-15.8, -14, -20, -19.85, 0, 2.9, C.door, 'door');

// Catwalk from mid, turning into short, and the A platform (all at y = 1.5)
solid(5, 10, -12, 8, 0, 1.5, C.stone);
solid(5, 10, 8, 9, 0, 1, C.stone);
solid(5, 10, 9, 10, 0, 0.5, C.stone);
solid(5, 14, -18, -12, 0, 1.5, C.stone);
solid(9, 14, -24, -18, 0, 1.5, C.stone);
solid(13.7, 14, -22, -13, 1.5, 2.5, C.pale);
solid(9, 30, -36, -24, 0, 1.5, C.stone);
solid(8, 9, -34, -28, 0, 1, C.stone);
solid(7, 8, -34, -28, 0, 0.5, C.stone);
solid(30, 31, -34, -27, 0, 1, C.stone);
solid(31, 32, -34, -27, 0, 0.5, C.stone);
solid(20, 24, -24, -23, 0, 1, C.stone);
solid(20, 24, -23, -22, 0, 0.5, C.stone);

// B platform
solid(-40, -30, -40, -34, 0, 1, C.stone);
solid(-36, -33, -34, -33, 0, 0.5, C.stone);

// Crates: [x, z, size, bottom y]
const crates = [
  [-27, -27, 2], [-25, -27, 2], [-27, -25, 2], [-26, -27, 2, 2], // B
  [-38.9, -14, 2], [-16, -37, 2],
  [12, -34, 2, 1.5], [22, -31, 2, 1.5], [24, -31, 2, 1.5], [23, -31, 2, 3.5], [28.5, -25.5, 1.5, 1.5], // A
  [26.8, -13.2, 2], [38.8, -33, 2],
  [-9, -28, 1.5], [3, -20, 2], // CT
  [3.8, -3, 2], [4.4, 2, 1], [-4, 14, 1.8], // mid
  [38.9, 10, 2], [38.9, 12, 2], [38.9, 11, 2, 2], [29.1, -1, 2], [38.8, -5, 2], // long
  [-29.1, -4, 1.7], [-34.8, 6, 1.5], // tunnels
  [-4, 30, 2], [-2, 30, 2], [-3, 30, 2, 2], [5, 35, 1.5], [30, 33, 2], [32, 33, 2], [-34, 32, 2], // T
  [13, 8, 2, 6], [25, 7.5, 1.5, 6], // roof
];
for (const [x, z, s, y = 0] of crates) {
  const h = s / 2;
  solid(x - h, x + h, z - h, z + h, y, y + s, (Math.round(x + z) & 1) ? C.crate : C.crateDark, 'crate');
}

// Low cover walls (crouch height)
solid(0, 4, 16, 16.6, 0, 1.1, C.cover, 'barrier');
solid(31.5, 36.5, -8.3, -7.7, 0, 1.1, C.cover, 'barrier');
solid(-3, 2, -26.3, -25.7, 0, 1.1, C.cover, 'barrier');
solid(10, 15, 27, 27.6, 0, 1.1, C.cover, 'barrier');
solid(-21, -20.4, -19, -14, 0, 1.1, C.cover, 'barrier');
solid(27, 27.6, -9.5, -3.5, 6, 7.1, C.cover, 'barrier');
solid(10.4, 11, -8.5, -3.5, 6, 7.1, C.cover, 'barrier');
solid(21, 26, -11.5, -10.9, 6, 7.1, C.cover, 'barrier');

export default {
  id: 'dust',
  name: 'Dust Town',
  about: 'Desert town with two bomb sites',
  scenery: 'town',
  wetness: 0,
  size: HALF * 2,
  boxes,
  spawns: [
    [0, 0, 37], [-10, 0, 28], [10, 0, 30], [-36, 0, 36], [36, 0, 37], [26, 0, 30], // T
    [-9, 0, -37], [6, 0, -38], [-1, 0, -30], // CT
    [36, 0, -37], [16, 1.5, -27], [35, 0, -20], // A
    [-19, 0, -12], [-34, 1, -37], [-32, 0, -20], // B
    [-2, 0, 11], [-32, 0, 14], [-18, 0, 6.5], [31, 0, 14], // mid, tunnels, long
  ],
  // They throw players onto the roof between mid and long
  jumpPads: {
    up: 21, // launch speed; peaks almost 9 m up, enough to clear the edge of the roof
    target: [19, 6, 0], // landing spot: middle of the roof
    half: 8, // steering comes back this close to the landing spot
    spots: [[34, 0, 4], [18, 0, -18.5], [-2.5, 0, 5]],
  },
  // Tints the sky and the light and haze that come from it. White leaves the photographed sky as it is.
  skyColor: 0xfff2e0,
};
