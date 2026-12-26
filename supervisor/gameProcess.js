// Runs the (AI-editable) game server from runtime/live as a child process with IPC.

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';
import { CappedLog } from './log.js';
import { forkGame } from './sandbox.js';

const MAX_LOG_BYTES = 5 * 1024 * 1024;

// The maps a game server announces in its `ready` message. That code is AI-editable, so take nothing for granted.
export function readMaps(msg) {
  if (!Array.isArray(msg.maps)) return [];
  return msg.maps
    .filter((m) => m && typeof m.id === 'string' && m.id)
    .slice(0, 12)
    .map((m) => ({ id: m.id.slice(0, 40), name: String(m.name || m.id).slice(0, 40), about: String(m.about || '').slice(0, 80) }));
}

export class GameProcess extends EventEmitter {
  constructor() {
    super();
    this.child = null;
    this.ready = false;
    this.output = '';
    this.stopping = false;
    this.closed = false;
    this.phase = 'lobby';
    this.round = 0;
    this.wantedMap = ''; // map id to start with; the game falls back to its default if it doesn't know it
    this.map = null; // map id it's actually running
    this.maps = []; // [{ id, name, about }]; empty if this version of the game can't switch maps
    this.openLog();
  }

  // Call again after the log file has been removed, to start a new one.
  openLog() {
    const { logs } = config.paths;
    fs.mkdirSync(logs, { recursive: true });
    this.log = new CappedLog(path.join(logs, 'game.log'), path.join(logs, 'game.old.log'), MAX_LOG_BYTES);
  }

  start() {
    if (this.child) return Promise.reject(new Error('The game server is already running'));
    return new Promise((resolve, reject) => {
      this.output = '';
      this.ready = false;
      this.stopping = false;
      const child = forkGame(config.paths.live, { port: config.gamePort, map: this.wantedMap });
      this.child = child;
      const onData = (d) => {
        const text = d.toString();
        this.output = (this.output + text).slice(-8000);
        this.log.write(text);
        process.stdout.write(text.replace(/^(?=.)/gm, '  | '));
      };
      child.stdout.on('data', onData);
      child.stderr.on('data', onData);

      const timeout = setTimeout(() => {
        if (!this.ready) {
          child.kill('SIGKILL');
          reject(new Error(`Game server did not become ready in 15s.\n${this.output.slice(-2000)}`));
        }
      }, 15000);

      child.on('message', (msg) => {
        if (msg?.type === 'ready' && !this.ready) {
          this.ready = true;
          this.maps = readMaps(msg);
          this.map = this.maps.some((m) => m.id === msg.map) ? msg.map : null;
          clearTimeout(timeout);
          this.sendPhase();
          resolve();
        }
        this.emit('message', msg);
      });
      child.on('exit', (code, signal) => {
        clearTimeout(timeout);
        const wasReady = this.ready;
        this.ready = false;
        if (this.child === child) this.child = null;
        if (this.closed) return;
        if (!wasReady) {
          reject(new Error(`Game server exited during startup (${code ?? signal}).\n${this.output.slice(-2000)}`));
        } else if (!this.stopping) {
          this.emit('crash', { code: code ?? signal, output: this.output.slice(-2000) });
        }
      });
    });
  }

  stop() {
    const child = this.child;
    if (!child) return Promise.resolve();
    this.stopping = true;
    return new Promise((resolve) => {
      const kill = setTimeout(() => child.kill('SIGKILL'), 3000);
      child.once('exit', () => {
        clearTimeout(kill);
        resolve();
      });
      child.kill('SIGTERM');
    });
  }

  async restart() {
    await this.stop();
    await this.start();
  }

  close() {
    this.closed = true;
    return this.stop();
  }

  setPhase(phase, round) {
    Object.assign(this, { phase, round });
    this.sendPhase();
  }

  sendPhase() {
    if (this.ready && this.child?.connected) this.child.send({ type: 'phase', phase: this.phase, round: this.round });
  }
}
