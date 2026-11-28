#!/usr/bin/env node
// Valida todas as pistas de tracks.js: schema, fechamento (posição + orientação),
// raio mínimo de curva, auto-colisão (a pista passando por dentro dela mesma), saltos e obstáculos.
// Uso: npm run validate:tracks            (todas)
//      node tools/validate-tracks.mjs aurora gelo   (só algumas)
// Sai com código 1 se alguma pista falhar — pensado para hook do Claude Code e CI.
import './three-node.mjs';

const { buildTrack } = await import('../track.js');
const { TRACKS } = await import('../tracks.js');

const LIMITS = {
  closeWarn: 5,      // m  — erro de fechamento (é distribuído na volta; acima disso só avisa)
  closeMax: 40,      // m  — acima disso a rampa distribuída fica perceptível: falha
  closeAngle: 0.5,   // graus — orientação no fim tem que voltar à da largada
  minRadius: 60,     // m  — abaixo disso a IA e o drift ficam ruins
  clearance: 30,     // m  — distância mínima entre trechos não vizinhos (pista tem 28 m)
  neighbor: 220,     // m  — trechos a menos que isso pela pista são "vizinhos" (não contam)
};
const TRACK_ID = /^[a-z0-9_-]{1,24}$/; // mesma regex do server.js
const CENTERPIECES = new Set(['tower', 'volcano', 'crystal']);
const THEME_KEYS = ['sky', 'sunDir', 'fog', 'fogNear', 'fogFar', 'hemi', 'sun', 'ocean', 'rail', 'centerpiece'];

const only = new Set(process.argv.slice(2));
const ids = new Set();
let failed = 0;

for (const def of TRACKS) {
  if (only.size && !only.has(def.id)) continue;
  const errs = [], warn = [];
  // ---- schema
  if (!TRACK_ID.test(def.id ?? '')) errs.push(`id "${def.id}" inválido (server aceita ${TRACK_ID})`);
  if (ids.has(def.id)) errs.push(`id "${def.id}" duplicado`);
  ids.add(def.id);
  for (const k of ['name', 'icon', 'desc', 'theme', 'segs']) if (def[k] == null) errs.push(`falta campo "${k}"`);
  for (const k of THEME_KEYS) if (def.theme?.[k] == null) errs.push(`theme.${k} ausente`);
  if (def.theme?.centerpiece && !CENTERPIECES.has(def.theme.centerpiece)) errs.push(`theme.centerpiece "${def.theme.centerpiece}" desconhecido`);
  const segs = def.segs ?? [];
  const adj = segs.filter((s) => s.adjust).length;
  if (adj !== 2) errs.push(`precisa de exatamente 2 trechos "adjust" (tem ${adj})`);
  segs.forEach((s, i) => {
    if (s.pitch && s.roll) errs.push(`seg ${i}: pitch e roll no mesmo trecho não comutam — separe em 2 trechos`);
    if (!(s.len > 0)) errs.push(`seg ${i}: len inválido`);
  });
  if (errs.length) { report(def, null, errs, warn); continue; }

  // ---- geometria
  let T;
  try { T = buildTrack(segs); } catch (e) { report(def, null, [e.message], warn); continue; }
  const { N, pos, curv, endQ, closeErr } = T;
  const posErr = Math.hypot(closeErr.x, closeErr.y, closeErr.z);
  const angErr = (2 * Math.acos(Math.min(1, Math.abs(endQ.w))) * 180) / Math.PI;
  // x,z são fechados pelos 2 trechos "adjust"; o que sobra (quase só Δy) é espalhado pela volta
  if (posErr > LIMITS.closeMax) errs.push(`fechamento ruim: ${posErr.toFixed(1)} m (Δy=${closeErr.y.toFixed(1)}) — equilibre subidas/descidas`);
  else if (posErr > LIMITS.closeWarn) warn.push(`erro de fechamento ${posErr.toFixed(1)} m (Δy=${closeErr.y.toFixed(1)}) distribuído na volta`);
  if (angErr > LIMITS.closeAngle) errs.push(`orientação não fecha: ${angErr.toFixed(2)}° (soma de yaw tem que dar múltiplo de 360, roll/pitch voltar a 0)`);
  segs.forEach((s, i) => { if (s.adjust && s.len < 20) errs.push(`seg ${i} (adjust) ficou com ${s.len.toFixed(0)} m — reposicione o layout`); });

  let maxK = 0, kAt = 0;
  for (let i = 0; i < N; i++) if (Math.abs(curv[i]) > maxK) { maxK = Math.abs(curv[i]); kAt = i; }
  const minR = maxK > 0 ? 1 / maxK : Infinity;
  if (minR < LIMITS.minRadius) errs.push(`raio mínimo ${minR.toFixed(0)} m em s=${kAt} (< ${LIMITS.minRadius})`);

  // auto-colisão: grade espacial, O(N) em vez de O(N²)
  const cell = LIMITS.clearance, grid = new Map();
  const key = (x, y, z) => `${Math.floor(x / cell)},${Math.floor(y / cell)},${Math.floor(z / cell)}`;
  for (let i = 0; i < N; i += 2) {
    const k = key(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]);
    (grid.get(k) ?? grid.set(k, []).get(k)).push(i);
  }
  let minSep = Infinity, sepAt = null;
  for (let i = 0; i < N; i += 2) {
    const x = pos[i * 3], y = pos[i * 3 + 1], z = pos[i * 3 + 2];
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell), cz = Math.floor(z / cell);
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (let c = -1; c <= 1; c++) {
      for (const j of grid.get(`${cx + a},${cy + b},${cz + c}`) ?? []) {
        if (j <= i) continue;
        const ds = Math.min(j - i, N - (j - i));
        if (ds < LIMITS.neighbor) continue;
        const d = Math.hypot(pos[j * 3] - x, pos[j * 3 + 1] - y, pos[j * 3 + 2] - z);
        if (d < minSep) { minSep = d; sepAt = [i, j]; }
      }
    }
  }
  if (minSep < LIMITS.clearance) errs.push(`auto-colisão: s=${sepAt[0]} e s=${sepAt[1]} a ${minSep.toFixed(1)} m (< ${LIMITS.clearance})`);

  checkJumpsAndObstacles(def, T, errs, warn);
  report(def, { N, minR, minSep, angErr }, errs, warn);
}

if (only.size && ![...only].every((id) => ids.has(id))) { console.error('pista(s) não encontrada(s):', [...only].filter((id) => !ids.has(id)).join(', ')); failed++; }
process.exit(failed ? 1 : 0);

// Saltos e obstáculos (mesmos padrões do game.js: ramp 34, gap 130, land 44, pad 75; boost = 1.33x, precisa de 1.1x)
function checkJumpsAndObstacles(def, T, errs, warn) {
  const { N, up, fwd, curv } = T, HALF = T.W / 2, LIM = HALF - 1.5;
  const wrap = (x) => ((x % N) + N) % N;
  const byTag = (tag, nth = 0) => { let c = 0; for (let i = 0; i < T.segs.length; i++) if (T.segs[i].tag === tag && c++ === nth) return T.segStart[i]; return NaN; };
  const posOf = (p) => (typeof p === 'number' ? p : (p.tag !== undefined ? byTag(p.tag, p.nth || 0) : T.segStart[p.seg] ?? NaN) + (p.off || 0));
  const name = (p) => (typeof p === 'number' ? String(p) : p.tag !== undefined ? `${p.tag}${p.nth ? '#' + p.nth : ''}+${p.off || 0}` : `seg${p.seg}+${p.off || 0}`);
  const flat = (x) => { const i = Math.floor(wrap(x)); return Math.abs(curv[i]) < 2e-4 && up[i * 3 + 1] > 0.98 && Math.abs(fwd[i * 3 + 1]) < 0.02; };
  const zones = [];
  for (const j of def.jumps ?? []) {
    const ramp = j.ramp ?? 34, gap = j.gap ?? 130, land = j.land ?? 44, pad = j.pad ?? 75, r0 = posOf(j);
    if (!Number.isFinite(r0)) { errs.push(`salto ${name(j)}: posição/tag não encontrada`); continue; }
    const lip = r0 + ramp, end = lip + gap + land;
    zones.push([lip - pad - 100, end]);
    for (let x = lip - pad - 95; x <= end; x++) if (!flat(x)) { errs.push(`salto ${name(j)}: s=${Math.round(wrap(x))} não é reta plana e em pé (respawn, pad, rampas e vão precisam ser)`); break; }
    const reach = gap * (1.33 / 1.1) ** 2; // onde pousa quem chega na borda com boost cheio
    let straight = end; while (straight < end + 400 && flat(straight)) straight++;
    if (lip + reach > straight) errs.push(`salto ${name(j)}: com boost pousa em +${reach.toFixed(0)} m da borda mas a reta acaba antes (+${(straight - lip).toFixed(0)} m)`);
    if (wrap(r0) < 60 || wrap(end) > N - 80 || wrap(r0) > wrap(end)) errs.push(`salto ${name(j)}: muito perto da largada`);
    for (const b of def.boxes ?? []) { const x = wrap(posOf(b) - lip); if (x > -2 && x < gap + 2) errs.push(`caixa ${name(b)} está flutuando no vão do salto`); }
    for (const p of def.pads ?? []) { const x = wrap(lip - posOf(p)); if (x < pad + 20) warn.push(`pad ${name(p)} logo antes do salto (o salto já cria o seu)`); }
  }
  for (const o of def.obstacles ?? []) {
    const magma = o.kind === 'magma', s0 = posOf(o);
    const hw = (o.w ?? (magma ? 6 : 5)) / 2, amp = o.amp || 0, d = o.d || 0;
    if (!Number.isFinite(s0)) { errs.push(`obstáculo ${name(o)}: posição/tag não encontrada`); continue; }
    if (Math.abs(d) + hw + amp > HALF - 0.5) errs.push(`obstáculo ${name(o)}: sai da pista (|d|+w/2+amp = ${(Math.abs(d) + hw + amp).toFixed(1)} > ${HALF - 0.5})`);
    for (let t = 0; t < 1; t += 0.02) {
      const od = d + amp * Math.sin(t * 6.2832);
      if (od + hw + 1.15 > LIM && od - hw - 1.15 < -LIM) { errs.push(`obstáculo ${name(o)}: fecha a pista inteira (não sobra espaço pro kart passar)`); break; }
    }
    const sw = wrap(s0);
    if (sw < 30 || sw > N - 90) errs.push(`obstáculo ${name(o)}: em cima do grid/largada`);
    for (const [a, b] of zones) if (wrap(sw - a) < b - a) errs.push(`obstáculo ${name(o)}: dentro da área do salto`);
  }
}

function report(def, m, errs, warn) {
  const tag = errs.length ? 'FAIL' : 'ok  ';
  const stats = m ? `volta=${m.N} m  raioMin=${m.minR.toFixed(0)} m  separação=${Number.isFinite(m.minSep) ? m.minSep.toFixed(0) + ' m' : '>' + LIMITS.clearance * 2 + ' m'}  orient=${m.angErr.toFixed(2)}°` : '';
  console.log(`${tag} ${def.icon ?? ''} ${def.id}  ${stats}`);
  for (const w of warn) console.log(`       aviso: ${w}`);
  for (const e of errs) console.log(`       erro:  ${e}`);
  if (errs.length) failed++;
}
