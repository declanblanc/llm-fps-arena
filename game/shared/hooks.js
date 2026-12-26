export class Hooks {
  constructor(onError) {
    this.onError = onError;
    this.handlers = new Map();
    this.loading = null;
    this.heldUntilLoaded = [];
  }

  on(event, run) {
    if (!this.handlers.has(event)) this.handlers.set(event, []);
    this.handlers.get(event).push({ feature: this.loading, run, failed: false });
  }

  emit(event, ...args) {
    if (this.loading) {
      this.heldUntilLoaded.push([event, ...args]);
      return;
    }
    const handlers = this.handlers.get(event);
    if (!handlers) return;
    for (const handler of [...handlers]) {
      if (handler.failed) continue;
      try {
        const result = handler.run(...args);
        if (result instanceof Promise) result.catch((err) => this.switchOff(event, handler, err));
      } catch (err) {
        this.switchOff(event, handler, err);
      }
    }
  }

  switchOff(event, handler, err) {
    if (handler.failed) return;
    handler.failed = true;
    const handlers = this.handlers.get(event);
    handlers.splice(handlers.indexOf(handler), 1);
    this.onError(err, `${handler.feature ?? 'unknown feature'}, on "${event}"`);
  }

  after(ms, run) {
    const fail = (err) => this.onError(err, 'delayed action');
    return setTimeout(() => {
      try {
        const result = run();
        if (result instanceof Promise) result.catch(fail);
      } catch (err) {
        fail(err);
      }
    }, ms);
  }

  async load(names, importFeature, host) {
    const modules = await Promise.allSettled(names.map((name) => importFeature(name)));
    modules.forEach(({ value, reason }, i) => {
      const fail = (err) => this.onError(err, `${names[i]}, while loading`);
      this.loading = names[i];
      try {
        if (reason) throw reason;
        const result = value.default(host);
        if (result instanceof Promise) result.catch(fail);
      } catch (err) {
        fail(err);
      }
      this.loading = null;
    });
    for (const held of this.heldUntilLoaded.splice(0)) this.emit(...held);
  }
}
