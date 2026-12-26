const TARGET_FPS = 50;
const SLOWEST_DISPLAY_FPS = 28;
const WARMUP_SECONDS = 3;
const SLOW_SECONDS = 3;
const SMOOTH_SECONDS = 30;
const RETRY_AFTER_MS = 10 * 60 * 1000;

export class AutoQuality {
  constructor({ level, best, saved = {}, now = Date.now }) {
    Object.assign(this, { level, best, now });
    const fresh = saved?.triedAt > now() - RETRY_AFTER_MS;
    this.tooSlow = fresh ? (saved.tooSlow ?? Infinity) : Infinity;
    this.displayFps = fresh ? (saved.displayFps ?? Infinity) : Infinity;
    this.triedAt = fresh ? saved.triedAt : 0;
    this.trial = null;
    this.pause();
  }

  get memory() {
    return { tooSlow: this.tooSlow, displayFps: this.displayFps, triedAt: this.triedAt };
  }

  pause() {
    this.frames = this.elapsed = this.slow = this.smooth = this.warmup = 0;
  }

  sample(dt) {
    if ((this.warmup += dt) < WARMUP_SECONDS) return null;
    this.frames++;
    this.elapsed += dt;
    if (this.elapsed < 1) return null;
    const fps = this.frames / this.elapsed;
    this.frames = this.elapsed = 0;

    if (this.trial) {
      const { from, fpsBefore } = this.trial;
      this.trial = null;
      if (fpsBefore > SLOWEST_DISPLAY_FPS && fps < fpsBefore * 1.1) {
        this.displayFps = fpsBefore;
        this.tooSlow = Infinity;
        return this.change(from);
      }
    }

    const target = Math.min(TARGET_FPS, this.displayFps * 0.9);
    this.slow = fps < target ? this.slow + (fps < target * 0.6 ? 2 : 1) : 0;
    this.smooth = fps < target ? 0 : this.smooth + 1;
    if (this.slow >= SLOW_SECONDS && this.level > 0) {
      this.trial = { from: this.level, fpsBefore: fps };
      this.tooSlow = this.level;
      this.triedAt = this.now();
      return this.change(this.level - 1);
    }
    if (this.triedAt && this.now() - this.triedAt > RETRY_AFTER_MS) this.tooSlow = this.displayFps = Infinity;
    if (this.smooth >= SMOOTH_SECONDS && this.level < this.best && this.level + 1 < this.tooSlow) return this.change(this.level + 1);
    return null;
  }

  change(level) {
    this.level = level;
    this.pause();
    return level;
  }
}
