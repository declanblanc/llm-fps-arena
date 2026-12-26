// Draws the map's jump pads (shared/jumppads.js) and launches players who step on one.
// The local player launches themselves; an fx message shows it to everyone else.

import * as THREE from 'three';
import { JUMP_PAD, launchVelocity } from '../shared/jumppads.js';

const UP = [0, 1, 0];
const DUST = { count: 10, size: 0.3, grow: 1.4, life: 0.8, color: [0.5, 0.46, 0.4], alpha: 0.35, speed: 3, gravity: -0.2 };
const SPARKS = { count: 18, speed: 8, size: 0.025, life: 0.5, color: [5, 2, 0.4] };

// Arrows that repeat vertically, so scrolling the texture is seamless
function arrowTexture() {
  const S = 256;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#0b0a09';
  g.fillRect(0, 0, S, S);
  g.strokeStyle = '#ffffff';
  g.lineWidth = 20;
  for (let y = -S / 2; y <= S * 1.5; y += S / 4) {
    g.beginPath();
    g.moveTo(S * 0.26, y + 40);
    g.lineTo(S * 0.5, y);
    g.lineTo(S * 0.74, y + 40);
    g.stroke();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  return tex;
}

export function setupJumpPads(game) {
  if (!JUMP_PAD.spots.length) return;
  const { scene, camera, effects, player, net, sfx } = game;
  const R = JUMP_PAD.radius;

  const map = arrowTexture();
  const arrowMat = new THREE.MeshBasicMaterial({ map, color: new THREE.Color(4, 1.7, 0.3) });
  const arrowGeo = new THREE.CircleGeometry(R * 0.82, 40).rotateX(-Math.PI / 2);
  const steel = new THREE.MeshStandardMaterial({ color: 0x4a4d50, roughness: 0.45, metalness: 0.8 });
  // Beveled steel ring around a recessed plate
  const profile = [[0, 0.04], [0.82, 0.04], [0.84, 0.11], [0.95, 0.11], [1.04, 0]];
  const frameGeo = new THREE.LatheGeometry(profile.map(([x, y]) => new THREE.Vector2(x * R, y)).reverse(), 48);

  for (const p of JUMP_PAD.spots) {
    const frame = new THREE.Mesh(frameGeo, steel);
    frame.position.set(...p);
    frame.castShadow = frame.receiveShadow = true;
    const arrows = new THREE.Mesh(arrowGeo, arrowMat);
    arrows.position.set(p[0], p[1] + 0.06, p[2]);
    // The arrows point along -z, turn them toward the landing spot
    arrows.rotation.y = Math.atan2(p[0] - JUMP_PAD.target[0], p[2] - JUMP_PAD.target[2]);
    scene.add(frame, arrows);
  }

  function showLaunch(p, mine) {
    effects.puff(p, UP, DUST);
    effects.spray(p, UP, SPARKS);
    const volume = mine ? 1 : 1 - Math.hypot(camera.position.x - p[0], camera.position.z - p[2]) / 45;
    if (volume > 0.03) sfx.launch(volume);
  }

  game.hooks.message.push((msg) => {
    if (msg.type !== 'fx' || msg.fx !== 'jumppad') return;
    const p = JUMP_PAD.spots[msg.pad];
    if (p) showLaunch(p, false);
  });

  let flying = null; // the move state we launched; a respawn replaces it
  let vx = 0;
  let vz = 0;

  game.hooks.update.push((dt) => {
    map.offset.y = (map.offset.y - dt * 0.6) % 1;

    const move = player.move;
    if (!player.alive) {
      flying = null;
      return;
    }
    const pos = move.pos;
    if (flying) {
      const nearTarget = Math.abs(pos[0] - JUMP_PAD.target[0]) < JUMP_PAD.half && Math.abs(pos[2] - JUMP_PAD.target[2]) < JUMP_PAD.half;
      if (flying !== move || move.onGround || nearTarget) flying = null;
      else {
        // Held keys would brake the flight and drop us short, so steering only comes back near the landing spot
        move.vel[0] = vx;
        move.vel[2] = vz;
        return;
      }
    }

    for (let i = 0; i < JUMP_PAD.spots.length; i++) {
      const p = JUMP_PAD.spots[i];
      if (Math.hypot(pos[0] - p[0], pos[2] - p[2]) > R || pos[1] > p[1] + 0.4 || pos[1] < p[1] - 0.4) continue;
      const v = launchVelocity(pos);
      move.vel[0] = vx = v[0];
      move.vel[1] = v[1];
      move.vel[2] = vz = v[2];
      move.onGround = false;
      move.slideTime = 0;
      flying = move;
      net.send({ type: 'fx', fx: 'jumppad', pad: i });
      showLaunch(p, true);
      return;
    }
  });
}
