// How much of the AI account's plan limits is used up: drives the in-game usage bar and decides whether requests have
// to wait. Polled only while someone is playing. Stays null (and the bar stays hidden) when the provider can't tell,
// e.g. Codex or API-key billing.

import { config } from './config.js';
import { getProvider } from './providers/index.js';

const POLL_MS = 60000;
const RETRY_MS = 5 * 60000; // after a failed or empty reading
const STALE_MS = 15 * 60000; // stop showing a reading older than this

export class UsageMonitor {
  // isActive() -> is anyone here to see it; mockUsage() -> fake reading for AI_MOCK=1.
  constructor({ isActive, onChange, mockUsage }) {
    Object.assign(this, { isActive, onChange });
    this.read = config.aiMock ? async () => mockUsage() : getProvider(config.aiProvider).usage;
    this.limits = null; // [{ label, percent, resetsAt }]
    this.readAt = 0;
    this.nextAt = 0;
    this.busy = false;
    this.again = false; // refresh() was called during a reading
    this.hit = null; // { at, until }: the last limit error and the reset time it named
  }

  // When the AI can be used again, or 0 if it can be used now. A reading beats what an earlier error said, because
  // limits can be reset ahead of time. The error only counts until there is a newer reading.
  get blockedUntil() {
    const now = Date.now();
    if (this.hit && this.readAt < this.hit.at) return this.hit.until > now ? this.hit.until : 0;
    const full = (this.limits || []).filter((l) => l.percent >= 100).map((l) => l.resetsAt || now + POLL_MS);
    const until = Math.max(0, ...full);
    return until > now ? until : 0;
  }

  // The AI just refused to work because of a limit that it says ends at `until`.
  hitLimit(until) {
    this.hit = { at: Date.now(), until };
    this.refresh();
  }

  start() {
    if (this.read) setInterval(() => this.poll(), 5000).unref();
  }

  // Take a new reading right away instead of at the next interval.
  refresh() {
    this.nextAt = 0;
    this.again = this.busy;
    this.poll();
  }

  async poll() {
    if (!this.read || this.busy || Date.now() < this.nextAt || !this.isActive()) return;
    this.busy = true;
    this.again = false;
    const startedAt = Date.now();
    const wasBlocked = this.blockedUntil;
    let limits = null;
    try {
      limits = await this.read();
    } catch (err) {
      console.error('[usage] could not read AI usage:', err.message);
    }
    this.busy = false;
    const now = Date.now();
    this.nextAt = this.again ? 0 : now + (limits || this.blockedUntil ? POLL_MS : RETRY_MS);
    if (limits) this.readAt = startedAt;
    else if (now - this.readAt < STALE_MS) return; // keep showing the last good reading for a while
    const changed = JSON.stringify(limits) !== JSON.stringify(this.limits);
    this.limits = limits;
    if (changed || this.blockedUntil !== wasBlocked) this.onChange();
  }
}
