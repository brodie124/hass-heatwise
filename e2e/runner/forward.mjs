// Publishes the HA container on localhost:<HW_E2E_PORT> INSIDE the Playwright runner container, so the
// app origin (http://localhost:<port>) is identical to a native run: HA's OAuth client id is
// <origin>/heatwise/ and service workers need a secure context (localhost counts as one).
// Plain TCP pipe, no dependencies. Both loopback families are bound (Chromium resolves localhost to either).
import net from 'node:net';

const port = Number(process.env.HW_E2E_PORT);
const target = process.env.HW_E2E_HA_TARGET ?? 'ha:8123';
const [host, targetPort] = [target.split(':')[0], Number(target.split(':')[1] ?? 8123)];

if (!Number.isInteger(port)) {
  console.error('forward.mjs: HW_E2E_PORT is not set');
  process.exit(1);
}

function serve(bindHost) {
  const server = net.createServer((client) => {
    const upstream = net.connect(targetPort, host);
    client.pipe(upstream).pipe(client);
    const close = () => {
      client.destroy();
      upstream.destroy();
    };
    client.on('error', close);
    upstream.on('error', close);
    client.on('close', close);
    upstream.on('close', close);
  });
  server.on('error', (e) => {
    if (bindHost === '::1') return; // IPv6 loopback may be unavailable
    console.error(`forward.mjs: ${e.message}`);
    process.exit(1);
  });
  server.listen(port, bindHost);
}

serve('127.0.0.1');
serve('::1');
