import { EventEmitter } from 'node:events';
import { config } from './config.js';
import { log } from './log.js';

const JOIN_MS = 60000;
const EMPTY_MS = 15000;

export class Votes extends EventEmitter {
  constructor({ store, clients, releases, rounds }) {
    super();
    Object.assign(this, { store, clients, releases, rounds });
    this.removal = new Map();
    this.skip = new Set();
    this.reset = null;
    this.resetCooldownUntil = 0;

    rounds.beforeNextRound = () => this.resetIfDue();
    rounds.on('start', () => this.skip.clear());
    releases.on('removed', () => this.settle());
    releases.on('reset', () => this.removal.clear());
    clients.on('join', (client) => {
      this.giveTimeToObject(client);
      this.settle();
    });
    clients.on('leave', () => this.settle());
    clients.on('disconnect', () => this.cancelResetIfEmpty());
  }

  get busy() {
    return !!this.releases.removing || this.releases.resetting;
  }

  changed() {
    this.emit('change');
  }

  present(voters) {
    return this.clients.players().map((p) => p.clientId).filter((id) => voters.has(id));
  }

  settle() {
    this.settleRemoval();
    this.settleSkip();
  }

  // ---------- removing a feature ----------

  toggleRemoval(client, sha) {
    const change = this.store.shippedChange(sha);
    if (this.busy || !sha || !change) return;
    const voters = this.removal.get(sha) ?? new Set();
    this.removal.set(sha, voters);
    if (!voters.delete(client.clientId)) {
      voters.add(client.clientId);
      const count = this.present(voters).length;
      const needed = this.clients.majority();
      this.clients.toast(count >= needed
        ? `${client.name} cast the deciding vote to remove round ${change.round}'s feature.`
        : `${client.name} voted to remove round ${change.round}'s feature (${count}/${needed}). Vote in Patch notes.`);
    }
    this.changed();
    this.settleRemoval();
  }

  settleRemoval() {
    if (this.busy) return;
    for (const [sha, voters] of this.removal) {
      const here = this.present(voters);
      const change = this.store.shippedChange(sha);
      if (!here.length || !change) {
        this.removal.delete(sha);
      } else if (here.length >= this.clients.majority()) {
        this.removal.delete(sha);
        this.releases.remove(change, here.length);
        return;
      } else {
        this.removal.set(sha, new Set(here));
      }
    }
  }

  // ---------- ending the round early ----------

  toggleSkip(client) {
    if (!this.rounds.canEndEarly()) return;
    if (!this.skip.delete(client.clientId)) {
      this.skip.add(client.clientId);
      const count = this.present(this.skip).length;
      const needed = this.clients.majority();
      this.clients.toast(count >= needed
        ? `${client.name} cast the deciding vote to end the round. Here comes the new version!`
        : `${client.name} voted to end the round and play the new version (${count}/${needed}). Press F9 to vote.`);
    }
    this.changed();
    this.settleSkip();
  }

  settleSkip() {
    if (this.rounds.canEndEarly() && !this.releases.removing && this.present(this.skip).length >= this.clients.majority()) this.rounds.end('vote');
  }

  // ---------- resetting the whole game ----------

  startReset(client) {
    if (this.reset || this.releases.resetting || Date.now() < this.resetCooldownUntil) return;
    this.reset = { by: client.name, endsAt: 0, due: false, seen: new Set(this.clients.players().map((p) => p.clientId)), timer: null };
    this.scheduleReset(config.resetSeconds * 1000);
    this.clients.toast(`${client.name} wants to reset the whole game. It happens when the countdown ends, unless someone says no (F10).`, 'error');
    this.changed();
  }

  scheduleReset(ms) {
    clearTimeout(this.reset.timer);
    this.reset.endsAt = Date.now() + ms;
    this.reset.timer = setTimeout(() => this.resetIsDue(), ms);
  }

  stopReset() {
    clearTimeout(this.reset?.timer);
    this.reset = null;
    this.changed();
  }

  objectToReset(client) {
    if (!this.reset) return;
    this.resetCooldownUntil = Date.now() + config.resetSeconds * 1000;
    this.stopReset();
    this.clients.toast(`${client.name} said no, so the game won't be reset.`, 'good');
  }

  giveTimeToObject(client) {
    if (!this.reset || this.reset.seen.has(client.clientId)) return;
    this.reset.seen.add(client.clientId);
    if (!this.reset.due && this.reset.endsAt - Date.now() < JOIN_MS) this.scheduleReset(JOIN_MS);
  }

  cancelResetIfEmpty() {
    const vote = this.reset;
    if (!vote || this.clients.players().length) return;
    setTimeout(() => {
      if (this.reset !== vote || this.clients.players().length) return;
      log('reset', 'called off: everyone left');
      this.stopReset();
    }, EMPTY_MS);
  }

  resetIsDue() {
    this.reset.due = true;
    if (['lobby', 'prompting'].includes(this.rounds.phase)) return this.resetIfDue();
    this.clients.toast('No one objected. The game will be reset after this round.');
    this.changed();
  }

  async resetIfDue() {
    if (!this.reset?.due) return false;
    this.stopReset();
    if (!this.clients.players().length) return false;
    this.rounds.goLobby();
    await this.releases.reset();
    return true;
  }
}
