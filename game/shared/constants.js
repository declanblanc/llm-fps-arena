// Tunables shared by client and server.

export const SERVER_TICK_HZ = 30;
export const CLIENT_SEND_HZ = 60;
export const INTERP_DELAY_MS = 100;
export const RESPAWN_MS = 500;
export const SPAWN_PROTECTION_MS = 1200;

export const PLAYER = {
  radius: 0.35,
  height: 1.8,
  crouchHeight: 1.15,
  eyeHeight: 1.6,
  crouchEyeHeight: 1.0,
  headSize: 0.5,
  maxHealth: 100,
  regenDelayMs: 5000, // time without taking damage before health comes back
  regenPerSecond: 20,
  killHeal: 35,
};

export const MOVE = {
  walkSpeed: 7.5,
  crouchSpeed: 3.5,
  groundAccel: 70,
  airAccel: 40,
  airMaxWishSpeed: 1.2,
  friction: 9,
  slideFriction: 1.2,
  slideBoost: 5,
  slideMinSpeed: 5.5,
  slideDuration: 0.75,
  slideCooldown: 0.6,
  gravity: 25,
  jumpSpeed: 8.5,
  stepHeight: 0.55,
  maxSpeed: 60,
  killY: -30,
};

export const COLORS = [
  0xff5a5f, 0x3fa7ff, 0x5ce65c, 0xffc93c, 0xc77dff, 0xff8c42, 0x2ec4b6, 0xf15bb5,
  0x9ef01a, 0x00bbf9, 0xfee440, 0xe07a5f,
];
