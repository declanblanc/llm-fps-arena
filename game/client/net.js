// WebSocket client with server-clock estimation and auto-reconnect.

export class Net {
  constructor(onMessage) {
    this.onMessage = onMessage;
    this.ws = null;
    this.connected = false;
    this.clockOffset = 0;
    this.bestRtt = Infinity;
    this.rtt = 0;
    this.name = 'Player';
    this.session = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    setInterval(() => this.send({ type: 'ping', t: Date.now() }), 2000);
  }

  connect(name) {
    this.name = name;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      this.send({ type: 'hello', name: this.name, session: this.session });
      this.send({ type: 'ping', t: Date.now() });
    };
    ws.onmessage = (ev) => {
      let msg;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      if (msg.type === 'welcome') {
        this.clockOffset = msg.serverTime - Date.now();
        this.bestRtt = Infinity;
      } else if (msg.type === 'pong') {
        const now = Date.now();
        this.rtt = now - msg.t;
        if (this.rtt <= this.bestRtt * 1.2) {
          this.bestRtt = Math.min(this.bestRtt, this.rtt);
          this.clockOffset = msg.serverTime + this.rtt / 2 - now;
        }
      }
      this.onMessage(msg);
    };
    ws.onclose = () => {
      const was = this.connected;
      this.connected = false;
      if (was) this.onMessage({ type: '_disconnected' });
      setTimeout(() => this.connect(this.name), 1500);
    };
  }

  send(msg) {
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(msg));
  }

  serverNow() {
    return Date.now() + this.clockOffset;
  }
}
