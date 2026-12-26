import { MOVE } from '../constants.js';
import { MAP } from '../map.js';

export const JUMP_PAD = { radius: 1.3, spots: [], ...MAP.jumpPads };

// Velocity that lands on the target when launched from `pos`
export function launchVelocity(pos) {
  const { up, target } = JUMP_PAD;
  const g = MOVE.gravity;
  const time = (up + Math.sqrt(up * up - 2 * g * (target[1] - pos[1]))) / g;
  return [(target[0] - pos[0]) / time, up, (target[2] - pos[2]) / time];
}
