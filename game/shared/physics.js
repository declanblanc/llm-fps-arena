// Player movement: Quake-ish ground/air acceleration, jumping, crouch-sliding, AABB collision with step-up.
// The local client runs this every frame (client-authoritative movement).

import { MOVE, PLAYER } from './constants.js';

export function createMoveState(pos = [0, 0, 0]) {
  return {
    pos: [...pos],
    vel: [0, 0, 0],
    onGround: false,
    crouching: false,
    slideTime: 0,
    slideCooldown: 0,
    jumpHeld: false,
  };
}

export function playerHeight(state) {
  return state.crouching ? PLAYER.crouchHeight : PLAYER.height;
}

export function eyeHeight(state) {
  return state.crouching ? PLAYER.crouchEyeHeight : PLAYER.eyeHeight;
}

export function playerBox(pos, height) {
  const r = PLAYER.radius;
  return { min: [pos[0] - r, pos[1], pos[2] - r], max: [pos[0] + r, pos[1] + height, pos[2] + r] };
}

function overlaps(a, b) {
  const e = 1e-4;
  return (
    a.min[0] < b.max[0] - e && a.max[0] > b.min[0] + e &&
    a.min[1] < b.max[1] - e && a.max[1] > b.min[1] + e &&
    a.min[2] < b.max[2] - e && a.max[2] > b.min[2] + e
  );
}

function collidesAt(pos, height, boxes) {
  const pb = playerBox(pos, height);
  for (const b of boxes) if (overlaps(pb, b)) return b;
  return null;
}

// input: { forward: -1..1, right: -1..1, jump: bool, crouch: bool, yaw: radians }
export function stepPlayer(state, input, dt, boxes) {
  let remaining = Math.min(dt, 0.1);
  while (remaining > 1e-6) {
    const h = Math.min(remaining, 1 / 120);
    subStep(state, input, h, boxes);
    remaining -= h;
  }
}

function subStep(s, input, dt, boxes) {
  const v = s.vel;

  // Crouch / uncrouch (only stand up if there is headroom)
  if (input.crouch && !s.crouching) {
    s.crouching = true;
    const speed = Math.hypot(v[0], v[2]);
    if (s.onGround && speed > MOVE.slideMinSpeed && s.slideCooldown <= 0) {
      s.slideTime = MOVE.slideDuration;
      s.slideCooldown = MOVE.slideDuration + MOVE.slideCooldown;
      v[0] += (v[0] / speed) * MOVE.slideBoost;
      v[2] += (v[2] / speed) * MOVE.slideBoost;
    }
  } else if (!input.crouch && s.crouching) {
    if (!collidesAt(s.pos, PLAYER.height, boxes)) s.crouching = false;
  }
  if (!s.crouching) s.slideTime = 0;
  s.slideTime = Math.max(0, s.slideTime - dt);
  s.slideCooldown = Math.max(0, s.slideCooldown - dt);
  const sliding = s.slideTime > 0;

  // Wish direction from yaw (yaw 0 looks toward -z)
  const sin = Math.sin(input.yaw);
  const cos = Math.cos(input.yaw);
  let wx = -sin * input.forward + cos * input.right;
  let wz = -cos * input.forward - sin * input.right;
  const wlen = Math.hypot(wx, wz);
  if (wlen > 1e-6) {
    wx /= wlen;
    wz /= wlen;
  }
  const maxSpeed = s.crouching && !sliding ? MOVE.crouchSpeed : MOVE.walkSpeed;

  if (s.onGround) {
    const speed = Math.hypot(v[0], v[2]);
    if (speed > 1e-6) {
      const friction = sliding ? MOVE.slideFriction : MOVE.friction;
      const drop = speed * friction * dt;
      const k = Math.max(speed - drop, 0) / speed;
      v[0] *= k;
      v[2] *= k;
    }
    if (wlen > 1e-6 && !sliding) accelerate(v, wx, wz, maxSpeed, MOVE.groundAccel, dt);
  } else if (wlen > 1e-6) {
    accelerate(v, wx, wz, MOVE.airMaxWishSpeed, MOVE.airAccel, dt);
  }

  // Jump (holding space bunny-hops)
  if (input.jump && s.onGround) {
    v[1] = MOVE.jumpSpeed;
    s.onGround = false;
    s.slideTime = 0;
  }

  v[1] -= MOVE.gravity * dt;

  const hs = Math.hypot(v[0], v[2]);
  if (hs > MOVE.maxSpeed) {
    v[0] *= MOVE.maxSpeed / hs;
    v[2] *= MOVE.maxSpeed / hs;
  }

  const height = playerHeight(s);
  const wasOnGround = s.onGround;
  moveAxis(s, 0, v[0] * dt, height, boxes, wasOnGround);
  moveAxis(s, 2, v[2] * dt, height, boxes, wasOnGround);
  s.onGround = false;
  moveAxis(s, 1, v[1] * dt, height, boxes, wasOnGround);

  // A very short substep moves down less than the overlap epsilon, so the floor goes undetected and onGround
  // flickers while standing still (phantom landing sounds, jittery crosshair). Probe just below the feet instead.
  if (!s.onGround && wasOnGround && v[1] <= 0) {
    const below = collidesAt([s.pos[0], s.pos[1] - 0.01, s.pos[2]], height, boxes);
    if (below && below.max[1] <= s.pos[1] + 1e-3) {
      s.pos[1] = below.max[1];
      v[1] = 0;
      s.onGround = true;
    }
  }
}

// Quake-style: only add speed along wish dir up to wishSpeed
function accelerate(v, wx, wz, wishSpeed, accel, dt) {
  const current = v[0] * wx + v[2] * wz;
  const add = wishSpeed - current;
  if (add <= 0) return;
  const amount = Math.min(accel * wishSpeed * dt, add);
  v[0] += amount * wx;
  v[2] += amount * wz;
}

function moveAxis(s, axis, delta, height, boxes, allowStep) {
  s.pos[axis] += delta;
  const pb = playerBox(s.pos, height);
  for (const b of boxes) {
    if (!overlaps(pb, b)) continue;
    if (axis !== 1 && allowStep) {
      const rise = b.max[1] - s.pos[1];
      if (rise > 0 && rise <= MOVE.stepHeight) {
        const stepped = [s.pos[0], b.max[1] + 1e-3, s.pos[2]];
        if (!collidesAt(stepped, height, boxes)) {
          s.pos[1] = stepped[1];
          return moveAxis(s, axis, 0, height, boxes, false);
        }
      }
    }
    if (axis === 1) {
      if (delta < 0) {
        s.pos[1] = b.max[1];
        s.onGround = true;
      } else {
        s.pos[1] = b.min[1] - height;
      }
      s.vel[1] = 0;
    } else {
      const r = PLAYER.radius;
      s.pos[axis] = delta > 0 ? b.min[axis] - r - 1e-4 : b.max[axis] + r + 1e-4;
      s.vel[axis] = 0;
    }
    pb.min[axis] = s.pos[axis] - (axis === 1 ? 0 : PLAYER.radius);
    pb.max[axis] = s.pos[axis] + (axis === 1 ? height : PLAYER.radius);
  }
}
