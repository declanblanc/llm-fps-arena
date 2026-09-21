// Runs the (AI-editable) game server from runtime/live as a child process with IPC.

import { fork } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

export class GameProcess extends EventEmitter {
  constructor() {
    super();
    this.child = null;
    this.ready = false;
    this.output = '';
    this.stopping = false;
    fs.mkdirSync(config.paths.logs, { recursive: true });
    this.logStream = fs.createWriteStream(path.join(config.paths.logs, 'game.log'), { flags: 'a' });
  }

  start() {
    return new Promise((resolve, reject) => {
      const dir = config.paths.live;
      this.output = '';
      this.ready = false;
      this.stopping = false;
      const child = fork(path.join(dir, 'server', 'index.js'), [], {
        cwd: dir,
        env: { ...process.env, GAME_PORT: String(config.gamePort) },
        execArgv: [],
        stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
      });
      this.child = child;
      const onData = (d) => {
        const text = d.toString();
        this.output = (this.output + text).slice(-8000);
        this.logStream.write(text);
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
          clearTimeout(timeout);
          resolve();
        }
        this.emit('message', msg);
      });
      child.on('exit', (code, signal) => {
        clearTimeout(timeout);
        const wasReady = this.ready;
        this.ready = false;
        if (this.child === child) this.child = null;
        if (!wasReady && !this.stopping) {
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

  send(msg) {
    if (this.child?.connected) this.child.send(msg);
  }
}
