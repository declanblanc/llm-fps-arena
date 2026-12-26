import { once } from 'node:events';
import net from 'node:net';

export async function freePort() {
  const probe = net.createServer().listen(0, '127.0.0.1');
  await once(probe, 'listening');
  const { port } = probe.address();
  probe.close();
  await once(probe, 'close');
  return port;
}

// Fails if something (usually another copy of the arena) already holds the port.
export function assertPortFree(port, host) {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', (err) => reject(err.code === 'EADDRINUSE' ? new Error(`Port ${port} is already in use. Is the arena already running?`) : err));
    probe.listen(port, host, () => probe.close(resolve));
  });
}
