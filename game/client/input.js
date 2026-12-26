// Keyboard + mouse state with pointer lock. Mouse buttons appear as 'Mouse0' / 'Mouse2' key codes,
// wheel as 'WheelUp' / 'WheelDown' (press-only).

const DEFAULT_SENSITIVITY = 0.0022; // radians per pixel; shown to players as 1.00

// Some browsers (mostly Chrome and Edge on Windows) now and then report one huge mouse movement that never happened,
// which would throw the player's aim across the screen. A real flick speeds up and slows down over several events, so
// a big movement that is much faster than the one before it waits for the next event, and is dropped if that is slow
// or goes the other way.
const SPIKE_PIXELS = 200; // smaller movements are never held back
const SPIKE_RATIO = 5; // how many times faster than its neighbors a spike is
const MAX_GAP_MS = 50; // so that a spike after a pause doesn't look slow

export class SpikeFilter {
  constructor(onDrop = () => {}) {
    this.onDrop = onDrop;
    this.lastTime = 0;
    this.reset();
  }

  reset() {
    this.speed = 0; // of the last movement let through, in pixels per ms
    this.held = null;
  }

  // Returns the [x, y] to turn by for a mouse event at `time` (ms).
  push(x, y, time) {
    const size = Math.hypot(x, y);
    const speed = size / Math.max(1, Math.min(MAX_GAP_MS, time - this.lastTime));
    this.lastTime = time;
    const { held } = this;
    this.held = null;
    if (held) {
      if (x * held.x + y * held.y > 0 && speed * SPIKE_RATIO >= held.speed) {
        this.speed = speed;
        return [held.x + x, held.y + y];
      }
      this.onDrop(held.x, held.y);
    }
    if (size >= SPIKE_PIXELS && speed > this.speed * SPIKE_RATIO) {
      this.held = { x, y, speed };
      return [0, 0];
    }
    this.speed = speed;
    return [x, y];
  }
}

export class Input {
  constructor(canvas) {
    this.canvas = canvas;
    this.held = new Set();
    this.pressed = new Set();
    this.lookX = 0;
    this.lookY = 0;
    this.locked = false;
    this.enabled = true;
    this.onLockChange = () => {};
    let sens = DEFAULT_SENSITIVITY;
    try {
      sens = Number(localStorage.getItem('arena.sens')) || sens;
    } catch {}
    this.sensitivity = sens;

    const filter = new SpikeFilter((x, y) => console.warn(`[input] ignored a mouse jump of ${x}, ${y} pixels`));

    const down = (code) => {
      if (!this.enabled) return;
      if (!this.held.has(code)) this.pressed.add(code);
      this.held.add(code);
    };
    const up = (code) => this.held.delete(code);

    addEventListener('keydown', (e) => {
      if (e.code === 'Tab' || (this.locked && e.code === 'Space')) e.preventDefault();
      if (e.repeat) return;
      down(e.code);
    });
    addEventListener('keyup', (e) => up(e.code));
    addEventListener('mousedown', (e) => {
      if (this.locked) down(`Mouse${e.button}`);
    });
    addEventListener('mouseup', (e) => up(`Mouse${e.button}`));
    addEventListener('contextmenu', (e) => e.preventDefault());
    addEventListener('wheel', (e) => {
      if (!this.locked || !this.enabled) return;
      this.pressed.add(e.deltaY > 0 ? 'WheelDown' : 'WheelUp');
    });
    addEventListener('mousemove', (e) => {
      if (!this.locked || !this.enabled) return;
      const [x, y] = filter.push(e.movementX, e.movementY, e.timeStamp);
      this.lookX += x;
      this.lookY += y;
    });
    addEventListener('blur', () => this.held.clear());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      filter.reset();
      if (!this.locked) this.held.clear();
      this.onLockChange(this.locked);
    });
  }

  // Sensitivity as players see it: a multiple of the default.
  get sensitivityScale() {
    return this.sensitivity / DEFAULT_SENSITIVITY;
  }

  set sensitivityScale(scale) {
    this.sensitivity = scale * DEFAULT_SENSITIVITY;
    try {
      localStorage.setItem('arena.sens', String(this.sensitivity));
    } catch {}
  }

  requestLock() {
    const p = this.canvas.requestPointerLock?.();
    if (p?.catch) p.catch(() => {});
  }

  isHeld(code) {
    return this.enabled && this.held.has(code);
  }

  wasPressed(code) {
    return this.enabled && this.pressed.has(code);
  }

  consumeLook() {
    const out = [this.lookX * this.sensitivity, this.lookY * this.sensitivity];
    this.lookX = 0;
    this.lookY = 0;
    return out;
  }

  endFrame() {
    this.pressed.clear();
  }
}
