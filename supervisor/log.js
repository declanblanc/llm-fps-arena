// One line per notable event on stdout, which the systemd journal keeps, plus the capped file for the game's own output.

import fs from 'node:fs';

const MAX_LINE = 1000;

// Text from players and the AI is squeezed onto one line, so it can't imitate other log entries.
export function log(tag, text) {
  console.log(`[${tag}] ${String(text).replace(/\s+/g, ' ').trim().slice(0, MAX_LINE)}`);
}

export function duration(ms) {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60}s`;
  return `${Math.floor(s / 3600)}h${Math.floor((s % 3600) / 60)}m`;
}

// Timestamps every line. A full file replaces the one at `oldFile`, so the two together stay under twice `maxBytes`.
export class CappedLog {
  constructor(file, oldFile, maxBytes) {
    Object.assign(this, { file, oldFile, maxBytes });
    this.midLine = false;
    this.failed = false;
    this.size = fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
  }

  write(text) {
    if (!text) return;
    const stamp = `[${new Date().toISOString()}] `;
    const stamped = (this.midLine ? '' : stamp) + text.replace(/\n(?=[^])/g, `\n${stamp}`);
    this.midLine = !text.endsWith('\n');
    const bytes = Buffer.byteLength(stamped);
    try {
      if (this.size && this.size + bytes > this.maxBytes) {
        fs.renameSync(this.file, this.oldFile);
        this.size = 0;
      }
      fs.appendFileSync(this.file, stamped);
      this.size += bytes;
      this.failed = false;
    } catch (err) {
      if (!this.failed) console.error(`[log] could not write ${this.file}:`, err.message);
      this.failed = true;
    }
  }
}
