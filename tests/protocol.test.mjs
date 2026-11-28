// Testes do protocolo WebSocket do server.js (salas, host, anti-spoof, validação).
// Sobe o servidor de verdade numa porta livre e conversa com ele como os clientes fariam.
// Uso: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { WebSocket } from 'ws';

let srv, base;

const freePort = () => new Promise((ok) => { const s = createServer().listen(0, () => { const p = s.address().port; s.close(() => ok(p)); }); });

before(async () => {
  const port = await freePort();
  base = `127.0.0.1:${port}`;
  srv = spawn(process.execPath, ['server.js'], { env: { ...process.env, PORT: String(port), NODE_ENV: 'production', ONLINE_ENABLED: 'true', SIM_LAG_MS: '0', SIM_JITTER_MS: '0', SIM_STALL_MS: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((ok, fail) => {
    srv.stdout.on('data', (d) => String(d).includes('localhost') && ok());
    srv.once('exit', (c) => fail(new Error('server saiu com ' + c)));
  });
});
after(() => srv?.kill('SIGTERM'));

// cliente com caixa de entrada: next(tipo) espera a próxima mensagem daquele tipo
function client() {
  const ws = new WebSocket(`ws://${base}/ws`);
  const inbox = [], waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    const i = waiters.findIndex((w) => w.t === m.t);
    if (i >= 0) waiters.splice(i, 1)[0].ok(m); else inbox.push(m);
  });
  const c = {
    ws,
    open: () => new Promise((ok) => ws.once('open', ok)),
    send: (m) => ws.send(JSON.stringify(m)),
    next: (t, ms = 1500) => {
      const i = inbox.findIndex((m) => m.t === t);
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
      return new Promise((ok, fail) => {
        const w = { t, ok: (m) => { clearTimeout(to); ok(m); } };
        const to = setTimeout(() => { waiters.splice(waiters.indexOf(w), 1); fail(new Error(`timeout esperando "${t}"`)); }, ms);
        waiters.push(w);
      });
    },
    none: async (t, ms = 300) => { await new Promise((r) => setTimeout(r, ms)); assert.ok(!inbox.some((m) => m.t === t), `não devia receber "${t}"`); },
    drain: () => { inbox.length = 0; },
    close: () => ws.close(),
  };
  return c;
}
async function room() {
  const a = client(), b = client();
  await Promise.all([a.open(), b.open()]);
  a.send({ t: 'create', name: 'Ana' });
  const { code } = await a.next('joined');
  b.send({ t: 'join', code: code.toLowerCase(), name: 'Bia' });
  await b.next('joined');
  // espera os dois verem a sala com 2 jogadores antes de limpar a caixa (evita corrida)
  for (const c of [a, b]) while ((await c.next('room')).players.length < 2);
  a.drain(); b.drain();
  return { a, b, code };
}

test('/healthz responde', async () => {
  const r = await fetch(`http://${base}/healthz`);
  assert.equal(r.status, 200);
  assert.equal((await r.json()).ok, true);
});

test('só serve arquivos da whitelist', async () => {
  assert.equal((await fetch(`http://${base}/server.js`)).status, 404);
  assert.equal((await fetch(`http://${base}/package.json`)).status, 404);
  assert.equal((await fetch(`http://${base}/karts.js`)).status, 200);
  const r = await fetch(`http://${base}/game.js`);
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
});

test('ping devolve pong com o carimbo do cliente', async () => {
  const c = client(); await c.open();
  c.send({ t: 'ping', c: 123.5 });
  const m = await c.next('pong');
  assert.equal(m.c, 123.5);
  assert.ok(Math.abs(m.s - Date.now()) < 1000);
  c.close();
});

test('criar e entrar por código (sem diferenciar maiúsculas)', async () => {
  const { a, b, code } = await room();
  assert.match(code, /^[A-HJ-NP-Z]{4}$/);
  a.send({ t: 'opts', o: { track: 'gelo', cc: 200, bots: true } });
  const info = await b.next('room');
  assert.deepEqual(info.players.map((p) => p.name), ['Ana', 'Bia']);
  assert.equal(info.host, 0);
  a.close(); b.close();
});

test('sala inexistente devolve erro', async () => {
  const c = client(); await c.open();
  c.send({ t: 'join', code: 'ZZZZ', name: 'x' });
  assert.equal((await c.next('err')).m, 'Sala não encontrada.');
  c.close();
});

test('nome é sanitizado (sem <>, controle, máx 16)', async () => {
  const c = client(); await c.open();
  c.send({ t: 'create', name: '<img src=x>\u0007' + 'a'.repeat(40) });
  const info = await c.next('room');
  const n = info.players[0].name;
  assert.ok(!/[<>\u0000-\u001f]/.test(n));
  assert.ok(n.length <= 16);
  c.close();
});

test('opts/start só pelo host; valores inválidos caem no padrão', async () => {
  const { a, b } = await room();
  b.send({ t: 'opts', o: { track: 'gelo', cc: 200, bots: true } });
  await b.none('room');
  a.send({ t: 'opts', o: { track: '../../etc', cc: 9999, bots: 1 } });
  const { opts } = await b.next('room');
  assert.deepEqual(opts, { track: 'nuvens', cc: 150, bots: true });
  b.send({ t: 'start', cfg: { cc: 150, track: 'nuvens' } });
  await a.none('start');
  a.send({ t: 'start', cfg: { cc: 200, track: 'aurora', grid: [1, 0, 99], bots: { 5: 0.9, 0: 1 } } });
  const s = await b.next('start');
  assert.equal(s.cfg.track, 'aurora');
  assert.deepEqual(Object.keys(s.cfg.bots), ['5']); // id 0 é humano: não pode virar bot
  assert.deepEqual(s.cfg.grid, [1, 0, 5]);          // 99 removido, bot 5 acrescentado
  assert.ok(s.at > Date.now());
  a.close(); b.close();
});

test('anti-spoof: cliente só publica o próprio kart (host: + bots)', async () => {
  const { a, b } = await room();
  a.send({ t: 'start', cfg: { cc: 150, track: 'nuvens', bots: { 4: 0.9 } } });
  await b.next('start'); b.drain(); a.drain();
  b.send({ t: 'st', k: [[0, 1, 2, 3]] });           // Bia (id 1) tentando mover a Ana
  await a.none('st');
  b.send({ t: 'st', k: [[4, 1, 2, 3]] });           // Bia não é host: não move bot
  await a.none('st');
  b.send({ t: 'st', k: [[1, 10, 0, 0]] });
  assert.deepEqual((await a.next('st')).k, [[1, 10, 0, 0]]);
  a.send({ t: 'st', k: [[0, 5, 0, 0], [4, 7, 0, 0]] }); // host pode mandar bot
  assert.equal((await b.next('st')).k.length, 2);
  a.close(); b.close();
});

test('ev: só repassa evento válido, do próprio remetente (host: + bots), e limpo', async () => {
  const { a, b } = await room();
  a.send({ t: 'start', cfg: { cc: 150, track: 'nuvens', bots: { 4: 0.9 } } });
  await b.next('start'); b.drain(); a.drain();
  const orb = { k: 'orb', id: '1.1', o: 1, s: 10, d: 0, psi: 0, v: 90, ts: 1000 };
  const bad = [
    { ...orb, o: 0 },                       // orbe em nome da Ana
    { ...orb, o: 4 },                       // Bia não é host: não solta orbe de bot
    { ...orb, ts: 'x' },                    // ts não numérico (viraria NaN e orbe eterno)
    { ...orb, v: Infinity },
    { ...orb, id: { x: 1 } },
    { k: 'oil', id: '1.2', o: 0, s: 1, d: 0 },
    { k: 'hit', v: 0, by: 1, c: 'orbe' },   // só a vítima decide o acerto
    { k: 'hit', v: 1, by: 9, c: 'orbe' },
    { k: 'hit', v: 1, by: 0, c: '<b>' },
    { k: 'box', i: -1 }, { k: 'box', i: 1.5 },
    { k: 'pop', pid: 1, hid: '0.1' },
    { k: '__proto__' }, { k: 'nada' },
  ];
  for (const e of bad) b.send({ t: 'ev', e });
  await a.none('ev');
  b.send({ t: 'ev', e: { ...orb, extra: 'lixo' } });
  const m = await a.next('ev');
  assert.equal(m.from, 1);
  assert.deepEqual(m.e, orb);                // sem campo extra
  b.send({ t: 'ev', e: { k: 'hit', v: 1, by: 0, c: 'oleo', hid: '0.3' } });
  assert.deepEqual((await a.next('ev')).e, { k: 'hit', v: 1, by: 0, c: 'oleo', hid: '0.3' });
  a.send({ t: 'ev', e: { k: 'hit', v: 4, by: 1, c: 'orbe', pid: '1.1' } }); // host decide pelo bot
  assert.equal((await b.next('ev')).e.v, 4);
  a.send({ t: 'ev', e: { k: 'oil', id: '0.5', o: 4, s: 3, d: 1 } });
  assert.equal((await b.next('ev')).e.o, 4);
  a.close(); b.close();
});

test('host sai: host migra para quem ficou', async () => {
  const { a, b } = await room();
  a.close();
  const info = await b.next('room');
  assert.equal(info.host, 1);
  assert.equal(info.players.length, 1);
  b.close();
});

test('rate limit descarta excesso de mensagens', async () => {
  const c = client(); await c.open();
  for (let i = 0; i < 260; i++) c.send({ t: 'ping', c: i });
  await new Promise((r) => setTimeout(r, 400));
  let n = 0;
  try { for (;;) { await c.next('pong', 50); n++; } } catch {}
  assert.ok(n <= 200 && n > 0, `recebeu ${n} pongs`);
  c.close();
});

test('kart: cada um escolhe o próprio, valor inválido é ignorado e vai no cfg da largada', async () => {
  const a = client(), b = client();
  await Promise.all([a.open(), b.open()]);
  a.send({ t: 'create', name: 'Ana', kart: 'raio' });
  const { code } = await a.next('joined');
  b.send({ t: 'join', code, name: 'Bia', kart: '<img src=x>' }); // formato inválido: fica sem kart (cliente usa o padrão)
  await b.next('joined');
  let info;
  do info = await a.next('room'); while (info.players.length < 2);
  assert.deepEqual(info.players.map((p) => p.kart), ['raio', '']);
  b.drain(); a.drain();
  // trocas em sequência viram um aviso só, com o último valor
  b.send({ t: 'kart', k: 'buggy' }); b.send({ t: 'kart', k: 'formula' }); b.send({ t: 'kart', k: 'hotrod' });
  info = await a.next('room');
  assert.deepEqual(info.players.map((p) => p.kart), ['raio', 'hotrod']);
  await a.none('room', 300);
  b.send({ t: 'kart', k: 'buggy', id: 0 });          // tentando trocar o kart da Ana: só muda o da própria Bia
  info = await a.next('room');
  assert.deepEqual(info.players.map((p) => p.kart), ['raio', 'buggy']);
  b.send({ t: 'kart', k: '__proto__' });             // passa no formato, é só um valor (o cliente cai no padrão)
  info = await a.next('room');
  assert.equal(info.players[1].kart, '__proto__');
  b.send({ t: 'kart', k: 'hotrod' });
  await a.next('room');
  b.send({ t: 'kart', k: 42 });                     // tipo errado: ignorado
  b.send({ t: 'kart', k: 'x'.repeat(40) });         // grande demais: ignorado
  await a.none('room', 300);
  a.send({ t: 'start', cfg: { cc: 150, track: 'nuvens', karts: { 1: 'formula' } } }); // host não escolhe o kart dos outros
  const s = await b.next('start');
  assert.deepEqual(s.cfg.karts, { 0: 'raio', 1: 'hotrod' });
  a.close(); b.close();
});

test('cor: uma por jogador, a ocupada fica bloqueada e os bots ficam com as que sobram', async () => {
  const a = client(), b = client(), c = client();
  await Promise.all([a.open(), b.open(), c.open()]);
  a.send({ t: 'create', name: 'Ana', color: 3 });
  const { code } = await a.next('joined');
  b.send({ t: 'join', code, name: 'Bia', color: 3 });  // já é da Ana: ganha a primeira livre
  await b.next('joined');
  c.send({ t: 'join', code, name: 'Cau', color: 99 }); // inválida: primeira livre
  await c.next('joined');
  let info;
  do info = await a.next('room'); while (info.players.length < 3);
  assert.deepEqual(info.players.map((p) => p.color), [3, 0, 1]);
  a.drain(); b.drain(); c.drain();
  b.send({ t: 'color', c: 3 });                        // ocupada pela Ana: ignorado
  b.send({ t: 'color', c: 1.5 });                      // não inteiro: ignorado
  b.send({ t: 'color', c: -1 });
  await a.none('room', 300);
  b.send({ t: 'color', c: 6 });
  info = await a.next('room');
  assert.deepEqual(info.players.map((p) => p.color), [3, 6, 1]);
  a.send({ t: 'color', c: 6 });                        // ocupada pela Bia: ignorado
  for (const bad of ['4', {}, null, true, 4.5, [4], 1e300]) c.send({ t: 'color', c: bad });
  c.send({ t: 'color', c: 2, id: 0 });                  // só muda a cor de quem mandou
  info = await a.next('room');
  assert.deepEqual(info.players.map((p) => p.color), [3, 6, 2]);
  a.drain();
  b.send({ t: 'color', c: 7 }); c.send({ t: 'color', c: 7 }); // disputa por cor livre: só a primeira leva
  await new Promise((r) => setTimeout(r, 400));
  do info = await a.next('room'); while (info.players[1].color !== 7);
  assert.equal(info.players[2].color, 2);
  b.send({ t: 'color', c: 6 });                        // volta pra 6, pro resto do teste
  await a.next('room');
  c.send({ t: 'color', c: 1 });
  await new Promise((r) => setTimeout(r, 400));
  a.drain();
  a.send({ t: 'start', cfg: { cc: 150, track: 'nuvens', bots: { 3: 0.9, 4: 0.9, 5: 0.9, 6: 0.9, 7: 0.9 }, colors: { 0: 6 } } });
  const s = await b.next('start');
  assert.deepEqual(s.cfg.colors, { 0: 3, 1: 6, 2: 1, 3: 0, 4: 2, 5: 4, 6: 5, 7: 7 }); // host não escolhe as cores
  assert.equal(new Set(Object.values(s.cfg.colors)).size, 8);
  a.close(); b.close(); c.close();
});

test('quem entra com a corrida andando não move kart (nem bot com o mesmo id)', async () => {
  const { a, b } = await room();
  a.send({ t: 'start', cfg: { cc: 150, track: 'nuvens', bots: { 2: 0.9 } } });
  await b.next('start');
  const info = await b.next('room');
  const j = client(); await j.open();
  j.send({ t: 'join', code: info.code, name: 'Jo' });
  const jo = await j.next('joined');
  assert.equal(jo.id, 2);                               // herdou o id do bot
  a.drain(); b.drain();
  j.send({ t: 'st', k: [[2, 10, 0, 0]] });
  await b.none('st');
  a.close(); b.close(); j.close();
});
