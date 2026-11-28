// Servidor do Corrida Maluca: serve os arquivos estáticos e faz o relay das salas online.
// Não simula física: cada cliente simula o próprio kart (sem input lag) e o servidor
// apenas repassa estados/eventos para os outros jogadores da sala.
import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, extname } from 'node:path';
import { WebSocketServer } from 'ws';

const PORT = Number(process.env.PORT) || 8000;
const MAX_PLAYERS = 8;
const MAX_MSGS_PER_SEC = 200;
const ROOT = dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- estático
// produção: arquivos em memória; dev: relê a cada request (edita e dá F5)
const DEV = process.env.NODE_ENV !== 'production';
// ONLINE_ENABLED=true libera as salas online (WebSocket em /ws). Sem isso o servidor só entrega o jogo
// e o cliente esconde a parte online do menu (modo solo). Desligado por padrão: abrir o online é opt-in.
const ONLINE = /^(true|1)$/i.test(String(process.env.ONLINE_ENABLED ?? '').trim());
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' };
const FILES = new Map();
for (const f of ['index.html', 'game.js', 'track.js', 'tracks.js', 'karts.js', 'net.js', 'three.min.js']) {
  const file = join(ROOT, f);
  const entry = { file, type: TYPES[extname(f)], cached: readFileSync(file) };
  Object.defineProperty(entry, 'body', { get: () => (DEV ? readFileSync(file) : entry.cached) });
  FILES.set('/' + f, entry);
}
FILES.set('/', FILES.get('/index.html'));

const server = http.createServer((req, res) => {
  const path = (req.url || '/').split('?')[0];
  if (path === '/healthz') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, online: ONLINE, rooms: rooms.size, clients: wss?.clients.size ?? 0 }));
    return;
  }
  // o cliente lê isto no load pra saber se mostra o online. CORS aberto porque o front pode estar em outro
  // host (?server=wss://…); é só um booleano público, sem nada sensível.
  if (path === '/config.json') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'access-control-allow-origin': '*' });
    res.end(req.method === 'HEAD' ? undefined : JSON.stringify({ online: ONLINE }));
    return;
  }
  const f = FILES.get(path);
  if (!f || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'content-type': f.type, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff' });
  res.end(req.method === 'HEAD' ? undefined : f.body);
});

// ---------------------------------------------------------------- salas
const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function newCode() {
  let c;
  do { c = Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join(''); } while (rooms.has(c));
  return c;
}
const TRACK_ID = /^[a-z0-9_-]{1,24}$/;
// modelo do kart: só o formato é validado aqui; id desconhecido vira o modelo padrão no cliente
const cleanKart = (k) => (typeof k === 'string' && TRACK_ID.test(k) ? k : '');
const COLORS = MAX_PLAYERS; // cores do ROSTER no cliente (8): cada jogador da sala tem uma só dele, então nunca falta
const colorFree = (room, c, except) => { for (const p of room.players.values()) if (p !== except && p.color === c) return false; return true; };
const cleanName = (n, id) => String(n ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').trim().slice(0, 16) || `Piloto ${id + 1}`;

// SIM_LAG_MS=50 simula 50ms a mais em cada envio (±10%), pra testar o netcode sem internet ruim de verdade
// SIM_JITTER_MS=40 soma de 0 a 40ms aleatórios por mensagem; SIM_STALL_MS=200 trava a conexão por 200ms de vez em
// quando (em média 1 a cada 3s por conexão), como o Wi-Fi em economia de energia ou uma retransmissão.
// A entrega é em ordem (como no TCP): fila FIFO por conexão com um único timer, então o que atrasa segura
// as mensagens de trás e tudo chega em rajada. Só a perna servidor→cliente atrasa (ferramenta de dev).
const SIM_LAG = Number(process.env.SIM_LAG_MS) || 0;
const SIM_JITTER = Number(process.env.SIM_JITTER_MS) || 0;
const SIM_STALL = Number(process.env.SIM_STALL_MS) || 0;
const SIM = SIM_LAG > 0 || SIM_JITTER > 0 || SIM_STALL > 0;
const rawSend = (c, data) => { if (c.ws.readyState === 1) c.ws.send(data); };
function simDrain(c) {
  c.simTimer = null;
  const now = Date.now();
  while (c.simQ.length && c.simQ[0].at <= now) rawSend(c, c.simQ.shift().data);
  if (c.simQ.length) c.simTimer = setTimeout(simDrain, c.simQ[0].at - now, c);
}
const send = (c, obj) => {
  const data = typeof obj === 'string' ? obj : JSON.stringify(obj);
  if (!SIM) { rawSend(c, data); return; }
  if (c.ws.readyState !== 1) return;
  const now = Date.now();
  let at = now + SIM_LAG * (0.9 + Math.random() * 0.2) + Math.random() * SIM_JITTER;
  if (SIM_STALL > 0) {
    if (!c.simStallAt) c.simStallAt = now + Math.random() * 6000;
    if (now >= c.simStallAt) { at += SIM_STALL; c.simStallAt = now + 1500 + Math.random() * 3000; }
  }
  const q = c.simQ || (c.simQ = []);
  if (q.length && at < q[q.length - 1].at) at = q[q.length - 1].at; // nunca passa na frente
  q.push({ at, data });
  if (!c.simTimer) c.simTimer = setTimeout(simDrain, at - now, c);
};
const simStop = (c) => { clearTimeout(c.simTimer); c.simTimer = null; if (c.simQ) c.simQ.length = 0; };

// eventos de jogo (item, acerto, caixa): repassa só uma cópia limpa, com tipo, faixa e autoria conferidos.
// Dono do orbe/óleo e vítima do acerto têm de ser o próprio remetente (ou um bot, se ele for o host).
const OBJ_ID = /^[0-7]\.\d{1,9}$/;
const num = (x, lim) => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= lim;
const kartIdx = (x) => Number.isInteger(x) && x >= 0 && x < MAX_PLAYERS;
const mine = (room, c, id) => id === c.id || (room.host === c.id && room.botIds.has(id));
const objId = (x) => typeof x === 'string' && OBJ_ID.test(x);
function cleanEv(room, c, e) {
  switch (e.k) {
    case 'orb':
      if (!mine(room, c, e.o) || !objId(e.id) || !num(e.s, 1e5) || !num(e.d, 50) || !num(e.psi, 7) || !num(e.v, 500) || !num(e.ts, 1e14)) return null;
      return { k: 'orb', id: e.id, o: e.o, s: e.s, d: e.d, psi: e.psi, v: e.v, ts: e.ts };
    case 'oil':
      if (!mine(room, c, e.o) || !objId(e.id) || !num(e.s, 1e5) || !num(e.d, 50)) return null;
      return { k: 'oil', id: e.id, o: e.o, s: e.s, d: e.d };
    case 'box':
      if (!Number.isInteger(e.i) || e.i < 0 || e.i > 255) return null;
      return { k: 'box', i: e.i };
    case 'pop':
      if (!objId(e.pid) || !objId(e.hid)) return null;
      return { k: 'pop', pid: e.pid, hid: e.hid };
    case 'hit': {
      if (!mine(room, c, e.v) || !kartIdx(e.by) || (e.c !== 'orbe' && e.c !== 'oleo')) return null;
      const out = { k: 'hit', v: e.v, by: e.by, c: e.c };
      if (e.pid !== undefined) { if (!objId(e.pid)) return null; out.pid = e.pid; }
      if (e.hid !== undefined) { if (!objId(e.hid)) return null; out.hid = e.hid; }
      return out;
    }
    default: return null;
  }
}
function broadcast(room, obj, except) {
  const data = typeof obj === 'string' ? obj : JSON.stringify(obj);
  for (const c of room.players.values()) if (c !== except) send(c, data);
}
function roomInfo(room) {
  return { t: 'room', code: room.code, host: room.host, racing: room.racing, opts: room.opts, players: [...room.players.values()].map((c) => ({ id: c.id, name: c.name, kart: c.kart, color: c.color })) };
}
function checkRaceEnd(room) {
  if (!room.racing) return;
  for (const id of room.humans) if (room.players.has(id) && !room.finished.has(id)) return;
  room.racing = false;
}

function joinRoom(c, room, name, kart, color) {
  let id = 0;
  while (room.players.has(id)) id++;
  c.id = id; c.name = cleanName(name, id); c.room = room; c.kart = cleanKart(kart);
  // cor pedida se estiver livre; senão a primeira livre (sala tem no máx. 8 = nº de cores, então sempre sobra uma)
  c.color = Number.isInteger(color) && color >= 0 && color < COLORS && colorFree(room, color, c) ? color : -1;
  for (let k = 0; c.color < 0 && k < COLORS; k++) if (colorFree(room, k, c)) c.color = k;
  room.players.set(id, c);
  if (room.host < 0) room.host = id;
  send(c, { t: 'joined', id, code: room.code });
  broadcast(room, roomInfo(room));
}
function leaveRoom(c) {
  const room = c.room;
  clearTimeout(c.kartTimer); c.kartTimer = null; // aviso de troca de kart pendente é desta sala
  if (!room) return;
  room.players.delete(c.id);
  c.room = null;
  if (room.players.size === 0) { rooms.delete(room.code); return; }
  if (room.host === c.id) room.host = room.players.keys().next().value;
  checkRaceEnd(room);
  broadcast(room, roomInfo(room));
}

// trocas de kart/cor em sequência viram um único aviso para a sala (no máximo ~7/s),
// pra ninguém usar isso para inundar os outros com mensagens 'room'
function roomInfoSoon(c) {
  if (c.room && !c.kartTimer) c.kartTimer = setTimeout(() => { c.kartTimer = null; if (c.room) broadcast(c.room, roomInfo(c.room)); }, 150);
}

function handle(c, m) {
  const room = c.room;
  switch (m.t) {
    case 'ping': send(c, { t: 'pong', c: m.c, s: Date.now() }); return;
    case 'create': {
      leaveRoom(c);
      const r = { code: newCode(), host: -1, opts: null, players: new Map(), racing: false, humans: new Set(), finished: new Set(), botIds: new Set() };
      rooms.set(r.code, r);
      joinRoom(c, r, m.name, m.kart, m.color);
      return;
    }
    case 'join': {
      const r = rooms.get(String(m.code || '').toUpperCase().trim());
      if (!r) { send(c, { t: 'err', m: 'Sala não encontrada.' }); return; }
      if (r.players.size >= MAX_PLAYERS) { send(c, { t: 'err', m: 'Sala cheia (máx. 8).' }); return; }
      leaveRoom(c);
      joinRoom(c, r, m.name, m.kart, m.color);
      return;
    }
    case 'leave': leaveRoom(c); return;
    case 'kart': {
      // cada um só troca o próprio kart.
      const k = cleanKart(m.k);
      if (!k || k === c.kart) return;
      c.kart = k;
      roomInfoSoon(c);
      return;
    }
    case 'color': {
      // cor só troca se ninguém da sala estiver com ela (quem pediu primeiro leva)
      const k = m.c;
      if (!room || !Number.isInteger(k) || k < 0 || k >= COLORS || k === c.color || !colorFree(room, k, c)) return;
      c.color = k;
      roomInfoSoon(c);
      return;
    }
    case 'opts': {
      // host escolheu pista/cilindrada/bots: todo mundo no lobby vê
      if (!room || room.host !== c.id || !m.o || typeof m.o !== 'object') return;
      room.opts = {
        track: TRACK_ID.test(m.o.track) ? m.o.track : 'nuvens',
        cc: [100, 150, 200].includes(m.o.cc) ? m.o.cc : 150,
        bots: !!m.o.bots,
      };
      broadcast(room, roomInfo(room));
      return;
    }
    case 'start': {
      if (!room || room.host !== c.id || !m.cfg) return;
      const humans = [...room.players.keys()];
      const bots = {};
      if (m.cfg.bots && typeof m.cfg.bots === 'object') {
        for (const [k, v] of Object.entries(m.cfg.bots)) {
          const id = Number(k);
          if (Number.isInteger(id) && id >= 0 && id < MAX_PLAYERS && !room.players.has(id)) bots[id] = Number(v) || 0.95;
        }
      }
      const ids = new Set([...humans, ...Object.keys(bots).map(Number)]);
      const grid = Array.isArray(m.cfg.grid) ? m.cfg.grid.filter((id) => ids.has(id)) : [];
      for (const id of ids) if (!grid.includes(id)) grid.push(id);
      const names = {}, karts = {}, colors = {}, used = new Set();
      for (const p of room.players.values()) { names[p.id] = p.name; colors[p.id] = p.color; used.add(p.color); if (p.kart) karts[p.id] = p.kart; }
      // bots ficam com as cores que nenhum humano pegou
      let free = 0;
      for (const id of Object.keys(bots).map(Number).sort((a, b) => a - b)) {
        while (used.has(free)) free++;
        colors[id] = free; used.add(free);
      }
      room.racing = true;
      room.humans = new Set(humans);
      room.finished = new Set();
      room.botIds = new Set(Object.keys(bots).map(Number));
      const cc = [100, 150, 200].includes(m.cfg.cc) ? m.cfg.cc : 150;
      const track = TRACK_ID.test(m.cfg.track) ? m.cfg.track : 'nuvens';
      broadcast(room, { t: 'start', at: Date.now() + 4200, cfg: { cc, track, grid, bots, names, karts, colors } });
      broadcast(room, roomInfo(room));
      return;
    }
    case 'st': {
      // estado dos karts simulados por este cliente: só o próprio e (se for o host) os bots
      if (!room || !Array.isArray(m.k)) return;
      // quem entrou com a corrida andando não corre: pode ter herdado o id de um bot e não pode movê-lo
      if (room.racing && !room.humans.has(c.id)) return;
      for (const e of m.k) {
        if (!Array.isArray(e)) return;
        const id = e[0];
        if (id !== c.id && !(room.host === c.id && room.botIds.has(id))) return;
      }
      broadcast(room, c.lastRaw, c);
      return;
    }
    case 'ev': {
      if (!room || !m.e || typeof m.e !== 'object') return;
      const e = cleanEv(room, c, m.e);
      if (e) broadcast(room, { t: 'ev', from: c.id, e }, c);
      return;
    }
    case 'fin': {
      if (!room) return;
      room.finished.add(c.id);
      checkRaceEnd(room);
      if (!room.racing) broadcast(room, roomInfo(room));
      return;
    }
  }
}

// online desligado: nem cria o WebSocketServer, e qualquer upgrade é recusado na hora
const wss = ONLINE ? new WebSocketServer({ server, path: '/ws', maxPayload: 16 * 1024, perMessageDeflate: false }) : null;
if (!wss) server.on('upgrade', (req, socket) => { socket.end('HTTP/1.1 403 Forbidden\r\nconnection: close\r\ncontent-length: 0\r\n\r\n'); });
wss?.on('connection', (ws) => {
  ws._socket?.setNoDelay(true); // sem Nagle: pacotes pequenos saem na hora
  const c = { ws, id: -1, name: '', kart: '', color: -1, kartTimer: null, room: null, lastRaw: '', alive: true, win: 0, cnt: 0 };
  ws.on('pong', () => { c.alive = true; });
  ws.on('message', (data, isBinary) => {
    if (isBinary) return;
    const now = Date.now();
    if (now - c.win > 1000) { c.win = now; c.cnt = 0; }
    if (++c.cnt > MAX_MSGS_PER_SEC) return;
    let m;
    try { c.lastRaw = data.toString(); m = JSON.parse(c.lastRaw); } catch { return; }
    if (m && typeof m === 'object') handle(c, m);
  });
  ws.on('close', () => { simStop(c); leaveRoom(c); });
  ws.on('error', () => {});
  c.ws.client = c;
});

// derruba conexões mortas (Wi-Fi caiu, aba fechada sem close)
const hb = wss && setInterval(() => {
  for (const ws of wss.clients) {
    const c = ws.client;
    if (!c) continue;
    if (!c.alive) { ws.terminate(); continue; }
    c.alive = false;
    ws.ping();
  }
}, 10000);

server.listen(PORT, () => console.log(`Corrida Maluca em http://localhost:${PORT} (online ${ONLINE ? 'ligado' : 'desligado: ONLINE_ENABLED=true libera as salas'})`));
function shutdown() {
  clearInterval(hb);
  for (const ws of wss?.clients ?? []) ws.close(1001, 'server shutdown');
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
