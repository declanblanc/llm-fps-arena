import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { config } from './config.js';

const file = config.paths.state;
const MAX_CHANGELOG = 200;

const byName = (entries = {}) => Object.assign(Object.create(null), entries);
const freshState = (seed = null) => ({ round: 0, changelog: [], promptCounts: byName(), leaderboard: byName(), queue: [], map: '', seed, lastDeploy: null });

export class Store {
  constructor() {
    this.state = freshState();
    this.saveQueued = false;
  }

  load() {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      this.state = { ...freshState(), ...saved, promptCounts: byName(saved.promptCounts), leaderboard: byName(saved.leaderboard) };
      delete this.state.aiPausedUntil;
    } catch {
      this.state = freshState();
    }
  }

  reset(seed) {
    this.state = freshState(seed);
    this.save();
  }

  save() {
    if (this.saveQueued) return;
    this.saveQueued = true;
    setTimeout(async () => {
      this.saveQueued = false;
      const tmp = `${file}.tmp`;
      try {
        await fsp.writeFile(tmp, JSON.stringify(this.state, null, 2));
        await fsp.rename(tmp, file);
      } catch (err) {
        console.error('[state] could not save:', err.message);
      }
    }, 200);
  }

  addChange(entry) {
    const change = { at: Date.now(), ...entry };
    this.state.changelog.push(change);
    if (this.state.changelog.length > MAX_CHANGELOG) this.state.changelog.shift();
    this.save();
    return change;
  }

  shippedChange(sha) {
    return this.state.changelog.find((c) => c.sha === sha && c.ok && !c.rolledBack && !c.reverted);
  }

  addScores(scores) {
    scores.forEach((s, i) => {
      const row = (this.state.leaderboard[s.name] ||= { kills: 0, deaths: 0, wins: 0 });
      row.kills += s.kills;
      row.deaths += s.deaths;
      if (i === 0 && s.kills > 0) row.wins++;
    });
    this.save();
  }

  topPlayers(count = 10) {
    return Object.entries(this.state.leaderboard)
      .map(([name, s]) => ({ name, ...s }))
      .sort((a, b) => b.kills - a.kills)
      .slice(0, count);
  }
}
