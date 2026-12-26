import { EventEmitter } from 'node:events';
import { AiJob, classifyFailure } from './ai.js';
import { cleanName } from './clients.js';
import { config } from './config.js';
import { duration, log } from './log.js';

const MAX_QUEUE = 5;
const MAX_ATTEMPTS = 3;
const RESULTS_TIMEOUT_MS = 1500;
const clockLabel = (at) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

export class Rounds extends EventEmitter {
  constructor({ store, clients, game, releases, usage }) {
    super();
    Object.assign(this, { store, clients, game, releases, usage });
    this.phase = 'lobby';
    this.endsAt = null;
    this.startedAt = 0;
    this.overtime = false;
    this.prompter = null;
    this.passed = new Set();
    this.job = null;
    this.request = null;
    this.last = null;
    this.timer = null;
    this.shipping = null;
    this.onResults = null;
    this.beforeNextRound = async () => false;

    releases.roundNeedsServer = () => this.phase === 'playing' || !!this.onResults;
    releases.on('reset', () => {
      this.last = null;
      this.goLobby();
    });
    game.on('message', (msg) => {
      if (msg?.type === 'roundResults' && Array.isArray(msg.scores)) this.recordScores(msg);
    });
    clients.on('leave', (client) => {
      if (!this.isPrompter(client)) return;
      if (clients.players().length) this.pass();
      else this.goLobby();
    });
  }

  changed() {
    this.emit('change');
  }

  setPhase(phase, seconds = 0) {
    clearTimeout(this.timer);
    this.phase = phase;
    this.endsAt = seconds ? Date.now() + seconds * 1000 : null;
    this.game.setPhase(phase, this.store.state.round);
    log('round', `phase=${phase} round=${this.store.state.round}`);
    this.changed();
  }

  after(seconds, next) {
    this.timer = setTimeout(next, seconds * 1000);
  }

  // ---------- choosing a request ----------

  goLobby() {
    this.prompter = null;
    this.setPhase('lobby');
  }

  start() {
    this.passed.clear();
    this.askSomeone();
  }

  askSomeone() {
    const everyone = this.clients.players();
    if (!everyone.length) return this.goLobby();
    const queued = this.takeQueued();
    if (queued) return this.play({ ...queued, retryOf: queued.round });
    const candidates = everyone.filter((p) => !this.passed.has(p.clientId));
    if (!candidates.length) return this.play(null);
    const count = (p) => this.store.state.promptCounts[p.name] || 0;
    const min = Math.min(...candidates.map(count));
    const pool = candidates.filter((p) => count(p) === min);
    this.prompter = pool[Math.floor(Math.random() * pool.length)];
    this.setPhase('prompting', config.promptSeconds);
    this.after(config.promptSeconds, () => {
      this.clients.toast(`${this.prompter.name} ran out of time to write a request.`);
      this.pass();
    });
  }

  isPrompter(client) {
    return this.phase === 'prompting' && this.prompter?.clientId === client.clientId;
  }

  pass() {
    this.passed.add(this.prompter.clientId);
    this.prompter = null;
    this.askSomeone();
  }

  submit(text) {
    const prompt = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 600);
    if (prompt.length < 3) return;
    const { promptCounts } = this.store.state;
    const requester = this.prompter.name;
    promptCounts[requester] = (promptCounts[requester] || 0) + 1;
    this.play({ prompt, requester, attempts: 0 });
  }

  bank({ prompt, requester, round, attempts }, front) {
    const { queue } = this.store.state;
    if (queue.length >= MAX_QUEUE) return false;
    const entry = { prompt, requester, round, attempts };
    if (front) queue.unshift(entry);
    else queue.push(entry);
    this.store.save();
    return true;
  }

  takeQueued() {
    const { queue } = this.store.state;
    if (this.usage.blockedUntil || !queue.length) return null;
    this.store.save();
    return queue.shift();
  }

  // ---------- playing ----------

  play(asked) {
    const { store, clients } = this;
    store.state.round++;
    this.startedAt = Date.now();
    this.prompter = null;
    this.overtime = false;
    this.job = null;
    this.request = null;
    const request = asked && { ...asked, round: store.state.round };
    const paused = this.usage.blockedUntil;
    if (request && paused) {
      clients.toast(this.bank(request, !!request.retryOf)
        ? `The AI is out of usage until ${clockLabel(paused)}. ${request.requester}'s request is queued (${store.state.queue.length} waiting).`
        : `The AI is out of usage until ${clockLabel(paused)} and the queue is full, so ${request.requester}'s request was dropped.`, 'error');
    } else if (request) {
      this.startJob(request);
      clients.toast(request.retryOf
        ? `Retrying ${request.requester}'s request from round ${request.retryOf}: "${request.prompt}"`
        : `${request.requester} asked the AI: "${request.prompt}"`);
    } else {
      clients.toast('No feature request this round. Just play!');
    }
    store.save();
    this.setPhase('playing', config.roundSeconds);
    this.after(config.roundSeconds, () => {
      if (!this.job || this.job.result) return this.end('time');
      this.overtime = true;
      this.endsAt = null;
      clients.toast('Time! Overtime until the AI finishes its feature.');
      this.changed();
    });
    this.emit('start');
  }

  startJob(request) {
    const job = new AiJob(request);
    this.request = request;
    this.job = job;
    job.on('log', (entry) => this.clients.broadcast({ type: 'aiLog', entry }));
    job.on('status', () => this.changed());
    job.on('done', (result) => {
      const { retryAfter } = result.ok ? {} : classifyFailure(result.error);
      if (retryAfter) this.usage.hitLimit(retryAfter);
      else this.usage.refresh();
      log('ai', `round ${job.round} done ok=${result.ok} ${result.ok ? result.summary : result.error.split('\n')[0]}`);
      if (this.job === job && this.overtime) return this.end('overtime');
      if (this.job === job && this.canEndEarly()) this.clients.toast('The AI is done! Press F9 to vote to end the round and play the new version now.', 'good');
      this.changed();
    });
    this.releases.idle().then(() => job.run());
  }

  canEndEarly() {
    return this.phase === 'playing' && !!this.job?.result?.ok;
  }

  // ---------- between rounds ----------

  async end(reason) {
    if (this.phase !== 'playing') return;
    if (this.usage.blockedUntil) this.usage.refresh();
    const { job, request } = this;
    const result = job?.result ?? null;
    this.overtime = false;
    const last = {
      round: this.store.state.round,
      scores: null,
      request,
      ai: result ? { ok: result.ok, summary: result.summary, error: result.error } : null,
      deploy: result?.ok ? 'deploying' : null,
    };
    this.last = last;
    const lasted = duration(Date.now() - this.startedAt);
    const results = new Promise((resolve) => {
      this.onResults = resolve;
      setTimeout(resolve, RESULTS_TIMEOUT_MS);
    });
    this.setPhase('intermission', config.intermissionSeconds);
    this.after(config.intermissionSeconds, () => this.next());
    await results;
    this.onResults = null;
    const scores = last.scores?.map((s) => `${s.name} ${s.kills}/${s.deaths}`).join(', ');
    log('round', `${last.round} ended by ${reason} after ${lasted}, kills/deaths: ${scores || 'none reported'}`);

    this.job = null;
    this.request = null;
    if (result?.ok) this.ship(request, result);
    else if (request) this.recordFailure(request, result?.error ?? 'No result');
    this.changed();
    this.releases.applyMap();
  }

  recordScores({ round, scores }) {
    const rows = scores
      .filter((s) => s && typeof s === 'object')
      .slice(0, 32)
      .map((s) => ({ name: cleanName(s.name), kills: Number(s.kills) || 0, deaths: Number(s.deaths) || 0 }));
    if (this.last?.round === round) this.last.scores = rows;
    this.store.addScores(rows);
    this.onResults?.();
    this.changed();
  }

  ship(request, result) {
    const { last } = this;
    this.shipping = this.releases.ship(request, result).then(({ error }) => {
      last.deploy = error ? 'failed' : 'deployed';
      if (error) last.ai = { ok: false, error };
      this.shipping = null;
      this.changed();
    });
  }

  recordFailure(request, error) {
    const attempts = request.attempts + 1;
    const retrying = classifyFailure(error).retryable && attempts < MAX_ATTEMPTS && this.bank({ ...request, attempts }, true);
    this.store.addChange({ ...request, ok: false, error, retrying });
    if (!retrying) return;
    this.last.retrying = true;
    const paused = this.usage.blockedUntil;
    this.clients.toast(paused
      ? `${request.requester}'s request is queued for a retry when the AI is back at ${clockLabel(paused)}.`
      : `${request.requester}'s request will be retried next round.`);
  }

  async next() {
    await this.shipping;
    if (this.phase !== 'intermission' || (await this.beforeNextRound())) return;
    if (this.clients.players().length) this.start();
    else this.goLobby();
  }
}
