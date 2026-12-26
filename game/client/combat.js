// Combat feedback: floating damage numbers, arcs pointing at whoever shot you, kill rewards, and the
// match leader line. All DOM elements are pooled and only touched while visible.

const NUMBER_LIFE = 0.8;
const MERGE_TIME = 0.12; // shotgun pellets add up into one number
const ARC_LIFE = 1.3;

export function setupCombat(game) {
  const { THREE, camera, avatars, player, sfx } = game;
  const hudEl = document.getElementById('hud');
  if (!hudEl) return;

  const add = (className) => {
    const el = document.createElement('div');
    el.className = className;
    hudEl.prepend(el); // behind the menus and the death screen
    return el;
  };

  const numbers = Array.from({ length: 12 }, () => ({ el: add('dmg-number'), age: Infinity, target: null, total: 0, pos: new THREE.Vector3(), drift: 0 }));
  const arcs = Array.from({ length: 5 }, () => ({ el: add('dmg-arc'), age: Infinity, by: null, x: 0, z: 0 }));
  const reward = add('kill-reward');
  const leader = add('match-leader');
  const screen = new THREE.Vector3();
  let rewardTime = 0;
  let leaderTime = 0;

  const oldest = (pool) => pool.reduce((a, b) => (b.age > a.age ? b : a));

  function onHit(msg) {
    const p = avatars.get(msg.target)?.p;
    if (!p) return;
    let n = numbers.find((o) => o.target === msg.target && o.age < MERGE_TIME);
    if (!n) {
      n = oldest(numbers);
      n.target = msg.target;
      n.total = 0;
      n.age = 0;
      n.drift = (Math.random() - 0.5) * 50;
      n.pos.set(p[0], p[1] + 2, p[2]);
      n.el.classList.remove('head', 'killed');
    }
    n.total += msg.dmg;
    n.el.textContent = n.total;
    if (msg.head) n.el.classList.add('head');
    if (msg.killed) n.el.classList.add('killed');
  }

  function onDamaged(msg) {
    if (!Array.isArray(msg.from) || msg.by === game.localId) return;
    const a = arcs.find((o) => o.by === msg.by && o.age < ARC_LIFE) || oldest(arcs);
    a.by = msg.by;
    a.age = 0;
    a.x = msg.from[0];
    a.z = msg.from[2];
  }

  function onKill(msg) {
    if (msg.victim === game.localId) {
      for (const a of arcs) a.age = ARC_LIFE;
      return;
    }
    if (msg.killer !== game.localId || !player.alive) return;
    // The server gives the health; ammo is counted here
    const lines = [];
    if (msg.heal > 0) lines.push(`+${msg.heal} HEALTH`);
    if (!player.def.projectile) {
      player.ammo[player.weapon] = player.def.magSize;
      player.reloadEnd = 0;
      lines.push('AMMO REFILLED');
    }
    if (!lines.length) return;
    reward.textContent = lines.join('  ·  ');
    reward.style.opacity = '1';
    rewardTime = 1.5;
    sfx.reward();
  }

  game.hooks.message.push((msg) => {
    if (msg.type === 'hit') onHit(msg);
    else if (msg.type === 'damaged') onDamaged(msg);
    else if (msg.type === 'kill') onKill(msg);
  });

  function updateLeader() {
    let top = null;
    let me = null;
    for (const p of avatars.latestPlayers()) {
      if (!top || p.k > top.k || (p.k === top.k && p.d < top.d)) top = p;
      if (p.id === game.localId) me = p;
    }
    let text = '';
    if (top && me && top.k > 0) {
      text = top === me ? `YOU ARE LEADING · ${me.k}` : `LEADER ${top.name} · ${top.k}   YOU · ${me.k}`;
    }
    if (leader.textContent !== text) leader.textContent = text;
  }

  game.hooks.update.push((dt) => {
    let ready = false;
    for (const n of numbers) {
      if (n.age >= NUMBER_LIFE) continue;
      if (!ready) {
        camera.updateMatrixWorld();
        ready = true;
      }
      n.age += dt;
      const k = Math.min(1, n.age / NUMBER_LIFE);
      screen.copy(n.pos).project(camera);
      const visible = k < 1 && screen.z < 1;
      n.el.style.opacity = visible ? String(Math.min(1, (1 - k) * 2.5)) : '0';
      if (!visible) continue;
      const x = (screen.x * 0.5 + 0.5) * innerWidth + 24 + n.drift * k;
      const y = (0.5 - screen.y * 0.5) * innerHeight - 55 * k;
      n.el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) scale(${(1 + 0.5 * Math.max(0, 1 - n.age * 8)).toFixed(2)})`;
    }

    for (const a of arcs) {
      if (a.age === Infinity) continue;
      a.age += dt;
      if (a.age >= ARC_LIFE) {
        a.age = Infinity;
        a.el.style.opacity = '0';
        continue;
      }
      const dx = a.x - camera.position.x;
      const dz = a.z - camera.position.z;
      const sin = Math.sin(player.yaw);
      const cos = Math.cos(player.yaw);
      const angle = Math.atan2(dx * cos - dz * sin, -dx * sin - dz * cos);
      a.el.style.opacity = String(Math.min(1, (1 - a.age / ARC_LIFE) * 1.8));
      a.el.style.transform = `rotate(${angle.toFixed(3)}rad)`;
    }

    if (rewardTime > 0) {
      rewardTime -= dt;
      if (rewardTime <= 0) reward.style.opacity = '0';
    }
    leaderTime -= dt;
    if (leaderTime <= 0) {
      leaderTime = 0.25;
      updateLeader();
    }
  });
}
