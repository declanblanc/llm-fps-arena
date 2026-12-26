import { EventEmitter } from 'node:events';
import { archiveGame, clearGameLogs, deleteArchive, dropPrevious, swapBack, swapIn } from './archive.js';
import { validate } from './checks.js';
import { config } from './config.js';
import { git, liveHas, liveHead, promote, revertCommit, rollbackTo, seedGame } from './deploy.js';
import { log } from './log.js';

const { paths } = config;
const BOOT_CHECK_EXTENSIONS = 2;
const CRASH_WINDOW_MS = 60000;
const CRASH_LIMIT = 3;
const MAX_RETRY_MS = 30000;
const MAX_STEPS_BACK = 5;

export class Releases extends EventEmitter {
  constructor({ store, clients, game }) {
    super();
    Object.assign(this, { store, clients, game });
    this.queue = Promise.resolve();
    this.deployId = Date.now();
    this.bootCheck = null;
    this.removing = null;
    this.resetting = false;
    this.failures = [];
    this.roundNeedsServer = () => false;
    game.on('crash', ({ code, output }) => {
      console.error(`[game] crashed (${code})\n${output}`);
      clients.toast('The game server crashed. Restarting…', 'error');
      this.recoverSoon();
    });
  }

  inOrder(operation) {
    const run = this.queue.then(operation);
    this.queue = run.catch((err) => console.error('[release] failed:', err));
    return run;
  }

  idle() {
    return this.queue;
  }

  changed() {
    this.emit('change');
  }

  announce(reason) {
    this.clients.broadcast({ type: 'reloadGame', deployId: ++this.deployId, reason });
    this.changed();
  }

  async relaunch(reason) {
    await this.game.restart();
    this.announce(reason);
  }

  async relaunchOrRetry(reason) {
    try {
      await this.relaunch(reason);
    } catch (err) {
      console.error(`[game] could not start (${reason}):`, err.message);
      this.recoverSoon();
    }
  }

  // ---------- starting up ----------

  async boot() {
    this.game.wantedMap = this.store.state.map;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.game.restart();
      } catch (err) {
        console.error(`[boot] game server failed to start: ${err.message}`);
        if (err.message.includes('EADDRINUSE') || attempt >= MAX_STEPS_BACK || !(await this.stepBack())) throw err;
      }
    }
  }

  async stepBack() {
    const { lastDeploy, changelog } = this.store.state;
    if (lastDeploy && lastDeploy.sha === (await liveHead())) {
      await this.undoDeploy('stopped the game server from starting');
      return true;
    }
    if (Number(await git(paths.live, 'rev-list', '--count', 'HEAD')) <= 1) return false;
    console.error('[boot] rolling live code back one commit');
    await rollbackTo('HEAD~1');
    this.store.state.lastDeploy = null;
    for (const change of changelog) {
      if (this.store.shippedChange(change.sha) && !(await liveHas(change.sha))) this.markRolledBack(change, 'stopped the game server from starting');
    }
    this.store.save();
    return true;
  }

  // ---------- shipping a change ----------

  ship(request, result) {
    return new Promise((resolve) => {
      this.inOrder(async () => {
        const outcome = await this.deploy(request, result);
        resolve(outcome);
        if (outcome.change) await this.checkBoot(outcome.change);
      }).catch((err) => resolve({ error: err.message }));
    });
  }

  async deploy(request, result) {
    const { store, game } = this;
    let prevSha = null;
    try {
      if (this.pendingMap()) game.wantedMap = store.state.map;
      prevSha = await promote();
      await game.restart();
    } catch (err) {
      console.error('[deploy] failed:', err.message);
      if (prevSha) await rollbackTo(prevSha).catch((e) => console.error('[deploy] rollback failed:', e));
      const error = `Deploy failed: ${err.message}`;
      store.addChange({ ...request, ok: false, error: error.slice(0, 500) });
      await this.relaunchOrRetry('restore');
      return { error };
    }
    const { files, stat } = result.commit;
    const sha = await liveHead();
    const change = store.addChange({ ...request, ok: true, summary: result.summary, files, stat, sha });
    store.state.lastDeploy = { sha, prevSha };
    this.failures = [];
    const cost = Number.isFinite(result.costUsd) ? `, $${result.costUsd.toFixed(2)}` : '';
    log('deploy', `round ${request.round} live: "${request.prompt}" (AI ${result.seconds}s${cost})`);
    return { change };
  }

  async checkBoot(change) {
    const check = { id: this.deployId + 1, reports: new Map(), recovery: null };
    const wait = () => new Promise((resolve) => {
      check.finish = resolve;
      check.timer = setTimeout(resolve, config.bootCheckSeconds * 1000);
    });
    this.bootCheck = check;
    this.announce('deploy');
    await wait();
    for (let i = 0; i < BOOT_CHECK_EXTENSIONS && !check.cancelled && !check.reports.size && this.clients.players().length; i++) await wait();
    clearTimeout(check.timer);
    this.bootCheck = null;
    await check.recovery;

    const reports = [...check.reports.values()];
    const bad = reports.filter((r) => !r.ok);
    const good = reports.length - bad.length;
    const nobodyLoaded = this.clients.players().length > 0 && !reports.length;
    log('boot', `round ${change.round}: ${good} ok, ${bad.length} errors${nobodyLoaded ? ', no reports' : ''}`);
    if (check.cancelled) return;
    if ((bad.length && bad.length >= good) || nobodyLoaded) {
      const error = bad[0]?.error || 'the game page never finished loading';
      if (this.store.state.lastDeploy?.sha === change.sha) await this.rollBack(`broke the game in the browser (${error})`);
    }
  }

  reportBoot(client, msg) {
    const check = this.bootCheck;
    if (!check || msg.deployId !== this.deployId) return;
    check.reports.set(client.clientId, { ok: !!msg.ok, error: String(msg.error || '').slice(0, 500) });
    if (!msg.ok) log('boot', `${client.name} reported error: ${msg.error}`);
    if (check.reports.size >= this.clients.players().length) check.finish();
  }

  // ---------- undoing a change ----------

  markRolledBack(change, why) {
    Object.assign(change, { ok: false, rolledBack: true, error: `Rolled back: the change ${why}` });
  }

  async undoDeploy(why) {
    const { state } = this.store;
    const { sha, prevSha } = state.lastDeploy;
    const change = this.store.shippedChange(sha);
    await rollbackTo(prevSha);
    state.lastDeploy = null;
    if (change) this.markRolledBack(change, why);
    this.store.save();
    return change;
  }

  async rollBack(why) {
    const change = await this.undoDeploy(why);
    this.failures = [];
    this.clients.toast(`${change ? `Round ${change.round}'s feature` : 'The last feature'} ${why}, so it was rolled back.`, 'error');
    if (this.bootCheck) {
      this.bootCheck.cancelled = true;
      this.bootCheck.finish();
    }
    await this.relaunchOrRetry('rollback');
  }

  // ---------- crashes ----------

  recoverSoon() {
    const now = Date.now();
    this.failures = [...this.failures.filter((t) => now - t < CRASH_WINDOW_MS), now];
    setTimeout(() => {
      const check = this.bootCheck;
      if (check) check.recovery = Promise.resolve(check.recovery).then(() => this.recover());
      else this.inOrder(() => this.recover());
    }, Math.min(500 * 2 ** (this.failures.length - 1), MAX_RETRY_MS));
  }

  async recover() {
    if (this.game.ready) return;
    const { lastDeploy } = this.store.state;
    if (lastDeploy && this.failures.length >= CRASH_LIMIT) return this.rollBack('kept crashing the game server');
    try {
      await this.relaunch('restart');
    } catch (err) {
      console.error('[game] restart failed:', err.message);
      if (lastDeploy) await this.rollBack('stopped the game server from starting');
      else this.recoverSoon();
    }
  }

  // ---------- maps ----------

  mapName(id) {
    return this.game.maps.find((m) => m.id === id)?.name ?? id;
  }

  pendingMap() {
    const { map } = this.store.state;
    return this.game.map !== map && this.game.maps.some((m) => m.id === map) ? map : null;
  }

  pickMap(client, id) {
    const { store, clients, game } = this;
    if (this.resetting || !game.maps.some((m) => m.id === id) || id === (this.pendingMap() ?? game.map)) return;
    store.state.map = id;
    store.save();
    if (this.pendingMap()) clients.toast(`${client.name} picked the map ${this.mapName(id)}${game.phase === 'playing' ? ' for the next round' : ''}.`);
    else clients.toast(`${client.name} kept the map: ${this.mapName(id)}.`);
    this.changed();
    this.applyMap();
  }

  applyMap() {
    if (this.pendingMap() && !this.roundNeedsServer()) this.inOrder(() => this.switchMap());
  }

  async switchMap() {
    const { store, game } = this;
    const to = this.pendingMap();
    if (!to || this.roundNeedsServer()) return;
    const from = game.map;
    game.wantedMap = to;
    try {
      await this.relaunch('map');
    } catch (err) {
      console.error(`[map] game failed to start on ${to}:`, err.message);
      game.wantedMap = store.state.map = from;
      store.save();
      this.clients.toast(`The game doesn't start on ${this.mapName(to)}, so the map stays the same.`, 'error');
      await this.relaunchOrRetry('map');
    }
  }

  // ---------- removing a feature ----------

  async remove(change, voters) {
    if (this.removing) return;
    this.removing = { sha: change.sha, round: change.round };
    this.changed();
    try {
      await this.inOrder(() => this.revert(change, voters));
    } catch (err) {
      console.error('[vote] could not remove a feature:', err);
    } finally {
      this.removing = null;
      this.changed();
      this.applyMap();
      this.emit('removed');
    }
  }

  async revert(change, voters) {
    const { store, clients, game } = this;
    const feature = `Round ${change.round}'s feature`;
    const refuse = (reason, explanation) => {
      change.revertFailed = reason;
      store.save();
      clients.toast(`${feature} can't be removed: ${explanation}.`, 'error');
    };

    if (!(await liveHas(change.sha))) {
      if (!change.rolledBack) change.reverted = true;
      return store.save();
    }
    clients.toast(`Vote passed. Removing round ${change.round}'s feature: “${change.prompt}”`);

    let before;
    try {
      before = await revertCommit(change.sha, `Revert round ${change.round} (${change.requester}): voted out by players`);
    } catch (err) {
      return refuse(err.message, err.message);
    }
    const { ok, errors } = await validate(paths.live);
    if (!ok) {
      console.error(`[vote] revert of ${change.sha} failed checks:\n${errors.join('\n')}`);
      await rollbackTo(before);
      return refuse('removing it broke the game', "the game doesn't run without it");
    }
    try {
      await game.restart();
    } catch (err) {
      console.error('[vote] restart after revert failed:', err.message);
      await rollbackTo(before);
      refuse('the game server would not start without it', "the game server won't start without it");
      return this.relaunchOrRetry('restore');
    }

    Object.assign(change, { reverted: true, revertedAt: Date.now(), revertVotes: voters });
    delete change.revertFailed;
    store.state.lastDeploy = null;
    this.failures = [];
    store.save();
    clients.toast(`${feature} was voted out (${voters} vote${voters === 1 ? '' : 's'}): “${change.prompt}”`, 'good');
    this.announce('revert');
  }

  // ---------- resetting the game ----------

  async reset() {
    this.resetting = true;
    this.clients.toast('Resetting the game…');
    this.changed();
    try {
      await this.inOrder(() => this.replaceGame());
      this.clients.toast('Brand-new game! The old one is archived.', 'good');
      return true;
    } catch (err) {
      console.error('[reset] failed:', err.message);
      this.clients.toast("The reset didn't work, so the game stays as it was.", 'error');
      return false;
    } finally {
      this.resetting = false;
      this.changed();
      this.applyMap();
    }
  }

  async replaceGame() {
    const { store, game } = this;
    const seed = await seedGame(paths.next);
    const { ok, errors } = await validate(paths.next);
    if (!ok) throw new Error(`the seed game fails its checks:\n${errors.join('\n')}`);
    const archive = await archiveGame(store.state);
    let swapped = false;
    try {
      await game.stop();
      await swapIn();
      swapped = true;
      game.wantedMap = '';
      await game.start();
    } catch (err) {
      await game.stop();
      if (swapped) await swapBack();
      game.wantedMap = store.state.map;
      await this.relaunchOrRetry('restart');
      await deleteArchive(archive);
      throw err;
    }
    store.reset(seed);
    this.failures = [];
    this.emit('reset');
    this.announce('reset');
    await dropPrevious()
      .then(clearGameLogs)
      .then(() => game.openLog())
      .catch((err) => console.error('[reset] cleanup failed:', err.message));
  }
}
