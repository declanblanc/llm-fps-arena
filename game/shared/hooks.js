export class Hooks {
  constructor(onError) {
    this.onError = onError;
    this.handlers = new Map();
    this.loading = null;
  }

  on(event, run) {
    if (!this.handlers.has(event)) this.handlers.set(event, []);
    this.handlers.get(event).push({ feature: this.loading, run });
  }

  emit(event, ...args) {
    const handlers = this.handlers.get(event);
    if (!handlers) return;
    for (const handler of [...handlers]) {
      try {
        handler.run(...args);
      } catch (err) {
        handlers.splice(handlers.indexOf(handler), 1);
        this.onError(err, `${handler.feature ?? 'unknown feature'}, on "${event}"`);
      }
    }
  }

  async load(names, importFeature, host) {
    const modules = await Promise.allSettled(names.map((name) => importFeature(name)));
    modules.forEach(({ value, reason }, i) => {
      this.loading = names[i];
      try {
        if (reason) throw reason;
        value.default(host);
      } catch (err) {
        this.onError(err, `${names[i]}, while loading`);
      }
      this.loading = null;
    });
  }
}
