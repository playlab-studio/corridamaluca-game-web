// ONLINE_ENABLED: sem a flag o servidor só entrega o jogo (solo) e recusa o WebSocket;
// com "true" o /config.json avisa o cliente pra mostrar as salas.
// Uso: npm test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { WebSocket } from 'ws';

const freePort = () => new Promise((ok) => { const s = createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });

async function boot(online) {
  const port = await freePort();
  const env = { ...process.env, PORT: String(port), NODE_ENV: 'production', SIM_LAG_MS: '0', SIM_JITTER_MS: '0', SIM_STALL_MS: '0' };
  delete env.ONLINE_ENABLED;
  if (online !== undefined) env.ONLINE_ENABLED = online;
  const srv = spawn(process.execPath, ['server.js'], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ok, fail) => {
    srv.stdout.on('data', (d) => String(d).includes('localhost') && ok());
    srv.once('exit', (c) => fail(new Error('server saiu com ' + c)));
  });
  return { srv, base: `127.0.0.1:${port}` };
}
const wsOpens = (base) => new Promise((ok) => {
  const ws = new WebSocket(`ws://${base}/ws`);
  ws.once('open', () => { ws.close(); ok(true); });
  ws.once('error', () => ok(false));
});

for (const [label, val] of [['sem a variável', undefined], ['ONLINE_ENABLED=false', 'false'], ['ONLINE_ENABLED=sim', 'sim']]) {
  test(`${label}: online desligado (config, healthz e WS recusado)`, async (t) => {
    const { srv, base } = await boot(val);
    t.after(() => srv.kill('SIGTERM'));
    assert.deepEqual(await (await fetch(`http://${base}/config.json`)).json(), { online: false });
    assert.equal((await (await fetch(`http://${base}/healthz`)).json()).online, false);
    assert.equal((await fetch(`http://${base}/`)).status, 200, 'o jogo solo continua sendo servido');
    assert.equal(await wsOpens(base), false, 'WebSocket devia ser recusado');
  });
}

for (const val of ['true', 'TRUE', '1']) {
  test(`ONLINE_ENABLED=${val}: online ligado`, async (t) => {
    const { srv, base } = await boot(val);
    t.after(() => srv.kill('SIGTERM'));
    const r = await fetch(`http://${base}/config.json`);
    assert.equal(r.headers.get('access-control-allow-origin'), '*');
    assert.deepEqual(await r.json(), { online: true });
    assert.equal(await wsOpens(base), true);
  });
}
