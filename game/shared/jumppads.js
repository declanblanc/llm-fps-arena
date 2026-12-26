// Jump pads: step on one and it throws you to the map's landing spot (MAP.jumpPads; maps without it have none).
// Movement is client-authoritative, so the client launches itself (client/jumppads.js) and tells the others with an
// fx message.
import { MOVE } from './constants.js';
import { MAP } from './map.js';

export const JUMP_PAD = { radius: 1.3, spots: [], ...MAP.jumpPads };

// Velocity that lands on the target when launched from `pos`
export function launchVelocity(pos) {
  const { up, target } = JUMP_PAD;
  const g = MOVE.gravity;
  const time = (up + Math.sqrt(up * up - 2 * g * (target[1] - pos[1]))) / g;
  return [(target[0] - pos[0]) / time, up, (target[2] - pos[2]) / time];
}
