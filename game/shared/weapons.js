// Weapon definitions. Hitscan: the shooting client raycasts and reports hits; the server applies damage.
// spread/adsSpread are radians of random cone; recoil is pitch kick in radians per shot.

export const WEAPONS = {
  rifle: {
    id: 'rifle',
    name: 'Rifle',
    key: '1',
    damage: 20,
    headshotMult: 2,
    pellets: 1,
    fireIntervalMs: 105,
    auto: true,
    magSize: 30,
    reloadMs: 1500,
    spread: 0.018,
    adsSpread: 0.004,
    moveSpreadMult: 2,
    recoil: 0.012,
    range: 200,
    adsFov: 55,
    color: 0x2f3542,
    tracerColor: 0xffe28a,
    cycleTime: 0.09,
    flashScale: 0.8,
    muzzleScale: 1,
    casingScale: 0.55,
    sound: {
      noise: { dur: 0.12, freq: 1800, gain: 0.55 },
      tone: { freq: 180, to: 60, dur: 0.08, gain: 0.25, type: 'triangle' },
    },
  },
  shotgun: {
    id: 'shotgun',
    name: 'Shotgun',
    key: '2',
    damage: 11,
    headshotMult: 1.5,
    pellets: 9,
    fireIntervalMs: 800,
    auto: false,
    magSize: 6,
    reloadMs: 2000,
    spread: 0.09,
    adsSpread: 0.07,
    moveSpreadMult: 1,
    recoil: 0.06,
    range: 40,
    adsFov: 70,
    color: 0x6b4226,
    tracerColor: 0xffb070,
    cycleTime: 0.6,
    flashScale: 1.4,
    muzzleScale: 1.5,
    casingScale: 0.9,
    reloadPulses: 5,
    sound: {
      noise: { dur: 0.35, freq: 700, gain: 1 },
      tone: { freq: 90, to: 35, dur: 0.25, gain: 0.5, type: 'sine' },
    },
  },
  sniper: {
    id: 'sniper',
    name: 'Sniper',
    key: '3',
    damage: 85,
    headshotMult: 2,
    pellets: 1,
    fireIntervalMs: 1100,
    auto: false,
    magSize: 5,
    reloadMs: 2300,
    spread: 0.08,
    adsSpread: 0,
    moveSpreadMult: 1.5,
    recoil: 0.07,
    range: 400,
    adsFov: 22,
    scope: true,
    color: 0x3d5a40,
    tracerColor: 0x9be7ff,
    cycleTime: 0.95,
    flashScale: 1.4,
    muzzleScale: 1.5,
    casingScale: 0.8,
    reloadPulses: 3,
    sound: {
      noise: { dur: 0.45, freq: 900, gain: 0.9 },
      tone: { freq: 120, to: 40, dur: 0.3, gain: 0.5, type: 'sine' },
    },
  },
};

export const weaponById = (id) => (typeof id === 'string' && Object.hasOwn(WEAPONS, id) ? WEAPONS[id] : null);

export const LOADOUT = Object.keys(WEAPONS);

export function addWeapon(def) {
  if (Object.hasOwn(WEAPONS, def.id)) throw new Error(`There is already a weapon called "${def.id}"`);
  const taken = Object.values(WEAPONS).map((w) => w.key);
  const key = [def.key, ...'123456789'].map(String).find((k) => /^[1-9]$/.test(k) && !taken.includes(k));
  WEAPONS[def.id] = { ...def, key };
  LOADOUT.push(def.id);
}
