// Tiny synthesized sound effects (no audio files). Call sfx.unlock() from a user gesture first.

let ctx = null;
let master = null;
let noiseBuf = null;

function ensure() {
  if (ctx) return true;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return false;
  ctx = new AC();
  master = ctx.createGain();
  master.gain.value = 0.5;
  master.connect(ctx.destination);
  noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
  const d = noiseBuf.getChannelData(0);
  for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
  return true;
}

function noise({ dur = 0.15, freq = 1200, q = 0.8, gain = 0.6, type = 'lowpass', at = 0, volume = 1 }) {
  if (!ensure()) return;
  const t = ctx.currentTime + at;
  const src = ctx.createBufferSource();
  src.buffer = noiseBuf;
  const filter = ctx.createBiquadFilter();
  filter.type = type;
  filter.frequency.value = freq;
  filter.Q.value = q;
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain * volume, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  src.connect(filter).connect(g).connect(master);
  src.start(t, Math.random() * 0.5, dur + 0.05);
}

function tone({ freq = 440, to = null, dur = 0.1, gain = 0.3, type = 'square', at = 0, volume = 1 }) {
  if (!ensure()) return;
  const t = ctx.currentTime + at;
  const osc = ctx.createOscillator();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, t + dur);
  const g = ctx.createGain();
  g.gain.setValueAtTime(gain * volume, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + dur);
  osc.connect(g).connect(master);
  osc.start(t);
  osc.stop(t + dur + 0.02);
}

export const sfx = {
  unlock() {
    if (ensure() && ctx.state === 'suspended') ctx.resume();
  },
  shoot(weaponId, volume = 1) {
    if (weaponId === 'sniper') {
      noise({ dur: 0.45, freq: 900, gain: 0.9, volume });
      tone({ freq: 120, to: 40, dur: 0.3, gain: 0.5, type: 'sine', volume });
    } else if (weaponId === 'shotgun') {
      noise({ dur: 0.35, freq: 700, gain: 1, volume });
      tone({ freq: 90, to: 35, dur: 0.25, gain: 0.5, type: 'sine', volume });
    } else {
      noise({ dur: 0.12, freq: 1800, gain: 0.55, volume });
      tone({ freq: 180, to: 60, dur: 0.08, gain: 0.25, type: 'triangle', volume });
    }
  },
  hit(head) {
    tone({ freq: head ? 1600 : 1100, dur: 0.06, gain: 0.25, type: 'square' });
    if (head) tone({ freq: 2200, dur: 0.08, gain: 0.18, type: 'sine', at: 0.04 });
  },
  kill() {
    tone({ freq: 660, dur: 0.1, gain: 0.25, type: 'square' });
    tone({ freq: 990, dur: 0.18, gain: 0.25, type: 'square', at: 0.08 });
  },
  // Headshot kill: a hard crack and thump, then a bright metallic ding that rings out
  headshotKill() {
    noise({ dur: 0.05, freq: 4200, q: 1.2, gain: 0.7, type: 'bandpass' });
    tone({ freq: 190, to: 48, dur: 0.2, gain: 0.6, type: 'sine' });
    tone({ freq: 1568, dur: 0.5, gain: 0.3, type: 'triangle', at: 0.03 });
    tone({ freq: 2349, dur: 0.7, gain: 0.22, type: 'sine', at: 0.09 });
    tone({ freq: 3136, dur: 0.9, gain: 0.14, type: 'sine', at: 0.15 });
    tone({ freq: 4230, dur: 0.35, gain: 0.05, type: 'sine', at: 0.03 }); // off-key overtone, for the metal
  },
  // Kill reward: a magazine clicking home and a soft lift
  reward() {
    noise({ dur: 0.05, freq: 2600, q: 2, gain: 0.4, type: 'bandpass', at: 0.16 });
    tone({ freq: 520, to: 1040, dur: 0.25, gain: 0.12, type: 'sine', at: 0.2 });
  },
  hurt() {
    tone({ freq: 220, to: 110, dur: 0.15, gain: 0.3, type: 'sawtooth' });
  },
  jump() {
    noise({ dur: 0.08, freq: 500, gain: 0.2 });
  },
  land() {
    noise({ dur: 0.1, freq: 300, gain: 0.35 });
  },
  step() {
    noise({ dur: 0.05, freq: 400 + Math.random() * 200, gain: 0.12 });
  },
  reload() {
    tone({ freq: 300, dur: 0.05, gain: 0.15, type: 'square' });
    tone({ freq: 500, dur: 0.05, gain: 0.15, type: 'square', at: 0.25 });
  },
  empty() {
    tone({ freq: 900, dur: 0.03, gain: 0.12, type: 'square' });
  },
  slide() {
    noise({ dur: 0.4, freq: 250, gain: 0.3, type: 'bandpass', q: 0.5 });
  },
  // Jump pad: a pneumatic thump and a rising whoosh
  launch(volume = 1) {
    tone({ freq: 120, to: 45, dur: 0.18, gain: 0.5, type: 'sine', volume });
    tone({ freq: 180, to: 820, dur: 0.4, gain: 0.2, type: 'triangle', volume });
    noise({ dur: 0.5, freq: 1400, q: 0.8, gain: 0.45, type: 'bandpass', volume });
  },
  death() {
    tone({ freq: 400, to: 80, dur: 0.6, gain: 0.3, type: 'sawtooth' });
  },
};
