// Keyboard + mouse state with pointer lock. Mouse buttons appear as 'Mouse0' / 'Mouse2' key codes,
// wheel as 'WheelUp' / 'WheelDown' (press-only).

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
    let sens = 0.0022;
    try {
      sens = Number(localStorage.getItem('arena.sens')) || sens;
    } catch {}
    this.sensitivity = sens;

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
      this.lookX += e.movementX;
      this.lookY += e.movementY;
    });
    addEventListener('blur', () => this.held.clear());
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.canvas;
      if (!this.locked) this.held.clear();
      this.onLockChange(this.locked);
    });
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
