// Gerador procedural da pista: uma "tartaruga" 3D anda pelo espaço girando
// (curvas, loop, espiral, giro de 360°, trecho de cabeça pra baixo) e no fim
// a pista é fechada automaticamente ajustando dois trechos retos.
import * as THREE from 'three';

export const TRACK_W = 28;
const DEG = Math.PI / 180;

// yaw = curva (graus, + = esquerda), pitch = sobe/desce (graus, + = nariz pra cima),
// roll = gira a pista em torno do próprio eixo, shift = desloca de lado (pro loop não bater nele mesmo)
export const SEGMENTS = [
  { len: 240, tag: 'start' },
  { len: 40 },
  { len: 330, pitch: 360, pitchE: 'turn', shift: -44, shiftE: 'smooth', tag: 'loop' },
  { len: 90 },
  { len: 50, pitch: 7, pitchE: 'smooth' },
  { len: 600, yaw: 450, yawE: 'turn', roll: -16, rollE: 'plateau', tag: 'helix' },
  { len: 50, pitch: -7, pitchE: 'smooth' },
  { len: 80 },
  { len: 300, roll: 360, rollE: 'smooth', tag: 'barrel' },
  { len: 80 },
  { len: 230, yaw: 90, yawE: 'turn', roll: -78, rollE: 'plateau', tag: 'wall' },
  { len: 60 },
  { len: 45, pitch: -15, pitchE: 'smooth' },
  { len: 210 },
  { len: 45, pitch: 15, pitchE: 'smooth' },
  { len: 40 },
  { len: 80, roll: 180, rollE: 'smooth', tag: 'flip' },
  { len: 120, tag: 'inverted' },
  { len: 80, roll: 180, rollE: 'smooth', tag: 'flip' },
  { len: 60 },
  { len: 150, yaw: 90, yawE: 'turn', roll: -22, rollE: 'plateau' },
  { len: 300, adjust: true },
  { len: 110, yaw: 35, yawE: 'turn', roll: -12, rollE: 'bump' },
  { len: 110, yaw: -35, yawE: 'turn', roll: 12, rollE: 'bump' },
  { len: 80 },
  { len: 150, yaw: 90, yawE: 'turn', roll: -22, rollE: 'plateau' },
  { len: 200, adjust: true },
];

const sm = (x) => x * x * (3 - 2 * x);
const shapes = {
  smooth: (t) => t * t * t * (t * (t * 6 - 15) + 10),
  bump: (t) => Math.sin(Math.PI * t) ** 2,
  plateau: (t) => (t < 0.3 ? sm(t / 0.3) : t > 0.7 ? sm((1 - t) / 0.3) : 1),
};

function profile(kind, n) {
  const out = new Float64Array(n);
  if (kind === 'lin') { out.fill(1 / n); return out; }
  if (kind === 'turn') {
    let sum = 0;
    for (let j = 0; j < n; j++) {
      const t = (j + 0.5) / n;
      const w = sm(Math.min(1, t / 0.15)) * sm(Math.min(1, (1 - t) / 0.15));
      out[j] = w; sum += w;
    }
    for (let j = 0; j < n; j++) out[j] /= sum;
    return out;
  }
  const f = shapes[kind];
  for (let j = 0; j < n; j++) out[j] = f((j + 1) / n) - f(j / n);
  return out;
}

const AX = new THREE.Vector3(1, 0, 0), AY = new THREE.Vector3(0, 1, 0), AZ = new THREE.Vector3(0, 0, 1);

function integrate(segs) {
  const Q = new THREE.Quaternion();
  const P = new THREE.Vector3();
  const qa = new THREE.Quaternion();
  const pts = [], quats = [], tags = [], segIdx = [], segYaw = [], segStart = [];
  const F0 = new THREE.Vector3(), F1 = new THREE.Vector3();
  segs.forEach((sg, si) => {
    const n = Math.max(1, Math.round(sg.len));
    const step = sg.len / n;
    const py = sg.yaw ? profile(sg.yawE || 'turn', n) : null;
    const pp = sg.pitch ? profile(sg.pitchE || 'turn', n) : null;
    const pr = sg.roll ? profile(sg.rollE || 'smooth', n) : null;
    const ps = sg.shift ? profile(sg.shiftE || 'smooth', n) : null;
    const R0 = AZ.clone().applyQuaternion(Q).cross(AY.clone().applyQuaternion(Q));
    segStart.push(pts.length);
    let acc = 0;
    for (let j = 0; j < n; j++) {
      pts.push(P.clone()); quats.push(Q.clone()); tags.push(sg.tag || ''); segIdx.push(si); segYaw.push(acc);
      F0.copy(AZ).applyQuaternion(Q);
      if (py) { acc += sg.yaw * py[j]; Q.premultiply(qa.setFromAxisAngle(AY, sg.yaw * DEG * py[j])); }
      if (pp) Q.multiply(qa.setFromAxisAngle(AX, -sg.pitch * DEG * pp[j]));
      if (pr) Q.multiply(qa.setFromAxisAngle(AZ, sg.roll * DEG * pr[j]));
      Q.normalize();
      F1.copy(AZ).applyQuaternion(Q);
      P.addScaledVector(F0.add(F1).normalize(), step);
      if (ps) P.addScaledVector(R0, sg.shift * ps[j]);
    }
  });
  return { pts, quats, tags, segIdx, segYaw, segStart, end: P.clone(), endQ: Q.clone() };
}

export function buildTrack(segDefs = SEGMENTS) {
  const segs = segDefs.map((s) => ({ ...s }));
  const adj = segs.map((s, i) => (s.adjust ? i : -1)).filter((i) => i >= 0);
  let r = integrate(segs);
  // fecha a pista no plano horizontal mexendo no comprimento de 2 retas
  for (let it = 0; it < 3 && adj.length === 2; it++) {
    const err = r.end;
    const da = AZ.clone().applyQuaternion(r.quats[r.segStart[adj[0]]]);
    const db = AZ.clone().applyQuaternion(r.quats[r.segStart[adj[1]]]);
    // resolve err + a*da + b*db = 0 em x,z
    const det = da.x * db.z - da.z * db.x;
    if (Math.abs(det) < 0.15) throw new Error('Pista: os dois trechos "adjust" estão quase paralelos; coloque-os em direções diferentes.');
    const a = (-err.x * db.z + err.z * db.x) / det;
    const b = (-da.x * err.z + da.z * err.x) / det;
    if (Math.abs(a) > 3000 || Math.abs(b) > 3000) throw new Error('Pista: fechamento impossível (ajuste grande demais).');
    segs[adj[0]].len += a; segs[adj[1]].len += b;
    r = integrate(segs);
  }
  const N = r.pts.length;
  const err = r.end.clone();
  r.pts.forEach((p, i) => p.addScaledVector(err, -i / N));

  const pos = new Float32Array(N * 3), fwd = new Float32Array(N * 3), up = new Float32Array(N * 3),
    right = new Float32Array(N * 3), curv = new Float32Array(N);
  const F = new THREE.Vector3(), U = new THREE.Vector3(), R = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    const a = r.pts[(i - 1 + N) % N], b = r.pts[(i + 1) % N];
    F.subVectors(b, a).normalize();
    U.copy(AY).applyQuaternion(r.quats[i]);
    U.addScaledVector(F, -F.dot(U)).normalize();
    R.crossVectors(F, U).normalize();
    r.pts[i].toArray(pos, i * 3); F.toArray(fwd, i * 3); U.toArray(up, i * 3); R.toArray(right, i * 3);
  }
  const Fa = new THREE.Vector3(), Fb = new THREE.Vector3(), C = new THREE.Vector3();
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    Fa.fromArray(fwd, i * 3); Fb.fromArray(fwd, j * 3); U.fromArray(up, i * 3);
    const dsl = r.pts[i].distanceTo(r.pts[j]);
    curv[i] = C.crossVectors(Fa, Fb).dot(U) / Math.max(1e-3, dsl);
  }
  // suaviza curvatura
  const c2 = new Float32Array(N);
  for (let i = 0; i < N; i++) {
    let s = 0;
    for (let k = -3; k <= 3; k++) s += curv[(i + k + N) % N];
    c2[i] = s / 7;
  }
  return {
    N, W: TRACK_W, pos, fwd, up, right, curv: c2, tags: r.tags, segIdx: r.segIdx, segYaw: r.segYaw,
    segStart: r.segStart, segs, closeErr: err, endQ: r.endQ,
  };
}
