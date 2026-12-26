// Arena layout. Every solid is an axis-aligned box: { min:[x,y,z], max:[x,y,z], color, tex }.
// y is up; the floor top is at y = 0. Used for rendering, collision, bullet occlusion and light baking.
//
// tex picks how client/world.js dresses the box up (the solid shape stays exactly the box):
//   floor      worn concrete slabs with puddles      wall   concrete, with pillars and trim when it's long and tall
//   container  stack of shipping containers          crate  wooden crate
//   barrier    concrete road barriers                step   concrete step with a yellow metal edge
//   rail       painted steel parapet                 roof   corrugated sheet on steel beams
//   block      plain painted metal (the default)
// color tints the material; surfaces are photographed, so whites and muted colors look best.

const boxes = [];

// (cx, cz) is the horizontal center, y0 the bottom; w/h/d are sizes along x/y/z.
function box(cx, y0, cz, w, h, d, color, tex = 'block') {
  boxes.push({
    min: [cx - w / 2, y0, cz - d / 2],
    max: [cx + w / 2, y0 + h, cz + d / 2],
    color,
    tex,
  });
}

const HALF = 40;
const WALL_H = 9;

const C = {
  floor: 0xf2ece0,
  wall: 0xe6e2da,
  tower: 0xd5d3cf,
  stair: 0xd8d4cc,
  crate: 0xffe9cf,
  crateDark: 0xd9c0a4,
  cover: 0xffffff,
  platform: 0x4f8fc4,
  roof: 0x8d9aa3,
  accent: 0xe0702f,
};

// Floor
box(0, -1, 0, HALF * 2, 1, HALF * 2, C.floor, 'floor');

// Perimeter walls
box(0, 0, -HALF - 0.5, HALF * 2 + 2, WALL_H, 1, C.wall, 'wall');
box(0, 0, HALF + 0.5, HALF * 2 + 2, WALL_H, 1, C.wall, 'wall');
box(-HALF - 0.5, 0, 0, 1, WALL_H, HALF * 2, C.wall, 'wall');
box(HALF + 0.5, 0, 0, 1, WALL_H, HALF * 2, C.wall, 'wall');

// Central tower (solid, top at y=3) with stairs on the north and south faces
box(0, 0, 0, 10, 3, 10, C.tower, 'wall');
for (let k = 1; k <= 5; k++) {
  const h = k * 0.5;
  const dz = 5 + (5 - k) + 0.5;
  box(-3.5, 0, dz, 3, h, 1, C.stair, 'step');
  box(3.5, 0, -dz, 3, h, 1, C.stair, 'step');
}
// Parapets, leaving a gap where each staircase arrives
box(1.5, 3, 4.75, 7, 1.1, 0.5, C.accent, 'rail');
box(-1.5, 3, -4.75, 7, 1.1, 0.5, C.accent, 'rail');

// East and west raised catwalks (top y=2.5) with stairs at one end
for (const side of [-1, 1]) {
  const x = side * 33;
  box(x, 0, 6, 8, 2.5, 22, C.platform, 'container');
  for (let k = 1; k <= 4; k++) {
    box(x, 0, -5 - (4 - k) - 0.5, 8, k * 0.5, 1, C.stair, 'step');
  }
  box(x - side * 3.75, 2.5, 8, 0.5, 1.1, 18, C.accent, 'rail');
}

// Corner bunkers: L-shaped walls
for (const [sx, sz] of [[-1, -1], [1, -1], [-1, 1], [1, 1]]) {
  const cx = sx * 26;
  const cz = sz * 28;
  box(cx, 0, cz, 10, 4, 1, C.wall, 'wall');
  box(cx + sx * 4.5, 0, cz - sz * 4, 1, 4, 8, C.wall, 'wall');
  box(cx - sx * 1.5, 4, cz - sz * 1.5, 7, 0.4, 4, C.roof, 'roof');
}

// Crates and stacks
const crates = [
  [-14, -14, 2], [-12, -14, 2], [-13, -14, 2, 2],
  [14, 14, 2], [14, 16, 2], [14, 15, 2, 2],
  [16, -12, 1.5], [-16, 12, 1.5],
  [-6, 20, 2], [6, -20, 2], [0, 24, 1.5], [0, -24, 1.5],
  [22, 2, 2], [-22, -2, 2], [24, -18, 1.5], [-24, 18, 1.5],
];
for (const [x, z, s, y = 0] of crates) {
  box(x, y, z, s, s, s, (Math.round(x + z) & 1) ? C.crate : C.crateDark, 'crate');
}

// Low cover walls (crouch height)
box(-10, 0, 8, 6, 1.1, 0.6, C.cover, 'barrier');
box(10, 0, -8, 6, 1.1, 0.6, C.cover, 'barrier');
box(-20, 0, -30, 0.6, 1.1, 6, C.cover, 'barrier');
box(20, 0, 30, 0.6, 1.1, 6, C.cover, 'barrier');
box(-8, 0, -32, 8, 1.1, 0.6, C.cover, 'barrier');
box(8, 0, 32, 8, 1.1, 0.6, C.cover, 'barrier');

export const MAP = {
  name: 'Sandbox Arena',
  size: HALF * 2,
  boxes,
  spawns: [
    [-34, 0, -34], [34, 0, 34], [-34, 0, 34], [34, 0, -34],
    [0, 0, -36], [0, 0, 36], [-20, 0, 0], [20, 0, 0],
    [-33, 2.5, 12], [33, 2.5, 12], [0, 3, 0], [-10, 0, -22], [10, 0, 22],
  ],
  // Tints the sky and the light and haze that come from it. White leaves the photographed sky as it is.
  skyColor: 0xffffff,
};
