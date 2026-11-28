import * as THREE from 'three';
import { buildTrack, TRACK_W } from './track.js';
import { TRACKS } from './tracks.js';
import { Net } from './net.js';
import { buildKart, KART_MODELS, DEFAULT_KART } from './karts.js';

// =====================================================================
//  PISTA (dados) — T/N mudam quando troca de pista (loadTrack)
// =====================================================================
let T = null, N = 1, curTrack = -1;
const HALF = TRACK_W / 2;
const LAPS = 3;
const CC = { 100: 50, 150: 61, 200: 74 };
let ccSel = 150;

const wrapS = (s) => ((s % N) + N) % N;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const wrapAng = (a) => Math.atan2(Math.sin(a), Math.cos(a));
function sDelta(a, b) { let d = wrapS(b - a); if (d > N / 2) d -= N; return d; }

function newFrame() { return { p: new THREE.Vector3(), f: new THREE.Vector3(), u: new THREE.Vector3(), r: new THREE.Vector3(), k: 0, i: 0 }; }
function lerpArr(A, i, j, t, out) {
  return out.set(A[i * 3] + (A[j * 3] - A[i * 3]) * t, A[i * 3 + 1] + (A[j * 3 + 1] - A[i * 3 + 1]) * t, A[i * 3 + 2] + (A[j * 3 + 2] - A[i * 3 + 2]) * t);
}
function frameAt(s, o) {
  s = wrapS(s);
  const i = Math.floor(s) % N, j = (i + 1) % N, t = s - Math.floor(s);
  lerpArr(T.pos, i, j, t, o.p);
  lerpArr(T.fwd, i, j, t, o.f).normalize();
  lerpArr(T.up, i, j, t, o.u).normalize();
  o.r.crossVectors(o.f, o.u).normalize();
  o.k = T.curv[i] * (1 - t) + T.curv[j] * t;
  o.i = i;
  return o;
}
// só a curvatura em s (O(1), sem tocar em vetores): para quem não precisa do frame inteiro
function curvAt(s) {
  s = wrapS(s);
  const i = Math.floor(s) % N, t = s - Math.floor(s);
  return T.curv[i] * (1 - t) + T.curv[(i + 1) % N] * t;
}
const FR = newFrame(), FA = newFrame(), FT = newFrame();
const _m4 = new THREE.Matrix4(), _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
function frameQuat(fr, q) {
  _v1.crossVectors(fr.u, fr.f);
  _m4.makeBasis(_v1, fr.u, fr.f);
  return q.setFromRotationMatrix(_m4);
}
const segStartByTag = (tag, nth = 0) => {
  let c = 0;
  for (let i = 0; i < T.segs.length; i++) if (T.segs[i].tag === tag && c++ === nth) return T.segStart[i];
  return 0;
};

// Saltos (vão sem pista entre duas rampas) e obstáculos — preenchidos em loadTrack a partir de def.jumps/def.obstacles.
// Salto: r0 = início da rampa, lip = borda onde decola, s1 = começo da rampa de pouso; span = rampa + vão + pouso.
let JUMPS = [], OBST = [];
let worldT = 0;         // relógio dos obstáculos móveis (online = relógio do servidor: todos veem o mesmo)
const JUMP_K = 0.3;     // velocidade vertical na decolagem = 30% da velocidade
const JUMP_NEED = 1.1;  // precisa chegar na borda a 110% da velocidade máxima normal -> só passa com boost
function jumpAt(s) {
  for (let i = 0; i < JUMPS.length; i++) if (wrapS(s - JUMPS[i].r0) < JUMPS[i].span) return JUMPS[i];
  return null;
}
// altura do chão em s: 0 na pista normal, sobe/desce nas rampas, NaN no vão
function groundAt(s) {
  for (let i = 0; i < JUMPS.length; i++) {
    const j = JUMPS[i], x = wrapS(s - j.r0);
    if (x >= j.span) continue;
    if (x < j.ramp) return j.h * x / j.ramp;
    if (x < j.ramp + j.gap) return NaN;
    return j.h * (1 - (x - j.ramp - j.gap) / j.land);
  }
  return 0;
}
const isGap = (s) => Number.isNaN(groundAt(s));
// gravidade do salto: calibrada para que JUMP_NEED * velocidade máxima cubra exatamente o vão (vale em qualquer cc)
const jumpG = (j) => (2 * JUMP_K * (JUMP_NEED * CC[ccSel]) ** 2) / j.gap;
// lateral do obstáculo no instante t (móveis vão e voltam: função pura do relógio, sem rede)
const obstD = (o, t = worldT) => (o.amp ? o.d + o.amp * Math.sin((t * 6.2832) / o.period + o.phase) : o.d);

// =====================================================================
//  RENDER BÁSICO
// =====================================================================
const canvas = document.getElementById('c');
const isTouch = matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
const renderer = new THREE.WebGLRenderer({ canvas, antialias: (window.devicePixelRatio || 1) < 2, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, isTouch ? 1.25 : 1.5));
const scene = new THREE.Scene();
const FOG = new THREE.Color(0xf3c9a8);
scene.fog = new THREE.Fog(FOG, 380, 2400);
scene.background = FOG.clone();
const camera = new THREE.PerspectiveCamera(70, 1, 0.3, 7000);
function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  camera.fov = w / h < 0.9 ? 82 : 70;
  camera.updateProjectionMatrix();
}
addEventListener('resize', resize);
resize();

const hemi = new THREE.HemisphereLight(0xd8ecff, 0x8a7a9a, 2.3);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff0dc, 2.6);
sun.position.set(400, 700, 900);
scene.add(sun);

// Céu em degradê
const sky = new THREE.Mesh(
  new THREE.SphereGeometry(5500, 32, 16),
  new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      top: { value: new THREE.Color(0x2a63cf) }, mid: { value: new THREE.Color(0x8cc4ff) },
      hor: { value: new THREE.Color(0xffd0a6) }, low: { value: new THREE.Color(0x4a7fc4) },
      sunDir: { value: new THREE.Vector3(0.35, 0.22, 0.91).normalize() },
      stars: { value: 0 }, aurora: { value: 0 }, time: { value: 0 },
    },
    vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
    fragmentShader: `uniform vec3 top, mid, hor, low, sunDir; uniform float stars, aurora, time; varying vec3 vP;
      float hash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
      void main(){ float h = vP.y; vec3 c;
        if (h > 0.0) c = mix(mix(hor, mid, smoothstep(0.0, 0.22, h)), top, smoothstep(0.22, 0.9, h));
        else c = mix(hor, low, smoothstep(0.0, -0.35, h));
        float s = max(dot(vP, sunDir), 0.0);
        c += vec3(1.0, 0.85, 0.6) * pow(s, 400.0) * 2.0 + vec3(1.0, 0.7, 0.45) * pow(s, 10.0) * 0.3;
        if (stars > 0.0 && h > 0.0) {
          float st = step(0.9972, hash(floor(vP * 420.0)));
          c += vec3(st) * stars * smoothstep(0.02, 0.25, h) * (0.6 + 0.4 * sin(time * 3.0 + hash(floor(vP * 420.0) + 3.0) * 40.0));
        }
        if (aurora > 0.0) {
          float a = atan(vP.z, vP.x);
          float band = 0.5 + 0.5 * sin(a * 4.0 + time * 0.12 + sin(a * 11.0 + time * 0.3) * 0.7);
          float curtain = smoothstep(0.1, 0.24, h) * (1.0 - smoothstep(0.3, 0.62, h + 0.08 * sin(a * 7.0 + time * 0.2)));
          c += aurora * curtain * band * band * mix(vec3(0.1, 1.0, 0.55), vec3(0.55, 0.25, 1.0), smoothstep(0.18, 0.5, h)) * 0.6;
        }
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }`,
  }),
);
sky.renderOrder = -1;
scene.add(sky);

const ocean = new THREE.Mesh(new THREE.PlaneGeometry(16000, 16000), new THREE.MeshLambertMaterial({ color: 0x3a86d6 }));
ocean.rotation.x = -Math.PI / 2;
ocean.position.y = -320;
scene.add(ocean);

// aplica o visual da pista: céu, neblina, luz e mar
function applyTheme(th) {
  const u = sky.material.uniforms;
  ['top', 'mid', 'hor', 'low'].forEach((k, i) => u[k].value.setHex(th.sky[i]));
  u.sunDir.value.set(...th.sunDir).normalize();
  u.stars.value = th.stars; u.aurora.value = th.aurora;
  scene.fog.color.setHex(th.fog); scene.fog.near = th.fogNear; scene.fog.far = th.fogFar;
  scene.background.setHex(th.fog);
  hemi.color.setHex(th.hemi[0]); hemi.groundColor.setHex(th.hemi[1]); hemi.intensity = th.hemi[2];
  sun.color.setHex(th.sun[0]); sun.intensity = th.sun[1];
  sun.position.set(...(th.sunPos || [400, 700, 900]));
  ocean.material.color.setHex(th.ocean);
  ocean.material.emissive.setHex(th.ocean).multiplyScalar(th.oceanGlow);
}

// =====================================================================
//  TEXTURAS
// =====================================================================
function canvasTex(w, h, draw, repeat) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}
const roadTex = canvasTex(256, 256, (g, w, h) => {
  g.fillStyle = '#4a4f5e'; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 2600; i++) {
    const v = 60 + Math.random() * 40 | 0;
    g.fillStyle = `rgba(${v},${v + 4},${v + 14},.35)`;
    g.fillRect(Math.random() * w, Math.random() * h, 2, 2);
  }
  for (let y = 0; y < h; y += 32) {
    g.fillStyle = (y / 32) % 2 ? '#f4f4f4' : '#e8344e';
    g.fillRect(0, y, 14, 32); g.fillRect(w - 14, y, 14, 32);
  }
  g.fillStyle = 'rgba(255,255,255,.85)';
  g.fillRect(18, 0, 4, h); g.fillRect(w - 22, 0, 4, h);
  g.fillRect(126, 20, 4, 90); g.fillRect(126, 148, 4, 90);
  g.fillStyle = 'rgba(255,255,255,.25)';
  g.fillRect(84, 40, 2, 50); g.fillRect(170, 40, 2, 50); g.fillRect(84, 168, 2, 50); g.fillRect(170, 168, 2, 50);
}, true);
const boxTex = canvasTex(128, 128, (g, w, h) => {
  const gr = g.createLinearGradient(0, 0, w, h);
  ['#ff5e7e', '#ffcf3f', '#4dff9a', '#3de0ff', '#a66bff'].forEach((c, i) => gr.addColorStop(i / 4, c));
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  g.strokeStyle = '#fff'; g.lineWidth = 10; g.strokeRect(5, 5, w - 10, h - 10);
  g.font = 'bold 92px sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 8; g.strokeStyle = '#2a1050'; g.strokeText('?', w / 2, h / 2 + 6);
  g.fillStyle = '#fff'; g.fillText('?', w / 2, h / 2 + 6);
});
const padTex = canvasTex(128, 128, (g, w, h) => {
  const gr = g.createLinearGradient(0, h, 0, 0);
  gr.addColorStop(0, '#ff6a00'); gr.addColorStop(1, '#ffe14a');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  g.strokeStyle = '#fff'; g.lineWidth = 12; g.lineJoin = 'round';
  for (let k = 0; k < 2; k++) {
    const y = 34 + k * 56;
    g.beginPath(); g.moveTo(22, y + 26); g.lineTo(64, y - 8); g.lineTo(106, y + 26); g.stroke();
  }
});
// bloco de magma: crosta preta rachada com lava aparecendo
const magmaTex = canvasTex(128, 128, (g, w, h) => {
  g.fillStyle = '#ff7a18'; g.fillRect(0, 0, w, h);
  let sd = 11;
  const r = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
  g.fillStyle = '#1e0f0a';
  for (let i = 0; i < 26; i++) { const x = r() * w, y = r() * h, s = 18 + r() * 26; g.beginPath(); g.moveTo(x, y); g.lineTo(x + s, y + r() * 8); g.lineTo(x + s * 0.8, y + s); g.lineTo(x - r() * 6, y + s * 0.9); g.fill(); }
  g.strokeStyle = '#ffd04a'; g.lineWidth = 6; g.strokeRect(3, 3, w - 6, h - 6);
});
// rampa: listras de alerta + setas
const rampTex = canvasTex(128, 128, (g, w, h) => {
  g.fillStyle = '#2a1d18'; g.fillRect(0, 0, w, h);
  g.fillStyle = '#ffb21f';
  for (let x = -h; x < w; x += 32) { g.beginPath(); g.moveTo(x, h); g.lineTo(x + 16, h); g.lineTo(x + 16 + h, 0); g.lineTo(x + h, 0); g.fill(); }
  g.fillStyle = 'rgba(30,18,10,.85)'; g.fillRect(18, 0, w - 36, h);
  g.strokeStyle = '#ffd34a'; g.lineWidth = 10; g.lineJoin = 'round';
  g.beginPath(); g.moveTo(34, 92); g.lineTo(64, 52); g.lineTo(94, 92); g.stroke();
}, true);
const checkerTex = canvasTex(256, 64, (g, w, h) => {
  const s = 32;
  for (let x = 0; x < w; x += s) for (let y = 0; y < h; y += s) {
    g.fillStyle = ((x + y) / s) % 2 ? '#111' : '#fff'; g.fillRect(x, y, s, s);
  }
});
const bannerTex = canvasTex(1024, 160, (g, w, h) => {
  const gr = g.createLinearGradient(0, 0, w, 0);
  gr.addColorStop(0, '#ff3d6e'); gr.addColorStop(0.5, '#ff7a3d'); gr.addColorStop(1, '#ff3d6e');
  g.fillStyle = gr; g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,255,255,.15)';
  for (let x = -h; x < w; x += 60) { g.beginPath(); g.moveTo(x, h); g.lineTo(x + 30, h); g.lineTo(x + 30 + h, 0); g.lineTo(x + h, 0); g.fill(); }
  g.font = '84px "Russo One", sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.lineWidth = 10; g.strokeStyle = '#5a0f22'; g.strokeText('CORRIDA MALUCA', w / 2, h / 2 + 4);
  g.fillStyle = '#fff'; g.fillText('CORRIDA MALUCA', w / 2, h / 2 + 4);
});

// =====================================================================
//  MUNDO: geometria da pista + cenário (reconstruído ao trocar de pista)
// =====================================================================
const antiGrav = (uy) => clamp((0.9 - uy) / 0.35, 0, 1);
let theme = TRACKS[0].theme;

function buildRoad() {
  const vPeriod = N / Math.round(N / 28);
  const pos = new Float32Array((N + 1) * 6), nor = new Float32Array((N + 1) * 6), uv = new Float32Array((N + 1) * 4), col = new Float32Array((N + 1) * 6);
  const idx = [];
  for (let k = 0; k <= N; k++) {
    const i = k % N;
    frameAt(i, FT);
    const a = antiGrav(FT.u.y);
    const cr = 1 - 0.45 * a, cg = 1 - 0.12 * a, cb = 1 + 0.35 * a;
    for (let side = 0; side < 2; side++) {
      const d = side ? HALF : -HALF;
      const v = k * 2 + side;
      _v1.copy(FT.p).addScaledVector(FT.r, d);
      pos.set([_v1.x, _v1.y, _v1.z], v * 3);
      nor.set([FT.u.x, FT.u.y, FT.u.z], v * 3);
      uv.set([side, k / vPeriod], v * 2);
      col.set([cr, cg, cb], v * 3);
    }
  }
  for (let k = 0; k < N; k++) {
    if (isGap(k + 0.5)) continue; // vão do salto: sem asfalto
    const a = k * 2, b = a + 1, c = a + 2, d = a + 3;
    idx.push(a, b, c, b, d, c);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  return new THREE.Mesh(g, new THREE.MeshLambertMaterial({ map: roadTex, vertexColors: true, emissive: 0xffffff, emissiveMap: roadTex, emissiveIntensity: 0.22 }));
}

// Anel de pontos por amostra -> faixas entre anéis
function ringMesh(m, ringFn, quads, material, colorFn) {
  const pos = new Float32Array((N + 1) * m * 3);
  const col = colorFn ? new Float32Array((N + 1) * m * 3) : null;
  const pts = Array.from({ length: m }, () => new THREE.Vector3());
  const c = new THREE.Color();
  for (let k = 0; k <= N; k++) {
    frameAt(k % N, FT);
    ringFn(FT, pts);
    for (let q = 0; q < m; q++) {
      pts[q].toArray(pos, (k * m + q) * 3);
      if (col) { colorFn(FT, q, c); c.toArray(col, (k * m + q) * 3); }
    }
  }
  const idx = [];
  for (let k = 0; k < N; k++) for (const [a, b] of quads) {
    if (isGap(k + 0.5)) continue; // muretas/faixas também somem no vão
    const v0 = k * m + a, v1 = k * m + b, v2 = (k + 1) * m + a, v3 = (k + 1) * m + b;
    idx.push(v0, v1, v2, v1, v3, v2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  if (col) g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return new THREE.Mesh(g, material);
}

// faixa na pista (largada, boost pads, etc.)
function stripMesh(s0, s1, d0, d1, lift, material, segs = 4) {
  const pos = [], uv = [], idx = [];
  for (let k = 0; k <= segs; k++) {
    const s = s0 + (s1 - s0) * k / segs;
    frameAt(s, FT);
    for (let side = 0; side < 2; side++) {
      _v1.copy(FT.p).addScaledVector(FT.r, side ? d1 : d0).addScaledVector(FT.u, lift);
      pos.push(_v1.x, _v1.y, _v1.z); uv.push(side, k / segs);
    }
    if (k < segs) { const a = k * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return new THREE.Mesh(g, material);
}

// recursos compartilhados entre pistas (não são descartados ao trocar)
const padMat = new THREE.MeshBasicMaterial({ map: padTex });
const checkerMat = new THREE.MeshBasicMaterial({ map: checkerTex });
const ringGeo = new THREE.TorusGeometry(24, 1.1, 8, 48);
const boxGeo = new THREE.BoxGeometry(2.3, 2.3, 2.3);
const boxMat = new THREE.MeshBasicMaterial({ map: boxTex, transparent: true, opacity: 0.88 });
const glowSpriteTex = canvasTex(64, 64, (g) => {
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.3, 'rgba(255,255,255,.55)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
});
function volcanoCanvas(glowOnly) {
  return canvasTex(512, 256, (g, w, h) => {
    let sd = 7;
    const r = () => ((sd = (sd * 16807) % 2147483647) / 2147483647);
    g.fillStyle = glowOnly ? '#000' : '#3a2622'; g.fillRect(0, 0, w, h);
    if (!glowOnly) for (let i = 0; i < 1800; i++) { const v = 30 + r() * 40 | 0; g.fillStyle = `rgb(${v + 12},${v},${v - 4})`; g.fillRect(r() * w, r() * h, 3, 3); }
    // filetes de lava: começam na cratera (v=0 é o topo) e afinam descendo
    for (let k = 0; k < 9; k++) {
      let x = (k + r() * 0.6) / 9 * w;
      const len = h * (0.35 + r() * 0.5);
      for (let y = 0; y < len; y += 2) {
        x += (r() - 0.5) * 3;
        const t = y / len, wd = 7 * (1 - t) + 1;
        g.fillStyle = `rgba(255,${120 + (1 - t) * 100 | 0},30,${1 - t * 0.7})`;
        g.fillRect(x - wd / 2, y, wd, 3);
        g.fillRect(x - wd / 2 + w, y, wd, 3); g.fillRect(x - wd / 2 - w, y, wd, 3);
      }
    }
  });
}
const volcanoTex = [volcanoCanvas(false), volcanoCanvas(true)];
const SHARED = new Set([padMat, checkerMat, ringGeo, boxGeo, boxMat]);

let PADS = [];
const boxes = [];
const rings = [];
const pulses = []; // brilhos que pulsam (cratera do vulcão, cristais)
let world = null, trackGroup = null, decor = null;
let bb = null, CEN = new THREE.Vector3();

// posição na pista a partir da definição: número, { tag, nth, off } ou { seg, off }
function posOf(spec) {
  if (typeof spec === 'number') return spec;
  let base = 0;
  if (spec.tag !== undefined) base = segStartByTag(spec.tag, spec.nth || 0);
  else if (spec.seg !== undefined) base = T.segStart[spec.seg] ?? 0;
  return base + (spec.off || 0);
}

function disposeWorld() {
  if (!world) return;
  scene.remove(world);
  world.traverse((o) => {
    if (o.geometry && !SHARED.has(o.geometry)) o.geometry.dispose();
    const ms = Array.isArray(o.material) ? o.material : o.material ? [o.material] : [];
    for (const m of ms) if (!SHARED.has(m)) m.dispose();
  });
  world = null;
}

function loadTrack(idx) {
  const def = TRACKS[idx] || TRACKS[0];
  T = buildTrack(def.segs);
  N = T.N;
  curTrack = TRACKS.indexOf(def);
  theme = def.theme;
  applyTheme(theme);
  disposeWorld();
  world = new THREE.Group();
  trackGroup = new THREE.Group();
  decor = new THREE.Group();
  world.add(trackGroup, decor);
  scene.add(world);
  bb = { min: new THREE.Vector3(1e9, 1e9, 1e9), max: new THREE.Vector3(-1e9, -1e9, -1e9) };
  for (let i = 0; i < N; i++) { _v1.fromArray(T.pos, i * 3); bb.min.min(_v1); bb.max.max(_v1); }
  CEN.copy(bb.min).add(bb.max).multiplyScalar(0.5);
  JUMPS = (def.jumps || []).map((j) => {
    const ramp = j.ramp ?? 34, gap = j.gap ?? 130, land = j.land ?? 44, r0 = wrapS(posOf(j));
    return { r0, ramp, gap, land, h: j.h ?? 3.2, span: ramp + gap + land, lip: wrapS(r0 + ramp), s1: wrapS(r0 + ramp + gap), padD: j.padD ?? 0, padOff: j.pad ?? 75 };
  });
  OBST = (def.obstacles || []).map((o) => {
    const magma = o.kind === 'magma';
    return {
      s: wrapS(posOf(o)), d: o.d || 0, kind: magma ? 'magma' : 'rock',
      hw: (o.w ?? (magma ? 6 : 5)) / 2, hl: (o.len ?? (magma ? 4 : 5)) / 2, h: o.h ?? (magma ? 3 : 3.5),
      amp: o.amp || 0, period: o.period || 3, phase: o.phase || 0, mesh: null,
    };
  });
  buildTrackMeshes(def);
  buildScenery(def);
  buildMinimap();
}

function buildTrackMeshes(def) {
  trackGroup.add(buildRoad());
  // laterais + parte de baixo
  trackGroup.add(ringMesh(6, (fr, p) => {
    p[0].copy(fr.p).addScaledVector(fr.r, -HALF);
    p[1].copy(p[0]).addScaledVector(fr.u, 1.1);
    p[2].copy(fr.p).addScaledVector(fr.r, -HALF + 1.5).addScaledVector(fr.u, -2.6);
    p[3].copy(fr.p).addScaledVector(fr.r, HALF - 1.5).addScaledVector(fr.u, -2.6);
    p[4].copy(fr.p).addScaledVector(fr.r, HALF);
    p[5].copy(p[4]).addScaledVector(fr.u, 1.1);
  }, [[0, 1], [0, 2], [2, 3], [3, 4], [4, 5]],
  new THREE.MeshLambertMaterial({ color: 0x3d4660, side: THREE.DoubleSide })));
  // faixas brilhantes no topo das muretas e embaixo (cor muda nos trechos antigravidade)
  const [ra, rb] = theme.rail;
  const railCol = (fr, q, c) => {
    const a = antiGrav(fr.u.y);
    c.setRGB(ra[0] + (rb[0] - ra[0]) * a, ra[1] + (rb[1] - ra[1]) * a, ra[2] + (rb[2] - ra[2]) * a);
  };
  trackGroup.add(ringMesh(4, (fr, p) => {
    p[0].copy(fr.p).addScaledVector(fr.r, -HALF).addScaledVector(fr.u, 1.1);
    p[1].copy(p[0]).addScaledVector(fr.u, 0.35);
    p[2].copy(fr.p).addScaledVector(fr.r, HALF).addScaledVector(fr.u, 1.1);
    p[3].copy(p[2]).addScaledVector(fr.u, 0.35);
  }, [[0, 1], [2, 3]], new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), railCol));
  trackGroup.add(ringMesh(2, (fr, p) => {
    p[0].copy(fr.p).addScaledVector(fr.r, -3).addScaledVector(fr.u, -2.65);
    p[1].copy(fr.p).addScaledVector(fr.r, 3).addScaledVector(fr.u, -2.65);
  }, [[0, 1]], new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.DoubleSide }), railCol));

  // Linha de largada + pórtico
  trackGroup.add(stripMesh(-2, 2, -HALF, HALF, 0.04, checkerMat));
  frameAt(0, FT);
  const q = frameQuat(FT, new THREE.Quaternion());
  const pm = new THREE.MeshLambertMaterial({ color: 0x2a3560 });
  for (const s of [-1, 1]) {
    const pil = new THREE.Mesh(new THREE.BoxGeometry(2.2, 17, 2.2), pm);
    pil.position.copy(FT.p).addScaledVector(FT.r, s * (HALF + 1.6)).addScaledVector(FT.u, 8.5);
    pil.quaternion.copy(q);
    trackGroup.add(pil);
  }
  const banM = new THREE.MeshBasicMaterial({ map: bannerTex });
  const ban = new THREE.Mesh(new THREE.BoxGeometry(TRACK_W + 5.6, 4.4, 0.9), [pm, pm, pm, pm, banM, banM]);
  ban.position.copy(FT.p).addScaledVector(FT.u, 15.5);
  ban.quaternion.copy(q);
  ban.rotateY(Math.PI);
  trackGroup.add(ban);

  // Boost pads
  PADS = def.pads.map((p) => ({ s: wrapS(posOf(p)), d: p.d || 0, len: 11, w: 8, boost: 1.1 }));
  // cada salto ganha um pad largo e mais forte antes da rampa: sem ele (ou outro boost) não dá pra atravessar
  for (const j of JUMPS) PADS.push({ s: wrapS(j.lip - j.padOff), d: j.padD, len: 14, w: 20, boost: 1.6 });
  for (const p of PADS) trackGroup.add(stripMesh(p.s - p.len / 2, p.s + p.len / 2, p.d - p.w / 2, p.d + p.w / 2, 0.05, padMat, 2));
  buildJumps();
  buildObstacles();
}

// rampa em cunha sobre a pista (topo inclinado + laterais + face vertical no lado alto)
function rampMesh(s0, s1, h0, h1, mat, steps = 8) {
  const pos = [], uv = [], P = [];
  const pt = (d, lift) => [FT.p.x + FT.r.x * d + FT.u.x * lift, FT.p.y + FT.r.y * d + FT.u.y * lift, FT.p.z + FT.r.z * d + FT.u.z * lift];
  for (let k = 0; k <= steps; k++) {
    const t = k / steps, y = h0 + (h1 - h0) * t;
    frameAt(s0 + (s1 - s0) * t, FT);
    P.push({ lb: pt(-HALF, 0.02), lt: pt(-HALF, y), rt: pt(HALF, y), rb: pt(HALF, 0.02), ld: pt(-HALF, -2.6), rd: pt(HALF, -2.6), v: (t * (s1 - s0)) / 8 });
  }
  const quad = (a, b, c, d, v0, v1) => {
    pos.push(...a, ...b, ...c, ...a, ...c, ...d);
    uv.push(0, v0, 1, v0, 1, v1, 0, v0, 1, v1, 0, v1);
  };
  for (let k = 0; k < steps; k++) {
    const A = P[k], B = P[k + 1];
    quad(A.lt, A.rt, B.rt, B.lt, A.v, B.v);
    quad(A.lb, A.lt, B.lt, B.lb, A.v, B.v);
    quad(A.rb, A.rt, B.rt, B.rb, A.v, B.v);
  }
  const E = h1 > h0 ? P[steps] : P[0];
  quad(E.ld, E.lt, E.rt, E.rd, 0, 0.5);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  return new THREE.Mesh(g, mat);
}

function buildJumps() {
  if (!JUMPS.length) return;
  const rampM = new THREE.MeshLambertMaterial({ map: rampTex, side: THREE.DoubleSide, emissive: 0xffffff, emissiveMap: rampTex, emissiveIntensity: 0.25 });
  const edgeM = new THREE.MeshBasicMaterial({ color: theme.glow });
  const edgeG = new THREE.BoxGeometry(TRACK_W + 0.4, 0.4, 0.7);
  const signM = new THREE.SpriteMaterial({ map: warnTex, depthWrite: false });
  for (const j of JUMPS) {
    trackGroup.add(rampMesh(j.r0, j.lip, 0, j.h, rampM));
    trackGroup.add(rampMesh(j.s1, j.s1 + j.land, j.h, 0, rampM));
    // bordas brilhantes: deixam o vão legível de longe
    for (const s of [j.lip, j.s1]) {
      frameAt(s, FT);
      const e = new THREE.Mesh(edgeG, edgeM);
      e.position.copy(FT.p).addScaledVector(FT.u, j.h + 0.2);
      frameQuat(FT, e.quaternion);
      trackGroup.add(e);
    }
    // placas de aviso antes do pad
    frameAt(j.lip - j.padOff - 40, FT);
    for (const side of [-1, 1]) {
      const sp = new THREE.Sprite(signM);
      sp.position.copy(FT.p).addScaledVector(FT.r, side * (HALF + 2)).addScaledVector(FT.u, 4);
      sp.scale.set(4, 4, 1);
      trackGroup.add(sp);
    }
  }
}

function buildObstacles() {
  if (!OBST.length) return;
  const rockG = new THREE.DodecahedronGeometry(1, 0), boxG = new THREE.BoxGeometry(1, 1, 1);
  const rockM = new THREE.MeshLambertMaterial({ color: 0x6a4a40, emissive: theme.glow, emissiveIntensity: 0.28, flatShading: true });
  // bloco de magma: crosta escura com veios brilhando (emissiveMap), lê bem contra o asfalto
  const magmaM = new THREE.MeshLambertMaterial({ color: 0x3a1a10, map: magmaTex, emissive: 0xffffff, emissiveMap: magmaTex, emissiveIntensity: 1 });
  const trailM = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false });
  for (const o of OBST) {
    const magma = o.kind === 'magma';
    const m = new THREE.Mesh(magma ? boxG : rockG, magma ? magmaM : rockM);
    frameAt(o.s, FT);
    frameQuat(FT, m.quaternion);
    if (magma) {
      m.scale.set(o.hw * 2, o.h, o.hl * 2);
      // faixa escura no chão mostra até onde o bloco vai
      trackGroup.add(stripMesh(o.s - o.hl - 1, o.s + o.hl + 1, Math.max(-HALF, o.d - o.amp - o.hw), Math.min(HALF, o.d + o.amp + o.hw), 0.04, trailM, 1));
    } else {
      m.scale.set(o.hw * 1.15, o.h * 0.65, o.hl * 1.15);
      m.rotateY(o.s * 0.37);
    }
    o.mesh = m;
    placeObstacle(o);
    trackGroup.add(m);
  }
}
function placeObstacle(o) {
  frameAt(o.s, FT);
  o.mesh.position.copy(FT.p).addScaledVector(FT.r, obstD(o)).addScaledVector(FT.u, o.kind === 'magma' ? o.h / 2 : o.h * 0.4);
}

let seed = 1337;
const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
function nearTrack(x, y, z, r) {
  const r2 = r * r;
  for (let i = 0; i < N; i += 5) {
    const dx = T.pos[i * 3] - x, dy = T.pos[i * 3 + 1] - y, dz = T.pos[i * 3 + 2] - z;
    if (dx * dx + dy * dy + dz * dz < r2) return true;
  }
  return false;
}

function buildScenery(def) {
  seed = 1337 + curTrack * 7919;
  const span = Math.max(1500, (Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z)) / 2 + 500);
  // ilhas flutuantes com árvores
  {
    const rockM = new THREE.MeshLambertMaterial({ color: theme.rock, flatShading: true });
    const grassM = new THREE.MeshLambertMaterial({ color: theme.grass, flatShading: true });
    const rockG = new THREE.ConeGeometry(1, 1.7, 8).rotateX(Math.PI);
    const grassG = new THREE.CylinderGeometry(1.04, 0.96, 0.12, 8);
    const trees = [];
    let placed = 0;
    for (let a = 0; a < 160 && placed < 26; a++) {
      const x = CEN.x + (rnd() * 2 - 1) * span, z = CEN.z + (rnd() * 2 - 1) * span, y = -190 + rnd() * 270;
      const r = 22 + rnd() * 55;
      if (nearTrack(x, y, z, r * 1.7 + 70)) continue;
      placed++;
      const rock = new THREE.Mesh(rockG, rockM);
      rock.scale.set(r, r, r); rock.position.set(x, y - 0.85 * r, z);
      const grass = new THREE.Mesh(grassG, grassM);
      grass.scale.set(r, r * 0.4, r); grass.position.set(x, y + 0.02 * r, z);
      decor.add(rock, grass);
      const nt = Math.round((2 + (rnd() * 6 | 0)) * theme.trees);
      for (let t = 0; t < nt; t++) {
        const ang = rnd() * 6.283, rr = rnd() * r * 0.72, sc = 3 + rnd() * 5;
        trees.push([x + Math.cos(ang) * rr, y + r * 0.04, z + Math.sin(ang) * rr, sc]);
      }
    }
    if (trees.length) {
      const crown = new THREE.InstancedMesh(new THREE.ConeGeometry(1, 2.4, 7), new THREE.MeshLambertMaterial({ color: theme.tree, flatShading: true }), trees.length);
      const trunk = new THREE.InstancedMesh(new THREE.CylinderGeometry(0.25, 0.3, 1, 6), new THREE.MeshLambertMaterial({ color: theme.trunk }), trees.length);
      const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
      trees.forEach(([x, y, z, sc], i) => {
        m.compose(p.set(x, y + sc * 0.5, z), q, s.set(sc, sc, sc)); trunk.setMatrixAt(i, m);
        m.compose(p.set(x, y + sc * 1.9, z), q, s.set(sc, sc, sc)); crown.setMatrixAt(i, m);
      });
      decor.add(crown, trunk);
    }
  }
  // nuvens
  {
    const puffs = [], maxPuffs = Math.round(360 * theme.clouds);
    for (let a = 0; a < 220 && puffs.length < maxPuffs; a++) {
      const x = CEN.x + (rnd() * 2 - 1) * (span + 500), z = CEN.z + (rnd() * 2 - 1) * (span + 500);
      const y = rnd() < 0.6 ? -150 + rnd() * 90 : 140 + rnd() * 200;
      if (nearTrack(x, y, z, 110)) continue;
      const np = 5 + (rnd() * 5 | 0);
      for (let k = 0; k < np; k++) {
        const r = 10 + rnd() * 18;
        puffs.push([x + (rnd() * 2 - 1) * 34, y + rnd() * 8, z + (rnd() * 2 - 1) * 20, r]);
      }
    }
    const cloud = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1),
      new THREE.MeshLambertMaterial({ color: theme.cloud, emissive: theme.cloudGlow, flatShading: true }), puffs.length);
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), s = new THREE.Vector3(), p = new THREE.Vector3();
    puffs.forEach(([x, y, z, r], i) => { m.compose(p.set(x, y, z), q, s.set(r * 1.3, r * 0.75, r)); cloud.setMatrixAt(i, m); });
    decor.add(cloud);
  }
  // pilares sob a pista (só onde ela está de pé e não tem outro trecho embaixo)
  {
    const pilM = new THREE.MeshLambertMaterial({ color: theme.pillar });
    const glowM = new THREE.MeshBasicMaterial({ color: theme.glow });
    const pilG = new THREE.TorusGeometry(3.6, 0.5, 6, 16);
    const skip = new Set(['loop', 'barrel', 'flip', 'inverted', 'wall', 'cork', 'immel']);
    for (let i = 60; i < N; i += 170) {
      frameAt(i, FT);
      if (FT.u.y < 0.96 || skip.has(T.tags[i]) || jumpAt(i)) continue; // nada de pilar no vão do salto
      const x = FT.p.x, y = FT.p.y - 2.6, z = FT.p.z;
      let blocked = false;
      for (let j = 0; j < N; j += 3) {
        if (Math.abs(sDelta(i, j)) < 40) continue;
        const dx = T.pos[j * 3] - x, dz = T.pos[j * 3 + 2] - z;
        if (dx * dx + dz * dz < 30 * 30 && T.pos[j * 3 + 1] < y + 4) { blocked = true; break; }
      }
      if (blocked) continue;
      const h = y + 320;
      const pil = new THREE.Mesh(new THREE.CylinderGeometry(3.2, 6, h, 10), pilM);
      pil.position.set(x, y - h / 2, z);
      const ring = new THREE.Mesh(pilG, glowM);
      ring.rotation.x = Math.PI / 2; ring.position.set(x, y - 3, z);
      decor.add(pil, ring);
    }
  }
  // peça central de cada espiral (torre / vulcão / cristal)
  for (let si = 0; si < T.segs.length; si++) {
    const sg = T.segs[si];
    const tot = Math.abs(sg.yaw || 0);
    if (sg.tag !== 'helix' || tot < 300) continue;
    const a0 = Math.max(0, (tot - 360) / 2), a1 = Math.min(tot, a0 + 360);
    const i0 = T.segStart[si], i1 = si + 1 < T.segs.length ? T.segStart[si + 1] : N;
    let cx = 0, cz = 0, cnt = 0, top = -1e9;
    for (let i = i0; i < i1; i++) {
      top = Math.max(top, T.pos[i * 3 + 1]);
      const ya = Math.abs(T.segYaw[i]);
      if (ya >= a0 && ya <= a1) { cx += T.pos[i * 3]; cz += T.pos[i * 3 + 2]; cnt++; }
    }
    if (!cnt) continue;
    cx /= cnt; cz /= cnt;
    let R = 0;
    for (let i = i0; i < i1; i++) R += Math.hypot(T.pos[i * 3] - cx, T.pos[i * 3 + 2] - cz);
    R /= i1 - i0;
    buildCenterpiece(theme.centerpiece, cx, cz, top, R);
  }
  // anéis gigantes nos trechos que giram
  rings.length = 0;
  for (let i = 0; i < N; i += 30) {
    const tg = T.tags[i];
    if (tg !== 'barrel' && tg !== 'inverted' && tg !== 'flip' && tg !== 'cork') continue;
    frameAt(i, FT);
    const ring = new THREE.Mesh(ringGeo, new THREE.MeshBasicMaterial({ color: 0xffffff }));
    ring.position.copy(FT.p);
    frameQuat(FT, ring.quaternion);
    ring.userData.h = rings.length * 0.08;
    rings.push(ring);
    decor.add(ring);
  }
  // caixas de item: fileiras de 5
  boxes.length = 0;
  for (const spec of def.boxes) {
    const s = wrapS(posOf(spec));
    for (const d of [-10, -5, 0, 5, 10]) {
      const mesh = new THREE.Mesh(boxGeo, boxMat);
      decor.add(mesh);
      boxes.push({ s, d, mesh, off: 0, ph: Math.random() * 6 });
    }
  }
}

function buildCenterpiece(kind, cx, cz, top, R) {
  pulses.length = 0;
  if (kind === 'volcano') {
    const base = -320, h = top + 12 - base, rTop = Math.max(16, R * 0.2), rBot = R * 1.5;
    const geo = new THREE.CylinderGeometry(rTop, rBot, h, 36, 8);
    // relevo irregular nas encostas (função do ângulo: sem rachadura na emenda)
    const pa = geo.attributes.position;
    for (let i = 0; i < pa.count; i++) {
      const x = pa.getX(i), y = pa.getY(i), z = pa.getZ(i);
      if (Math.abs(y) > h / 2 - 1) continue;
      const k = 1 + 0.07 * Math.sin(Math.atan2(z, x) * 5 + y * 0.03) + 0.04 * Math.sin(Math.atan2(z, x) * 13);
      pa.setX(i, x * k); pa.setZ(i, z * k);
    }
    geo.computeVertexNormals();
    const cone = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ color: 0xffffff, map: volcanoTex[0], emissive: 0xffffff, emissiveMap: volcanoTex[1], flatShading: true }));
    cone.position.set(cx, base + h / 2, cz);
    const lava = new THREE.Mesh(new THREE.CircleGeometry(rTop * 0.9, 24).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0xffa020 }));
    lava.position.set(cx, top + 12.5, cz);
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowSpriteTex, color: 0xff6a1a, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    glow.position.set(cx, top + 30, cz);
    glow.scale.set(rTop * 7, rTop * 5, 1);
    decor.add(cone, lava, glow);
    pulses.push({ obj: glow, base: glow.scale.clone(), amp: 0.12, speed: 2.2 });
  } else if (kind === 'crystal') {
    const mat = new THREE.MeshLambertMaterial({ color: theme.tower, emissive: 0x2f86c0, transparent: true, opacity: 0.9, flatShading: true });
    const geo = new THREE.OctahedronGeometry(1, 0);
    const H = top + 320 + 60;
    const main = new THREE.Mesh(geo, mat);
    main.scale.set(R * 0.42, H / 2, R * 0.42);
    main.rotation.y = 0.4;
    main.position.set(cx, -320 + H / 2, cz);
    decor.add(main);
    // cristais menores em volta, abaixo da pista (não cruzam a espiral)
    for (let k = 0; k < 7; k++) {
      const ang = k / 7 * 6.283 + 0.4, hh = H * (0.22 + 0.06 * (k % 3));
      const c = new THREE.Mesh(geo, mat);
      c.scale.set(R * 0.2, hh / 2, R * 0.2);
      c.position.set(cx + Math.cos(ang) * R * 0.6, -320 + hh / 2, cz + Math.sin(ang) * R * 0.6);
      c.rotation.set(Math.sin(ang) * 0.3, ang, -Math.cos(ang) * 0.3);
      decor.add(c);
    }
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowSpriteTex, color: 0x9fe8ff, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    glow.position.set(cx, -320 + H, cz);
    glow.scale.set(120, 120, 1);
    decor.add(glow);
    pulses.push({ obj: glow, base: glow.scale.clone(), amp: 0.2, speed: 1.3 });
  } else {
    const h = top + 360;
    const tower = new THREE.Mesh(new THREE.CylinderGeometry(20, 26, h, 20), new THREE.MeshLambertMaterial({ color: theme.tower }));
    tower.position.set(cx, top + 40 - h / 2, cz);
    decor.add(tower);
    const tg = new THREE.TorusGeometry(21.5, 0.9, 6, 32);
    for (let y = -280; y < top + 40; y += 24) {
      const ring = new THREE.Mesh(tg, new THREE.MeshBasicMaterial({ color: new THREE.Color().setHSL((y / 300 + 0.55) % 1, 0.9, 0.62) }));
      ring.rotation.x = Math.PI / 2; ring.position.set(cx, y, cz);
      decor.add(ring);
    }
    const beacon = new THREE.Mesh(new THREE.SphereGeometry(10, 20, 14), new THREE.MeshBasicMaterial({ color: 0xffe27a }));
    beacon.position.set(cx, top + 50, cz);
    decor.add(beacon);
  }
}

// =====================================================================
//  ITENS
// =====================================================================
const ITEMS = {
  turbo: { icon: '⚡', uses: 1 },
  turbo3: { icon: '⚡', uses: 3 },
  orbe: { icon: '🟢', uses: 1 },
  oleo: { icon: '🛢️', uses: 1 },
};
const ROULETTE = ['⚡', '🟢', '🛢️'];

// =====================================================================
//  KARTS
// =====================================================================
// Os modelos ficam em karts.js (peças fundidas por acabamento, ~10 draw calls por kart).
const MAT = { rim: new THREE.MeshLambertMaterial({ color: 0xdfe4ee }) }; // anel do orbe
const KART_IDS = KART_MODELS.map((m) => m.id);
const kartIdOk = (id) => (KART_IDS.includes(id) ? id : DEFAULT_KART);
const kartInfo = (id) => KART_MODELS[KART_IDS.indexOf(kartIdOk(id))];
const colorOk = (c) => (Number.isInteger(c) && c >= 0 && c < ROSTER.length ? c : 0); // índice no ROSTER
// troca modelo/cor de um kart do pool (só quando muda: monta o novo e libera o antigo)
function setKartModel(k, model, color = k.colorIdx) {
  model = kartIdOk(model); color = colorOk(color);
  if (k.mesh && k.mesh.model === model && k.colorIdx === color) return;
  const vis = k.mesh ? k.mesh.root.visible : false;
  if (k.mesh) { scene.remove(k.mesh.root); k.mesh.dispose(); }
  const r = ROSTER[color];
  if (k.colorIdx !== color) { k.colorIdx = color; k.color = r.color; k.tag.text = null; } // etiqueta redesenha com a cor nova
  k.mesh = buildKart(model, r.color, r.helmet);
  k.mesh.root.visible = vis;
  scene.add(k.mesh.root);
}

const ROSTER = [
  // kart = modelo do piloto quando é bot (o jogador escolhe o seu)
  { name: 'Rubi', color: 0xe63946, helmet: 0xffffff, kart: 'hotrod' },
  { name: 'Faísca', color: 0xffb703, helmet: 0x26262e, kart: 'formula' },
  { name: 'Brisa', color: 0x2ec4b6, helmet: 0xffffff, kart: 'raio' },
  { name: 'Turbina', color: 0x3a86ff, helmet: 0xffd166, kart: 'buggy' },
  { name: 'Pipoca', color: 0xff70a6, helmet: 0xffffff, kart: 'hotrod' },
  { name: 'Coquinho', color: 0x8ac926, helmet: 0x6a4c93, kart: 'buggy' },
  { name: 'Nuvem', color: 0xeef4ff, helmet: 0x457b9d, kart: 'raio' },
  { name: 'Trovão', color: 0x9b5de5, helmet: 0xfee440, kart: 'formula' },
];
// Etiqueta com o nome em cima do kart (sprite sempre virado pra câmera)
const TAG_W = 512, TAG_H = 96;
function makeTag(k) {
  const c = document.createElement('canvas');
  c.width = TAG_W; c.height = TAG_H;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
  spr.center.set(0.5, 0);
  spr.renderOrder = 5;
  spr.visible = false;
  scene.add(spr);
  return { spr, c, tex, text: null };
}
function setTagText(k, text) {
  const t = k.tag;
  if (t.text === text) return;
  t.text = text;
  const g = t.c.getContext('2d');
  g.clearRect(0, 0, TAG_W, TAG_H);
  g.font = '46px "Russo One", system-ui, sans-serif';
  const w = Math.min(TAG_W - 8, g.measureText(text).width + 48), x0 = (TAG_W - w) / 2;
  const col = '#' + k.color.toString(16).padStart(6, '0');
  g.beginPath(); g.roundRect(x0, 10, w, TAG_H - 20, 30);
  g.fillStyle = 'rgba(10,20,45,.78)'; g.fill();
  g.lineWidth = 6; g.strokeStyle = col; g.stroke();
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = '#fff'; g.fillText(text, TAG_W / 2, TAG_H / 2 + 2, w - 36);
  t.tex.needsUpdate = true;
}

// Pool fixo de 8 karts (id = vaga na sala; a cor é escolhida à parte). "karts" guarda só os que estão na corrida atual.
const allKarts = ROSTER.map((r, id) => {
  const k = {
    id, name: r.name, color: r.color, colorIdx: id, mesh: null,
    local: true, human: false, active: true, y: 0, gy: 0, air: null, falling: 0,
    inp: { steer: 0, gas: 0, brake: 0, drift: false },
    wF: new THREE.Vector3(), wU: new THREE.Vector3(), wX: new THREE.Vector3(), wP: new THREE.Vector3(),
    net: { has: false, ts: 0, s: 0, d: 0, psi: 0, v: 0, h: 0, prog: 0, st: 0, age: 0, es: 0, ed: 0, ep: 0, vs: 0, vd: 0, vp: 0 },
  };
  k.tag = makeTag(k);
  setKartModel(k, r.kart, id);
  return k;
});
const karts = [...allKarts];
let player = allKarts[0];
document.fonts?.ready.then(() => { for (const k of allKarts) { const t = k.tag.text; k.tag.text = null; if (t) setTagText(k, t); } });

// =====================================================================
//  PARTÍCULAS
// =====================================================================
const PMAX = 600;
const pGeo = new THREE.BufferGeometry();
const pPos = new Float32Array(PMAX * 3).fill(-99999), pCol = new Float32Array(PMAX * 3);
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3));
const dotTex = canvasTex(64, 64, (g) => {
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(255,255,255,1)'); gr.addColorStop(0.35, 'rgba(255,255,255,.8)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
});
const pts = new THREE.Points(pGeo, new THREE.PointsMaterial({ size: 0.9, map: dotTex, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
pts.frustumCulled = false;
scene.add(pts);
const pVel = new Float32Array(PMAX * 3), pLife = new Float32Array(PMAX), pMax = new Float32Array(PMAX), pBase = new Float32Array(PMAX * 3);
let pNext = 0;
function spawn(p, v, color, life) {
  const i = pNext; pNext = (pNext + 1) % PMAX;
  p.toArray(pPos, i * 3); v.toArray(pVel, i * 3);
  pBase[i * 3] = color.r; pBase[i * 3 + 1] = color.g; pBase[i * 3 + 2] = color.b;
  pLife[i] = pMax[i] = life;
}
function updateParticles(dt) {
  for (let i = 0; i < PMAX; i++) {
    if (pLife[i] <= 0) continue;
    pLife[i] -= dt;
    const f = Math.max(0, pLife[i] / pMax[i]);
    for (let c = 0; c < 3; c++) { pPos[i * 3 + c] += pVel[i * 3 + c] * dt; pCol[i * 3 + c] = pBase[i * 3 + c] * f; pVel[i * 3 + c] *= 0.96; }
    if (pLife[i] <= 0) pPos[i * 3 + 1] = -99999;
  }
  pGeo.attributes.position.needsUpdate = true;
  pGeo.attributes.color.needsUpdate = true;
}
const TIER_COL = [new THREE.Color(0xdddddd), new THREE.Color(0x3dc8ff), new THREE.Color(0xff9a1f), new THREE.Color(0xd65bff)];
const SPARK_COL = new THREE.Color(0xffd27a);
const ORB_COL = new THREE.Color(0x5dff8c);
const HIT_COL = new THREE.Color(0xfff0a0);

// =====================================================================
//  SOM (sintetizado)
// =====================================================================
const Snd = {
  ctx: null, muted: false,
  init() {
    if (this.ctx) { this.ctx.resume?.(); return; }
    try { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return; }
    const c = this.ctx;
    this.master = c.createGain(); this.master.gain.value = 0.5; this.master.connect(c.destination);
    this.o1 = c.createOscillator(); this.o1.type = 'sawtooth';
    this.o2 = c.createOscillator(); this.o2.type = 'square';
    this.f = c.createBiquadFilter(); this.f.type = 'lowpass'; this.f.frequency.value = 600;
    this.g = c.createGain(); this.g.gain.value = 0;
    this.o1.connect(this.f); this.o2.connect(this.f); this.f.connect(this.g); this.g.connect(this.master);
    this.o1.start(); this.o2.start();
    const len = c.sampleRate;
    this.nb = c.createBuffer(1, len, c.sampleRate);
    const d = this.nb.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
  },
  engine(speed, on, boost) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime, s = Math.abs(speed);
    const fq = 48 + s * 2.1 + (boost ? 30 : 0);
    this.o1.frequency.setTargetAtTime(fq, t, 0.06);
    this.o2.frequency.setTargetAtTime(fq * 0.503, t, 0.06);
    this.f.frequency.setTargetAtTime(380 + s * 16, t, 0.1);
    this.g.gain.setTargetAtTime(on ? 0.05 + s * 0.0006 : 0, t, 0.12);
  },
  tone(f, dur, type = 'square', vol = 0.1, f2) {
    if (!this.ctx) return;
    const c = this.ctx, t = c.currentTime, o = c.createOscillator(), g = c.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t);
    if (f2) o.frequency.exponentialRampToValueAtTime(f2, t + dur);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    o.connect(g); g.connect(this.master); o.start(t); o.stop(t + dur + 0.05);
  },
  noise(dur, vol = 0.2, freq = 1200, q = 0.8) {
    if (!this.ctx) return;
    const c = this.ctx, t = c.currentTime, s = c.createBufferSource(), b = c.createBiquadFilter(), g = c.createGain();
    s.buffer = this.nb; b.type = 'bandpass'; b.frequency.value = freq; b.Q.value = q;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    s.connect(b); b.connect(g); g.connect(this.master); s.start(t); s.stop(t + dur + 0.05);
  },
  toggle() { this.muted = !this.muted; if (this.master) this.master.gain.value = this.muted ? 0 : 0.5; },
};

// =====================================================================
//  ESTADO DA CORRIDA
// =====================================================================
let state = 'attract'; // attract | countdown | race | finished | paused
let prevState = 'race';
let cd = 0, raceTime = 0, finishOrder = [], resultsTimer = -1;
const projectiles = [], hazards = [];
const orbGeo = new THREE.SphereGeometry(0.85, 16, 12);
const orbMat = new THREE.MeshBasicMaterial({ color: 0x5dff8c });
const glowTex = canvasTex(64, 64, (g) => {
  const gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  gr.addColorStop(0, 'rgba(160,255,190,.9)'); gr.addColorStop(1, 'rgba(60,255,120,0)');
  g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
});
const orbGlowMat = new THREE.SpriteMaterial({ map: glowTex, blending: THREE.AdditiveBlending, depthWrite: false });
const oilTex = canvasTex(128, 128, (g) => {
  g.beginPath(); g.arc(64, 64, 62, 0, 6.283); g.fillStyle = '#ffd21f'; g.fill();
  g.beginPath(); g.arc(64, 64, 52, 0, 6.283); g.fillStyle = '#1c0b2e'; g.fill();
  const sheen = g.createLinearGradient(20, 20, 108, 108);
  ['rgba(255,60,200,.75)', 'rgba(60,220,255,.6)', 'rgba(140,255,90,.55)', 'rgba(255,200,60,.6)'].forEach((c, i) => sheen.addColorStop(i / 3, c));
  g.strokeStyle = sheen; g.lineWidth = 7;
  for (const r of [16, 28, 40]) { g.beginPath(); g.arc(64 + r * 0.15, 64 - r * 0.1, r, 0.3, 4.2); g.stroke(); }
  g.beginPath(); g.ellipse(48, 46, 10, 5, -0.6, 0, 6.283); g.fillStyle = 'rgba(255,255,255,.8)'; g.fill();
});
const warnTex = canvasTex(128, 128, (g) => {
  g.beginPath(); g.moveTo(64, 8); g.lineTo(122, 116); g.lineTo(6, 116); g.closePath();
  g.fillStyle = '#ffd21f'; g.fill(); g.lineWidth = 8; g.strokeStyle = '#2a1b00'; g.lineJoin = 'round'; g.stroke();
  g.fillStyle = '#2a1b00'; g.fillRect(57, 40, 14, 44); g.fillRect(57, 92, 14, 14);
});
const warnMat = new THREE.SpriteMaterial({ map: warnTex, depthWrite: false });
const orbRingGeo = new THREE.TorusGeometry(0.9, 0.12, 6, 20);
const oilGeo = new THREE.CircleGeometry(2.4, 22).rotateX(-Math.PI / 2);
const oilMat = new THREE.MeshBasicMaterial({ map: oilTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });

function resetKart(k, slot, skill) {
  const row = Math.floor(slot / 2);
  k.s = wrapS(-14 - row * 9 - (slot % 2) * 4.5);
  k.prog = -14 - row * 9 - (slot % 2) * 4.5;
  k.d = slot % 2 ? 5.5 : -5.5;
  k.psi = 0; k.v = 0; k.h = 0; k.vh = 0;
  k.y = 0; k.gy = 0; k.air = null; k.ah = 0; k.avh = 0; k.falling = 0; k.wasGap = false;
  k.drift = 0; k.driftCharge = 0; k.driftHeld = false; k.hopped = false; k.visDrift = 0;
  k.boost = 0; k.spin = 0; k.spinAng = 0;
  k.item = null; k.uses = 0; k.itemRoll = 0; k.itemT = 0; k.rollIcon = 0;
  k.finished = false; k.finishTime = 0; k.maxLap = 0;
  k.baseSkill = skill; k.skill = skill;
  k.lane = (Math.random() * 2 - 1) * 6; k.laneT = 0;
  k.auto = k.local && k !== player;
  k.bumpCd = 0; k.wheelRot = 0; k.steerVis = 0;
  const n = k.net;
  n.has = false; n.ts = 0; n.s = k.s; n.d = k.d; n.psi = 0; n.v = 0; n.h = 0; n.prog = k.prog; n.st = 0; n.age = 0; n.es = n.ed = n.ep = n.vs = n.vd = n.vp = 0;
}
function clearDynamic() {
  for (const p of projectiles) scene.remove(p.mesh);
  for (const h of hazards) scene.remove(h.mesh);
  projectiles.length = 0; hazards.length = 0;
  for (const b of boxes) { b.off = 0; b.mesh.visible = true; }
  for (let i = 0; i < PMAX; i++) { pLife[i] = 0; pPos[i * 3 + 1] = -99999; }
}
const BOT_SKILLS = [0.985, 0.975, 0.965, 0.955, 0.945, 0.935, 0.925];
// cfg (online): { cc, grid: [ids na ordem de largada], bots: {id: skill}, names: {id: nome}, karts: {id: modelo}, colors: {id: cor} }
const trackIdx = (id) => Math.max(0, TRACKS.findIndex((t) => t.id === id));
function setupRace(attract, cfg) {
  const want = cfg ? trackIdx(cfg.track) : trackSel;
  if (want !== curTrack) loadTrack(want);
  clearDynamic();
  karts.length = 0;
  for (const k of allKarts) { k.active = false; k.mesh.root.visible = false; k.tag.spr.visible = false; }
  let grid, skillOf, nameOf, isLocal, isHuman, kartOf, colorOf;
  if (cfg) {
    ccSel = cfg.cc;
    player = allKarts[online.id];
    grid = cfg.grid;
    skillOf = (id) => cfg.bots[id] ?? 1;
    colorOf = (id) => colorOk(cfg.colors?.[id] ?? id);
    nameOf = (id) => cfg.names[id] ?? ROSTER[colorOf(id)].name; // bot leva o nome do piloto da cor que sobrou pra ele
    kartOf = (id) => cfg.karts?.[id] ?? ROSTER[colorOf(id)].kart;
    isHuman = (id) => cfg.bots[id] === undefined;
    isLocal = (id) => id === online.id || (!isHuman(id) && online.host === online.id);
  } else {
    player = allKarts[0];
    grid = [1, 2, 3, 4, 5, 0, 6, 7];
    skillOf = (id) => (id === 0 ? 1 : BOT_SKILLS[id - 1]);
    const free = ROSTER.map((_, c) => c).filter((c) => c !== colorSel); // bots ficam com as cores que sobram
    colorOf = (id) => (id === 0 ? colorSel : free[id - 1]);
    nameOf = (id) => (id === 0 ? myName() || 'Você' : ROSTER[colorOf(id)].name);
    kartOf = (id) => (id === 0 ? kartSel : ROSTER[colorOf(id)].kart);
    isLocal = () => true;
    isHuman = (id) => id === 0;
  }
  grid.forEach((id, slot) => {
    const k = allKarts[id];
    setKartModel(k, kartOf(id), colorOf(id));
    k.active = true; k.mesh.root.visible = true;
    k.local = isLocal(id); k.human = isHuman(id);
    k.name = nameOf(id);
    setTagText(k, k.name);
    karts.push(k);
    resetKart(k, slot, skillOf(id));
  });
  if (attract) { player.auto = true; player.baseSkill = player.skill = 0.97; }
  finishOrder = []; raceTime = 0; resultsTimer = -1;
  state = attract ? 'attract' : 'countdown';
  cd = 3.6;
  lastCount = -1;
  projSeq = 0; sendAcc = 0;
  $('posTot').textContent = '/' + karts.length;
  placeAll(0);
  const k = attract ? karts[1] : player;
  // começa alto e lá atrás (em espaço de pista) e desce até o kart durante a contagem
  cam.k = camTarget(); cam.T = T; cam.psi = k.psi; cam.s = wrapS(k.s - 70); cam.d = k.d; cam.h = 45;
  camUp.copy(k.wU); camFwd.copy(k.wF);
  hud.msg.classList.remove('show');
}

// =====================================================================
//  ITENS
// =====================================================================
function rankOf(k) { return ranking().indexOf(k) + 1; }
function rollItem(k) {
  const back = (rankOf(k) - 1) / 7, r = Math.random();
  if (r < 0.15 + back * 0.5) return back > 0.45 && Math.random() < 0.55 ? 'turbo3' : 'turbo';
  if (r < 0.62 + back * 0.2) return 'orbe';
  return 'oleo';
}
function giveBoost(k, t) {
  k.boost = Math.max(k.boost, t);
  k.v = Math.max(k.v, 12) + 3;
  if (k === camTarget()) Snd.noise(0.5, 0.25, 900, 0.6);
}
function spinOut(k, cause, by) {
  if (k.spin > 0) return;
  k.spin = 1.15; k.v *= 0.3; k.drift = 0; k.driftCharge = 0; k.boost = 0;
  for (let i = 0; i < 22; i++) spawn(_v3.copy(k.wP).addScaledVector(k.wU, 1.2),
    _v2.set(Math.random() - 0.5, Math.random() * 0.6, Math.random() - 0.5).multiplyScalar(8), cause === 'orbe' ? ORB_COL : HIT_COL, 0.45);
  if (k === camTarget()) {
    Snd.tone(320, 0.5, 'sawtooth', 0.12, 80);
    const who = by && by !== k ? by.name : null;
    if (cause === 'orbe') showMsg(who ? `🟢 ${who} te acertou!` : '🟢 Seu orbe voltou!', 1500);
    else showMsg(who ? `🛢️ Óleo de ${who}!` : '🛢️ Escorregou no óleo!', 1500);
  } else if (by === player && state === 'race') {
    showMsg(cause === 'orbe' ? `Acertou ${k.name}! 🎯` : `${k.name} escorregou! 🛢️`, 1200);
    Snd.tone(990, 0.12, 'triangle', 0.1); setTimeout(() => Snd.tone(1320, 0.15, 'triangle', 0.1), 110);
  }
}
let projSeq = 0;
const newObjId = () => `${online ? online.id : 0}.${++projSeq}`;
function addOrb(o) {
  const mesh = new THREE.Group();
  mesh.add(new THREE.Mesh(orbGeo, orbMat));
  const ring = new THREE.Mesh(orbRingGeo, MAT.rim);
  ring.rotation.x = Math.PI / 2; mesh.add(ring);
  const glow = new THREE.Sprite(orbGlowMat);
  glow.scale.set(4.5, 4.5, 1); mesh.add(glow);
  scene.add(mesh);
  const p = { ...o, life: 6, age: 0, mesh };
  projectiles.push(p);
  return p;
}
function addOil(o) {
  const mesh = new THREE.Group();
  mesh.add(new THREE.Mesh(oilGeo, oilMat));
  const sign = new THREE.Sprite(warnMat);
  sign.scale.set(1.6, 1.6, 1); sign.position.y = 2.6;
  mesh.add(sign);
  scene.add(mesh);
  const h = { ...o, age: 0, mesh };
  hazards.push(h);
  return h;
}
function removeById(list, id) {
  const i = list.findIndex((x) => x.id === id);
  if (i >= 0) { scene.remove(list[i].mesh); list.splice(i, 1); }
}
function useItem(k) {
  if (!k.item || k.itemRoll > 0) return;
  const it = k.item;
  if (it === 'turbo' || it === 'turbo3') giveBoost(k, 1.25);
  else if (it === 'orbe') {
    const p = addOrb({ id: newObjId(), s: wrapS(k.s + 3.5 * Math.cos(k.psi)), d: k.d, psi: k.psi, v: Math.max(k.v + 38, 86), owner: k, local: true });
    netEv({ k: 'orb', id: p.id, o: k.id, s: p.s, d: p.d, psi: p.psi, v: p.v, ts: online ? Math.round(stepClock) : 0 });
    if (k === camTarget()) Snd.tone(600, 0.25, 'triangle', 0.12, 1200);
  } else if (it === 'oleo') {
    const h = addOil({ id: newObjId(), s: wrapS(k.s - 4.5), d: k.d, owner: k, local: true });
    netEv({ k: 'oil', id: h.id, o: k.id, s: h.s, d: h.d });
    if (k === camTarget()) Snd.noise(0.3, 0.2, 300, 1.5);
  }
  k.uses--;
  if (k.uses <= 0) k.item = null;
  k.itemT = 0;
}

// =====================================================================
//  ENTRADA
// =====================================================================
const keys = new Set();
let itemPressed = false;
const touch = { left: false, right: false, drift: false, brake: false, active: false };
// toque mais curto que um frame (comum com fps baixo): a tecla/botão solto antes de algum step rodar
// continua valendo até o fim do próximo frame, senão o pulo/drift some. inputSeen() é chamado após os steps.
const keyFresh = new Set(), keyUpLate = new Set();
const TOUCH_KEYS = ['left', 'right', 'drift', 'brake'];
const touchFresh = { left: false, right: false, drift: false, brake: false }, touchUpLate = { ...touchFresh };
const lateUp = (c) => keys.delete(c);
function inputSeen() {
  keyFresh.clear();
  if (keyUpLate.size) { keyUpLate.forEach(lateUp); keyUpLate.clear(); }
  for (let i = 0; i < TOUCH_KEYS.length; i++) {
    const k = TOUCH_KEYS[i];
    if (touchUpLate[k]) { touch[k] = false; touchUpLate[k] = false; }
    touchFresh[k] = false;
  }
}
addEventListener('keydown', (e) => {
  if (e.target instanceof HTMLInputElement) return; // digitando nome/código
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys.add(e.code); keyFresh.add(e.code); keyUpLate.delete(e.code);
  if (e.code === 'KeyE' || e.code === 'KeyX' || e.code === 'KeyQ' || e.code === 'ControlLeft') itemPressed = true;
  if (e.code === 'KeyP' || e.code === 'Escape') togglePause();
  if (e.code === 'KeyM') Snd.toggle();
});
addEventListener('keyup', (e) => { if (keyFresh.has(e.code)) keyUpLate.add(e.code); else keys.delete(e.code); });
addEventListener('blur', () => keys.clear());

function bindTouch(id, key, onDown) {
  const el = document.getElementById(id);
  el.addEventListener('pointerdown', (e) => { e.preventDefault(); el.setPointerCapture?.(e.pointerId); touch.active = true; if (key) { touch[key] = true; touchFresh[key] = true; touchUpLate[key] = false; } el.classList.add('on'); onDown?.(); });
  const up = () => { if (key) { if (touchFresh[key]) touchUpLate[key] = true; else touch[key] = false; } el.classList.remove('on'); };
  el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up); el.addEventListener('lostpointercapture', up);
}
bindTouch('tLeft', 'left'); bindTouch('tRight', 'right'); bindTouch('tDrift', 'drift'); bindTouch('tBrake', 'brake');
bindTouch('tItem', null, () => { itemPressed = true; });
bindTouch('tPause', null, () => togglePause());

// controle: lido a cada sub-passo, então sem alocação (objeto de saída reutilizado, sem spread/closure)
const pad = { steer: 0, gas: false, brake: false, drift: false, item: false, start: false };
const padBtn = (gp, i) => { const b = gp.buttons[i]; return !!(b && (b.pressed || b.value > 0.4)); };
function readPad() {
  if (!navigator.getGamepads) return null;
  const list = navigator.getGamepads();
  let gp = null;
  for (let i = 0; i < list.length; i++) if (list[i] && list[i].connected) { gp = list[i]; break; }
  if (!gp) return null;
  let ax = gp.axes[0] || 0;
  if (Math.abs(ax) < 0.18) ax = 0;
  const item = padBtn(gp, 4) || padBtn(gp, 2), start = padBtn(gp, 9);
  if (item && !pad.item) itemPressed = true;
  if (start && !pad.start) togglePause();
  pad.steer = ax; pad.gas = padBtn(gp, 0) || padBtn(gp, 7); pad.brake = padBtn(gp, 1) || padBtn(gp, 6);
  pad.drift = padBtn(gp, 5); pad.item = item; pad.start = start;
  return pad;
}

function playerInput() {
  const inp = player.inp;
  const pad = readPad();
  let steer = 0;
  if (keys.has('ArrowLeft') || keys.has('KeyA') || touch.left) steer -= 1;
  if (keys.has('ArrowRight') || keys.has('KeyD') || touch.right) steer += 1;
  if (pad && pad.steer) steer = pad.steer;
  inp.steer = clamp(steer, -1, 1);
  inp.gas = keys.has('ArrowUp') || keys.has('KeyW') || (touch.active && !touch.brake) || (pad && pad.gas) ? 1 : 0;
  inp.brake = keys.has('ArrowDown') || keys.has('KeyS') || touch.brake || (pad && pad.brake) ? 1 : 0;
  inp.drift = keys.has('Space') || keys.has('ShiftLeft') || keys.has('ShiftRight') || touch.drift || !!(pad && pad.drift);
  // online não existe pausa de verdade: com o menu aberto o kart só fica sem comando
  if (online && online.menuOpen) { inp.steer = 0; inp.gas = 0; inp.brake = player.v > 1 ? 1 : 0; inp.drift = false; }
  return inp;
}

// =====================================================================
//  IA
// =====================================================================
function turnRate(k) {
  const spd = Math.abs(k.v);
  let t = 1.75 * Math.min(1, spd / 8) * (1 - 0.22 * Math.min(1, spd / (CC[ccSel] * k.skill)));
  if (k.drift) t *= 1.3;
  if (k.h > 0) t *= 0.6;
  return t;
}
function aiInput(k, dt) {
  const inp = k.inp;
  frameAt(k.s + 24, FA);
  frameAt(k.s, FR);
  k.laneT -= dt;
  if (k.laneT < 0) { k.laneT = 2 + Math.random() * 3; k.lane = (Math.random() * 2 - 1) * 7; }
  let target = k.lane - clamp(FA.k * 520, -7, 7);
  for (const h of hazards) {
    const ds = sDelta(k.s, h.s);
    if (ds > 0 && ds < 40 && Math.abs(h.d - target) < 4.5) target = h.d + (target >= h.d ? 5.5 : -5.5);
  }
  for (const o of karts) {
    if (o === k) continue;
    const ds = sDelta(k.s, o.s);
    if (ds > 0 && ds < 9 && Math.abs(o.d - k.d) < 2.6) target += k.d >= o.d ? 3 : -3;
  }
  // obstáculos: desvia pelo lado livre, prevendo onde o bloco móvel vai estar quando chegar
  for (let i = 0; i < OBST.length; i++) {
    const o = OBST[i], ds = sDelta(k.s, o.s);
    if (ds < -2 || ds > 60) continue;
    const od = obstD(o, worldT + Math.max(0, ds) / Math.max(15, k.v)), m = o.hw + 3.3;
    if (Math.abs(od - target) >= m) continue;
    let c = target >= od ? od + m : od - m;
    if (Math.abs(c) > HALF - 3) c = c > od ? od - m : od + m;
    target = c;
  }
  // salto: mira no pad antes da rampa
  for (let i = 0; i < JUMPS.length; i++) {
    const ds = sDelta(k.s, JUMPS[i].lip);
    if (ds > 0 && ds < 200) target = clamp(target, JUMPS[i].padD - 6, JUMPS[i].padD + 6);
  }
  target = clamp(target, -HALF + 3, HALF - 3);
  const psiDes = Math.atan2(target - k.d, 16);
  const steer = ((psiDes - k.psi) * 3.2 - FR.k * k.v * Math.cos(k.psi)) / Math.max(0.3, turnRate(k));
  inp.steer = clamp(steer, -1, 1);
  inp.gas = 1; inp.brake = 0; inp.drift = false;
  if (Math.abs(FA.k) > 0.008 && k.spin <= 0 && Math.random() < dt * 0.22) giveBoost(k, 0.55);
  // itens
  if (k.item && k.itemRoll <= 0) {
    k.itemT += dt;
    if (k.item === 'turbo' || k.item === 'turbo3') { if (k.itemT > 0.7 && Math.abs(FA.k) < 0.006) useItem(k); }
    else if (k.item === 'orbe') {
      const tgt = karts.some((o) => { if (o === k) return false; const ds = sDelta(k.s, o.s); return ds > 6 && ds < 70 && Math.abs(o.d - k.d) < 3.5; });
      if (tgt || k.itemT > 9) useItem(k);
    } else if (k.item === 'oleo') {
      const behind = karts.some((o) => { if (o === k) return false; const ds = sDelta(o.s, k.s); return ds > 4 && ds < 30; });
      if ((behind && k.itemT > 1.5) || k.itemT > 7) useItem(k);
    }
  }
  return inp;
}

// =====================================================================
//  FÍSICA DO KART (no espaço da pista: s = distância, d = lateral)
// =====================================================================
const NOINP = { steer: 0, gas: 0, brake: 0, drift: false };
const driftTier = (c) => (c >= 2.6 ? 3 : c >= 1.6 ? 2 : c >= 0.75 ? 1 : 0);
function updateKart(k, inp, dt) {
  if (k.falling > 0) { updateFall(k, dt); return; }
  const base = CC[ccSel] * k.skill;
  let vmax = base;
  if (k.spin > 0) { k.spin -= dt; k.spinAng += dt * 15 * Math.max(0.35, k.spin); inp = NOINP; if (k.spin <= 0) k.spinAng = 0; }
  if (k.boost > 0) { k.boost -= dt; vmax = base * 1.33; }
  k.bumpCd -= dt;

  // no ar (salto) a velocidade fica congelada: sem tração, sem freio
  if (!k.air) {
    if (k.boost > 0 && k.v < vmax) k.v += 46 * dt;
    if (inp.gas && !inp.brake) { if (k.v < vmax) k.v += (k.v < 0 ? 40 : 30 * (1 - Math.max(0, k.v / vmax) ** 2)) * dt; }
    else if (inp.brake) { k.v -= (k.v > 0 ? 52 : 18) * dt; if (k.v < -15) k.v = -15; }
    else k.v -= Math.sign(k.v) * Math.min(Math.abs(k.v), 10 * dt);
    if (k.v > vmax) k.v -= Math.min(k.v - vmax, (k.v - vmax) * 1.3 * dt + 5 * dt);
  }

  // pulo / derrapagem
  if (inp.drift && !k.driftHeld && !k.air && k.h <= 0 && k.v > 8 && k.spin <= 0) { k.vh = 6.8; k.h = 0.001; k.hopped = true; if (k === camTarget()) Snd.tone(220, 0.12, 'square', 0.06, 330); }
  k.driftHeld = inp.drift;
  if (k.h > 0 && !k.air) {
    k.h += k.vh * dt; k.vh -= 38 * dt;
    if (k.h <= 0) {
      k.h = 0; k.vh = 0;
      if (k.hopped && inp.drift && Math.abs(inp.steer) > 0.2 && k.v > 15) { k.drift = Math.sign(inp.steer); k.driftCharge = 0; }
      k.hopped = false;
    }
  }
  let steer = inp.steer;
  if (k.drift) {
    if (!inp.drift || k.v < 10 || k.spin > 0) {
      const tier = driftTier(k.driftCharge);
      if (tier > 0 && k.spin <= 0) giveBoost(k, [0, 0.55, 1.0, 1.6][tier]);
      k.drift = 0; k.driftCharge = 0;
    } else {
      steer = k.drift * (0.6 + 0.45 * inp.steer * k.drift);
      const before = driftTier(k.driftCharge);
      k.driftCharge += dt * (0.75 + 0.65 * Math.max(0, inp.steer * k.drift));
      if (driftTier(k.driftCharge) > before && k === camTarget()) Snd.tone(500 + before * 220, 0.12, 'triangle', 0.08);
    }
  }
  k.steerVis += (steer - k.steerVis) * Math.min(1, dt * 10);
  k.psi += steer * turnRate(k) * dt * (k.v >= 0 ? 1 : -1);

  frameAt(k.s, FR);
  const denom = Math.max(0.35, 1 + FR.k * k.d);
  const ds = k.v * Math.cos(k.psi) * dt / denom;
  k.s = wrapS(k.s + ds);
  k.prog += ds;
  k.d += k.v * Math.sin(k.psi) * dt;
  k.psi += FR.k * ds;
  if (k.drift) k.d -= k.drift * Math.abs(k.v) * 0.05 * dt;

  const lim = HALF - 1.5;
  if (Math.abs(k.d) > lim) {
    const side = Math.sign(k.d);
    k.d = side * lim;
    const into = Math.sin(k.psi) * side;
    if (into > 0) {
      const impact = into * Math.abs(k.v);
      if (impact > 7) k.wallHits = (k.wallHits || 0) + 1;
      k.v *= 1 - Math.min(0.45, into * 0.75);
      k.psi = Math.atan2(-Math.sin(k.psi) * 0.3, Math.cos(k.psi));
      if (impact > 7) {
        for (let i = 0; i < 8; i++) spawn(_v3.copy(k.wP).addScaledVector(k.wX, -side * 1.2).addScaledVector(k.wU, 0.6),
          _v2.set(Math.random() - 0.5, Math.random(), Math.random() - 0.5).multiplyScalar(10).addScaledVector(k.wF, k.v * 0.5), SPARK_COL, 0.4);
        if (k === camTarget() && k.bumpCd <= 0) { Snd.noise(0.18, 0.25, 2500, 1); k.bumpCd = 0.25; }
      }
    }
  }
  k.psi = wrapAng(k.psi);

  if (JUMPS.length) updateJump(k, dt);
  else k.y = k.h;
  if (OBST.length) hitObstacles(k);
  if (k.falling > 0) return;

  // boost pads
  if (k.h < 1) for (const p of PADS) {
    if (Math.abs(sDelta(p.s, k.s)) < p.len / 2 && Math.abs(k.d - p.d) < p.w / 2 && k.boost < p.boost - 0.2) giveBoost(k, p.boost);
  }
  // caixas
  for (let bi = 0; bi < boxes.length; bi++) {
    const b = boxes[bi];
    if (b.off > 0 || k.h > 3) continue;
    if (Math.abs(sDelta(b.s, k.s)) < 2.6 && Math.abs(k.d - b.d) < 2.4) {
      b.off = 2.5; b.mesh.visible = false;
      netEv({ k: 'box', i: bi });
      for (let i = 0; i < 14; i++) spawn(b.mesh.position, _v2.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(18), TIER_COL[1 + (i % 3)], 0.6);
      if (!k.item && k.itemRoll <= 0) {
        k.itemRoll = 1.1; k.pending = rollItem(k);
        if (k === camTarget()) Snd.tone(880, 0.1, 'square', 0.08, 1320);
      }
    }
  }
  if (k.itemRoll > 0) {
    k.itemRoll -= dt;
    if (k.itemRoll <= 0) { k.item = k.pending; k.uses = ITEMS[k.item].uses; k.itemT = 0; if (k === camTarget()) Snd.tone(1320, 0.15, 'triangle', 0.1); }
  }
  // voltas
  const lapNow = Math.floor(k.prog / N);
  if (lapNow > k.maxLap && lapNow < LAPS) {
    k.maxLap = lapNow;
    if (k === player && state === 'race') {
      if (lapNow === LAPS - 1) { showMsg('VOLTA FINAL!', 1800); Snd.tone(660, 0.12); setTimeout(() => Snd.tone(990, 0.3), 140); }
      else { showMsg(`VOLTA ${lapNow + 1}`, 1400); Snd.tone(880, 0.2); }
    }
  }
  if (!k.finished && k.prog >= LAPS * N && state !== 'attract') {
    k.finished = true; k.finishTime = raceTime; finishOrder.push(k);
    if (k === player) {
      state = 'finished'; player.auto = true; player.baseSkill = 0.96;
      if (online) online.net.send({ t: 'fin' });
      const pos = rankOf(player);
      showMsg(pos === 1 ? '🏆 1º LUGAR!' : `CHEGADA! ${pos}º`, 3000);
      Snd.tone(523, 0.15); setTimeout(() => Snd.tone(659, 0.15), 150); setTimeout(() => Snd.tone(784, 0.4), 300);
      resultsTimer = 3;
    }
  }
  if (state === 'attract' && k.prog >= LAPS * N) k.prog -= LAPS * N;
}

// ---- saltos -----------------------------------------------------------
// k.gy = altura do chão sob o kart (rampas), k.h = pulinho sobre o chão, k.y = altura final (desenho/rede).
// No ar: k.air = salto atual, k.ah/k.avh = altura/velocidade vertical do voo balístico.
function updateJump(k, dt) {
  const g = groundAt(k.s), gap = g !== g;
  if (!k.air) {
    if (!gap) { k.gy = g; k.y = g + k.h; return; }
    // passou da borda: decola com parte da velocidade virando subida
    k.air = jumpAt(k.s);
    k.ah = k.gy + k.h;
    k.avh = k.vh + JUMP_K * Math.max(0, k.v * Math.cos(k.psi));
    k.h = 0; k.vh = 0; k.hopped = false; k.drift = 0; k.driftCharge = 0; k.wasGap = true;
    if (k === camTarget()) Snd.noise(0.35, 0.18, 1400, 0.5);
  }
  const j = k.air;
  k.ah += k.avh * dt;
  k.avh -= jumpG(j) * dt;
  if (gap) {
    if (k.ah < -1.2) startFall(k, j);
  } else if (k.ah <= g) {
    if (k.wasGap && k.ah < g - 0.9) {
      // chegou baixo demais: bateu na frente da rampa de pouso
      const back = wrapS(j.s1 - 1.5);
      k.prog += sDelta(k.s, back); k.s = back;
      startFall(k, j);
    } else land(k, g);
  }
  k.wasGap = gap;
  if (k.air) { k.h = Math.max(0.01, k.ah - (gap ? 0 : g)); k.y = k.ah; }
}
function land(k, g) {
  const impact = -k.avh;
  k.air = null; k.gy = g; k.h = 0; k.vh = 0; k.y = g;
  if (k.wP.distanceToSquared(camera.position) < 160 * 160) {
    for (let i = 0; i < 12; i++) spawn(_v3.copy(k.wP).addScaledVector(k.wX, (Math.random() - 0.5) * 3),
      _v2.set(Math.random() - 0.5, Math.random() * 0.6, Math.random() - 0.5).multiplyScalar(14).addScaledVector(k.wF, k.v * 0.4), SPARK_COL, 0.45);
  }
  if (k === camTarget()) Snd.noise(0.25, Math.min(0.4, 0.1 + impact * 0.01), 500, 1);
}
function startFall(k, j) {
  k.falling = 1.5; k.fallJ = j; k.air = j;
  k.v *= 0.6; k.boost = 0; k.drift = 0; k.driftCharge = 0;
  if (k === camTarget()) { showMsg('SEM IMPULSO! 🔥 Use o boost', 1800); Snd.noise(0.8, 0.3, 260, 0.6); }
}
function updateFall(k, dt) {
  k.falling -= dt;
  k.ah += k.avh * dt; k.avh -= 34 * dt;
  k.v *= Math.exp(-dt * 1.5);
  const ns = wrapS(k.s + k.v * Math.cos(k.psi) * dt);
  if (isGap(ns)) { k.prog += sDelta(k.s, ns); k.s = ns; }
  k.y = k.ah; k.h = 0.01;
  k.spinAng += dt * 5;
  if (k.falling <= 0) respawnAfterFall(k);
}
function respawnAfterFall(k) {
  const j = k.fallJ, ns = wrapS(j.lip - j.padOff - 90); // volta antes do pad: dá pra tentar de novo
  k.prog += sDelta(k.s, ns); k.s = ns;
  k.d = j.padD; k.psi = 0; k.v = CC[ccSel] * 0.4;
  k.air = null; k.falling = 0; k.wasGap = false;
  k.gy = 0; k.h = 0; k.vh = 0; k.ah = 0; k.avh = 0; k.y = 0;
  k.spin = 0; k.spinAng = 0; k.drift = 0; k.driftCharge = 0; k.boost = 0;
}

// ---- obstáculos ------------------------------------------------------
// Caixas no espaço da pista. Lateral = só desloca; de frente = volta pra fora e perde a velocidade.
function hitObstacles(k) {
  if (k.falling > 0) return;
  for (let i = 0; i < OBST.length; i++) {
    const o = OBST[i];
    if (k.y > o.h - 0.3) continue;
    const ds = sDelta(o.s, k.s);
    const ex = o.hl + 1.7 - Math.abs(ds);
    if (ex <= 0) continue;
    const od = obstD(o), dd = k.d - od;
    const ey = o.hw + 1.15 - Math.abs(dd);
    if (ey <= 0) continue;
    const sd = dd >= 0 ? 1 : -1, side = od + sd * (o.hw + 1.15);
    if (ey < ex && Math.abs(side) <= LIM) {
      k.d = side; k.v *= 0.985;
      if (Math.sin(k.psi) * sd < 0) k.psi *= 0.6;
      continue;
    }
    const ss = ds >= 0 ? 1 : -1, ns = wrapS(o.s + ss * (o.hl + 1.7));
    k.prog += sDelta(k.s, ns); k.s = ns;
    const impact = Math.abs(k.v);
    if (-ss * k.v > 0) { k.v = -k.v * 0.15; k.psi = wrapAng(k.psi + sd * 0.45); }
    if (impact > 12) {
      k.wallHits = (k.wallHits || 0) + 1;
      for (let n = 0; n < 10; n++) spawn(_v3.copy(k.wP).addScaledVector(k.wF, 1.8).addScaledVector(k.wU, 0.8),
        _v2.set(Math.random() - 0.5, Math.random(), Math.random() - 0.5).multiplyScalar(12), SPARK_COL, 0.45);
      if (k === camTarget() && k.bumpCd <= 0) { Snd.noise(0.25, 0.35, 700, 1); k.bumpCd = 0.3; }
    }
  }
}

function ranking() {
  return [...karts].sort((a, b) => {
    if (a.finished && b.finished) return a.finishTime - b.finishTime;
    if (a.finished) return -1;
    if (b.finished) return 1;
    return b.prog - a.prog;
  });
}

function collideKarts() {
  for (let i = 0; i < karts.length; i++) for (let j = i + 1; j < karts.length; j++) {
    const a = karts[i], b = karts[j];
    const ds = sDelta(a.s, b.s), dd = b.d - a.d;
    if (Math.abs(ds) < 3.4 && Math.abs(dd) < 2.3 && Math.abs(a.y - b.y) < 1.5) {
      // cada cliente só empurra os karts que ele simula; o outro lado faz a sua metade
      const ov = 2.3 - Math.abs(dd), sg = Math.sign(dd) || 1;
      if (a.local) a.d -= sg * ov * 0.5;
      if (b.local) b.d += sg * ov * 0.5;
      const back = ds > 0 ? a : b;
      if (back.local) back.v *= 0.985;
      if ((a === camTarget() || b === camTarget()) && a.bumpCd <= 0) { Snd.noise(0.12, 0.2, 400, 1); a.bumpCd = 0.3; }
    }
  }
}

function moveOrb(p, dt) {
  frameAt(p.s, FR);
  const ds = p.v * Math.cos(p.psi) * dt;
  p.s = wrapS(p.s + ds);
  p.d += p.v * Math.sin(p.psi) * dt;
  p.psi += FR.k * ds;
  if (Math.abs(p.d) > HALF - 1.2) { p.d = Math.sign(p.d) * (HALF - 1.2); p.psi = Math.atan2(-Math.sin(p.psi), Math.cos(p.psi)); }
}
function updateProjectiles(dt) {
  for (let n = projectiles.length - 1; n >= 0; n--) {
    const p = projectiles[n];
    p.life -= dt; p.age += dt;
    moveOrb(p, dt);
    let hit = false;
    // quem decide se levou o orbe é o cliente que simula a vítima (nada de "tomei sem encostar")
    for (const k of karts) {
      if (!k.local || (k === p.owner && p.age < 0.5)) continue;
      if (Math.abs(sDelta(p.s, k.s)) < 2.4 && Math.abs(p.d - k.d) < 2.1 && k.h < 2) {
        spinOut(k, 'orbe', p.owner); hit = true;
        netEv({ k: 'hit', v: k.id, by: p.owner.id, c: 'orbe', pid: p.id });
        break;
      }
    }
    // orbe x óleo: decide quem lançou o orbe
    for (let m = hazards.length - 1; m >= 0 && !hit && p.local; m--) {
      const h = hazards[m];
      if (Math.abs(sDelta(p.s, h.s)) < 2 && Math.abs(p.d - h.d) < 2.4) {
        netEv({ k: 'pop', pid: p.id, hid: h.id });
        scene.remove(h.mesh); hazards.splice(m, 1); hit = true;
      }
    }
    if (hit || p.life <= 0) {
      frameAt(p.s, FR);
      for (let i = 0; i < 16; i++) spawn(_v3.copy(FR.p).addScaledVector(FR.r, p.d).addScaledVector(FR.u, 1),
        _v2.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(20), new THREE.Color(0x5bff8a), 0.5);
      scene.remove(p.mesh); projectiles.splice(n, 1);
      continue;
    }
    frameAt(p.s, FR);
    p.mesh.position.copy(FR.p).addScaledVector(FR.r, p.d).addScaledVector(FR.u, 0.95);
    frameQuat(FR, p.mesh.quaternion);
    p.mesh.children[1].rotation.z += dt * 10;
    if (p.mesh.position.distanceToSquared(camera.position) < 200 * 200)
      spawn(p.mesh.position, _v2.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(3), ORB_COL, 0.35);
  }
  for (let m = hazards.length - 1; m >= 0; m--) {
    const h = hazards[m];
    h.age += dt;
    let hit = false;
    for (const k of karts) {
      if (!k.local || (k === h.owner && h.age < 1.2)) continue;
      if (Math.abs(sDelta(h.s, k.s)) < 2.3 && Math.abs(h.d - k.d) < 2.5 && k.h < 1) {
        spinOut(k, 'oleo', h.owner); hit = true;
        netEv({ k: 'hit', v: k.id, by: h.owner.id, c: 'oleo', hid: h.id });
        break;
      }
    }
    if (hit || h.age > 40) { scene.remove(h.mesh); hazards.splice(m, 1); continue; }
    frameAt(h.s, FR);
    h.mesh.position.copy(FR.p).addScaledVector(FR.r, h.d).addScaledVector(FR.u, 0.07);
    frameQuat(FR, h.mesh.quaternion);
  }
}

function rubberBand() {
  // referência: o humano mais adiantado que ainda corre (offline = você)
  let ref = player;
  if (online) for (const h of karts) if (h.human && !h.finished && h.prog > ref.prog) ref = h;
  for (const k of karts) {
    if (!k.local || !k.auto || k === player && state !== 'finished') continue;
    if (state === 'attract') { k.skill = k.baseSkill; continue; }
    const gap = ref.prog - k.prog;
    let mul = 1;
    if (gap > 0) mul += Math.min(0.12, gap / 1400);
    else mul -= Math.min(0.07, -gap / 2600);
    k.skill = k.baseSkill * mul;
  }
}

// =====================================================================
//  REDE: karts remotos (dead reckoning + correção suave)
// =====================================================================
// O estado recebido é projetado pela idade do pacote até o instante da simulação local (simClock),
// e o kart desenhado converge pra ele com uma mola criticamente amortecida: sem teleporte, sem atraso
// de buffer e sem tranco de velocidade quando chega pacote novo.
//
// simClock = horário do servidor que corresponde ao estado simulado agora (timestamp do frame + offset).
// Quem envia carimba com ele e quem recebe projeta até ele. Usar o "agora" da chegada da mensagem
// (como era antes) errava até 1 frame por pacote: ~0,8 m a 180 km/h, 30x por segundo = tremedeira.
let simClock = 0;
// relógio do servidor no sub-passo que está rodando agora (ms). O frame divide o dt em sub-passos e cada um
// tem o seu instante: obstáculo, cronômetro e carimbo de evento ficam no mesmo tempo que o kart.
let stepClock = 0;
const NET_W = 10;         // rigidez da mola de correção (rad/s): ~0,4 s pra absorver um erro
const NET_HOLD = 0.8;     // sem pacote por mais que isso, o kart para de ser projetado
const NET_FOLLOW = 0.35;  // depois disso sem pacote, a projeção vai alinhando o kart com a pista

// Diagnóstico de rede: F3 (ou ?netdebug na URL) mostra fps, ping, buracos entre pacotes e a correção
// média aplicada nos karts remotos. Só contadores numéricos (sem alocação); o texto atualiza 1x/s.
const netStat = {
  on: new URLSearchParams(location.search).has('netdebug'), el: null, acc: 0,
  frames: 0, frameMax: 0, pk: 0, lastArr: 0, gapMax: 0, err: 0, errN: 0,
  toggle() {
    this.on = !this.on;
    if (!this.el) {
      this.el = document.createElement('div');
      this.el.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:50;padding:6px 10px;border-radius:8px;background:rgba(0,0,0,.65);color:#9ff;font:12px/1.45 ui-monospace,monospace;white-space:pre;pointer-events:none';
      document.body.append(this.el);
    }
    this.el.hidden = !this.on;
    // começa a janela do zero ao ligar (senão a 1ª leitura soma tudo desde o load)
    this.acc = this.frames = this.frameMax = this.pk = this.gapMax = this.err = this.errN = this.lastArr = 0;
  },
  arrive(t) { if (!this.on) return; if (this.lastArr && t - this.lastArr > this.gapMax) this.gapMax = t - this.lastArr; this.lastArr = t; this.pk++; },
  frame(dt) {
    if (!this.on) return;
    if (!this.el) { this.on = false; this.toggle(); }
    this.frames++; if (dt > this.frameMax) this.frameMax = dt;
    this.acc += dt;
    if (this.acc < 1) return;
    const net = online && online.net;
    this.el.textContent =
      `fps ${Math.round(this.frames / this.acc)}  pior frame ${Math.round(this.frameMax * 1000)} ms\n` +
      (net ? `ping ${Math.round(net.rtt)} ms  relógio ${(net.target - net.offset).toFixed(1)} ms a ajustar\n` +
        `pacotes ${Math.round(this.pk / this.acc)}/s  maior buraco ${Math.round(this.gapMax)} ms\n` +
        `correção média ${(this.errN ? this.err / this.errN : 0).toFixed(2)} m` : 'offline');
    this.acc = 0; this.frames = 0; this.frameMax = 0; this.pk = 0; this.gapMax = 0; this.err = 0; this.errN = 0;
  },
};
addEventListener('keydown', (e) => { if (e.code === 'F3') { e.preventDefault(); netStat.toggle(); } });
const LIM = HALF - 1.5;
function advanceNet(n, dt) {
  // dt negativo volta no tempo (pacote carimbado depois do último frame daqui, comum em rede local)
  const sg = dt < 0 ? -1 : 1;
  dt *= sg;
  while (dt > 1e-4) {
    const h = Math.min(dt, 1 / 30) * sg;
    dt -= h * sg;
    const ds = n.v * Math.cos(n.psi) * h / Math.max(0.35, 1 + curvAt(n.s) * n.d);
    n.s = wrapS(n.s + ds);
    n.prog += ds;
    n.d = clamp(n.d + n.v * Math.sin(n.psi) * h, -LIM, LIM);
  }
}
const SNAP_HZ = 30;
const r3 = (x) => Math.round(x * 1000) / 1000;
// [id, s, d, psi, v, y, drift, driftCharge, boost, spin, steerVis, prog, finishTime|-1]
// y = altura total sobre a pista (pulinho + rampa + voo; negativa quando cai no vão)
function snapOf(k) {
  return [k.id, r3(k.s), r3(k.d), r3(k.psi), r3(k.v), r3(k.y), k.drift, r3(k.driftCharge), r3(Math.max(0, k.boost)),
    r3(Math.max(0, k.spin)), r3(k.steerVis), r3(k.prog), k.finished ? r3(k.finishTime) : -1];
}
let sendAcc = 0;
function sendSnapshots(dt) {
  sendAcc += dt;
  if (sendAcc < 1 / SNAP_HZ) return;
  sendAcc %= 1 / SNAP_HZ;
  const list = [];
  for (const k of karts) if (k.local) list.push(snapOf(k));
  if (list.length) online.net.send({ t: 'st', ts: Math.round(simClock), k: list });
}
function onSnapshot(m) {
  if (!Array.isArray(m.k)) return;
  netStat.arrive(performance.now());
  const age = clamp((simClock - m.ts) / 1000, -0.1, 0.3);
  for (const a of m.k) {
    const k = allKarts[a[0]];
    if (!k || !k.active || k.local) continue;
    const n = k.net;
    if (m.ts <= n.ts) continue; // chegou depois de um mais novo: já está superado
    n.ts = m.ts;
    n.s = a[1]; n.d = a[2]; n.psi = a[3]; n.v = a[4]; n.h = a[5]; n.st = a[10]; n.prog = a[11];
    advanceNet(n, age);
    n.age = age;
    if (!n.has) { n.has = true; n.es = n.ed = n.ep = n.vs = n.vd = n.vp = 0; k.s = n.s; k.d = n.d; k.psi = n.psi; k.prog = n.prog; }
    else {
      // erro entre o que está desenhado e o estado novo. A velocidade do erro (vs/vd/vp) é mantida,
      // então a correção não dá tranco (sobra só a mudança de v·cos psi do pacote, que é pequena);
      // a mola em updateRemote zera o erro.
      n.es = sDelta(n.s, k.s); n.ed = k.d - n.d; n.ep = wrapAng(k.psi - n.psi);
      if (Math.abs(n.es) > 30 || Math.abs(n.ed) > 12) n.es = n.ed = n.ep = n.vs = n.vd = n.vp = 0;
    }
    if (netStat.on) netStat.err += Math.abs(n.es) + Math.abs(n.ed), netStat.errN++;
    k.drift = a[6]; k.driftCharge = a[7]; k.boost = Math.max(0, a[8] - age);
    if (a[9] - age > k.spin) k.spin = a[9] - age;
    if (a[12] >= 0 && !k.finished) { k.finished = true; k.finishTime = a[12]; }
  }
}
function updateRemote(k, dt) {
  const n = k.net;
  if (!n.has) return;
  n.age += dt;
  if (n.age < NET_HOLD) {
    // pacote atrasado (Wi-Fi em rajada): segue projetando, e depois de um tempo alinha com a pista,
    // que é o palpite mais seguro numa corrida. Só congela se a conexão sumir de vez.
    if (n.age > NET_FOLLOW) n.psi *= Math.exp(-dt * 3);
    advanceNet(n, dt);
  }
  // mola criticamente amortecida no erro: some em ~0,4 s sem tranco. Euler semi-implícito, roda por sub-passo
  // (dt ≤ 1/60): estável enquanto NET_W·dt < ~0,8, ou seja, não suba NET_W acima de ~40.
  const w2 = NET_W * NET_W, w = 2 * NET_W;
  n.vs += (-w2 * n.es - w * n.vs) * dt; n.es += n.vs * dt;
  n.vd += (-w2 * n.ed - w * n.vd) * dt; n.ed += n.vd * dt;
  n.vp += (-w2 * n.ep - w * n.vp) * dt; n.ep += n.vp * dt;
  k.s = wrapS(n.s + n.es);
  k.prog = n.prog + n.es;
  k.d = clamp(n.d + n.ed, -LIM, LIM);
  k.psi = wrapAng(n.psi + n.ep);
  k.v = n.v;
  k.y += (n.h - k.y) * Math.min(1, dt * 20);
  const g = groundAt(k.s);
  k.h = Math.max(0, k.y - (g === g ? g : 0));
  k.steerVis += (n.st - k.steerVis) * Math.min(1, dt * 10);
  if (k.boost > 0) k.boost -= dt;
  if (k.spin > 0) { k.spin -= dt; k.spinAng += dt * 15 * Math.max(0.35, k.spin); if (k.spin <= 0) k.spinAng = 0; }
}
function netEv(e) { if (online) online.net.send({ t: 'ev', e }); }
function onNetEvent(m) {
  const e = m.e;
  if (!e || state === 'attract') return;
  const owner = allKarts[e.o];
  switch (e.k) {
    case 'orb': {
      if (!owner) return;
      const p = addOrb({ id: e.id, s: e.s, d: e.d, psi: e.psi, v: e.v, owner, local: false });
      // compensa o tempo que o pacote levou pra chegar
      let age = Number.isFinite(e.ts) ? clamp((simClock - e.ts) / 1000, 0, 0.4) : 0;
      p.life = 6 - age; p.age = age;
      while (age > 1e-4) { const h = Math.min(age, 1 / 60); age -= h; moveOrb(p, h); }
      break;
    }
    case 'oil': if (owner) addOil({ id: e.id, s: e.s, d: e.d, owner, local: false }); break;
    case 'box': { const b = boxes[e.i]; if (b) { b.off = 2.5; b.mesh.visible = false; } break; }
    case 'pop': removeById(projectiles, e.pid); removeById(hazards, e.hid); break;
    case 'hit': {
      if (e.pid) removeById(projectiles, e.pid);
      if (e.hid) removeById(hazards, e.hid);
      const v = allKarts[e.v];
      if (v && v.active && !v.local) spinOut(v, e.c, allKarts[e.by]);
      break;
    }
  }
}

// =====================================================================
//  VISUAL DOS KARTS
// =====================================================================
const _q = new THREE.Quaternion();
const SPARK_X = [-1.15, 1.15]; // faíscas da derrapagem, uma de cada lado
function placeKart(k, dt) {
  frameAt(k.s, FR);
  k.visDrift += (k.drift * 0.42 - k.visDrift) * Math.min(1, dt * 9);
  const ang = k.psi + k.visDrift + k.spinAng;
  k.wF.copy(FR.f).multiplyScalar(Math.cos(k.psi)).addScaledVector(FR.r, Math.sin(k.psi)).normalize();
  k.wU.copy(FR.u);
  _v1.copy(FR.f).multiplyScalar(Math.cos(ang)).addScaledVector(FR.r, Math.sin(ang)).normalize();
  k.wX.crossVectors(FR.u, _v1);
  _m4.makeBasis(k.wX, FR.u, _v1);
  const M = k.mesh;
  M.root.quaternion.setFromRotationMatrix(_m4);
  k.wP.copy(FR.p).addScaledVector(FR.r, k.d).addScaledVector(FR.u, k.y);
  M.root.position.copy(k.wP);
  M.body.rotation.z = -k.steerVis * 0.07 * Math.min(1, Math.abs(k.v) / 20);
  M.body.position.y = (M.hover ? 0.06 + Math.sin(worldT * 3 + k.id) * 0.05 : 0) + (k.boost > 0 ? Math.sin(performance.now() * 0.06) * 0.03 : 0);
  k.wheelRot += k.v * dt / 0.47;
  for (const w of M.wheels) w.rotation.x = k.wheelRot;
  for (const f of M.fronts) f.rotation.y = -k.steerVis * 0.45;
  M.setFlame(k.boost > 0 ? 0.8 + Math.random() * 0.5 : 0);
  // sombra no chão de verdade (rampa); no vão não tem chão
  const gS = JUMPS.length ? groundAt(k.s) : 0;
  M.shadow.visible = gS === gS && k.y - gS < 30;
  M.shadow.position.y = (gS === gS ? gS : 0) - k.y + 0.05;
  // nome em cima do kart: tamanho fixo na tela a partir de ~25m, some com a distância
  const dist2 = k.wP.distanceToSquared(camera.position);
  const tg = k.tag.spr;
  tg.visible = k !== camTarget() && dist2 < 320 * 320 && dist2 > 7 * 7;
  if (tg.visible) {
    const dist = Math.sqrt(dist2), sc = 0.9 * clamp(dist / 25, 1, 5);
    tg.position.copy(k.wP).addScaledVector(k.wU, 3.1);
    tg.scale.set(sc * TAG_W / TAG_H, sc, 1);
    tg.material.opacity = clamp((320 - dist) / 80, 0, 1);
  }
  // faíscas
  const near = dist2 < 160 * 160;
  if (near && k.drift && k.h <= 0 && !k.air) {
    const tier = driftTier(k.driftCharge);
    for (const sx of SPARK_X) {
      _v3.copy(k.wP).addScaledVector(k.wX, sx).addScaledVector(k.wU, 0.2).addScaledVector(_v1, -1.4);
      _v2.copy(k.wU).multiplyScalar(2 + Math.random() * 4).addScaledVector(k.wX, (Math.random() - 0.5) * 6 + k.drift * 4).addScaledVector(k.wF, k.v * 0.6);
      spawn(_v3, _v2, TIER_COL[tier], tier ? 0.32 : 0.22);
    }
  }
  if (near && k.boost > 0 && Math.random() < 0.7) {
    _v3.copy(k.wP).addScaledVector(k.wU, 0.95).addScaledVector(_v1, -2.6);
    _v2.copy(k.wU).multiplyScalar(Math.random() * 2).addScaledVector(k.wF, k.v * 0.75);
    spawn(_v3, _v2, TIER_COL[2], 0.25);
  }
}
function placeAll(dt) { for (const k of karts) placeKart(k, dt); }
function removeKart(k) {
  k.active = false; k.mesh.root.visible = false; k.tag.spr.visible = false;
  const i = karts.indexOf(k);
  if (i >= 0) karts.splice(i, 1);
  $('posTot').textContent = '/' + karts.length;
}

// =====================================================================
//  CÂMERA
// =====================================================================
const camPos = new THREE.Vector3(), camUp = new THREE.Vector3(0, 1, 0), camFwd = new THREE.Vector3(0, 0, 1);
// A câmera vive em espaço de pista, como o kart: (s, d, altura) num frame da pista. Suavizar em XYZ do mundo
// fazia ela cortar caminho em linha reta e, em trecho torcido/espiral com o kart na borda, atravessar o asfalto
// e mostrar a pista por baixo. Aqui ela sempre fica acima da superfície do trecho em que está.
const cam = { s: 0, d: 0, h: 0, psi: 0, k: null, T: null };
const FC = newFrame(), FK = newFrame();
const CAM_DMAX = HALF + 2; // pode sair um pouco da borda (drift aberto), não muito
const CAM_FLOOR = 1.6;      // folga mínima entre a câmera e o asfalto (o near plane é 0.3)
let fovBoost = 0;
function camTarget() {
  if (state === 'attract') return performance.now() < showKartUntil ? player : ranking()[0];
  return player;
}
let debugCam = null; // { p: [x,y,z], l: [x,y,z] } -> câmera livre (prints/depuração)
function updateCamera(dt) {
  if (debugCam) {
    camera.position.set(...debugCam.p); camera.up.set(0, 1, 0); camera.lookAt(...debugCam.l);
    sky.position.copy(camera.position);
    return;
  }
  const k = camTarget();
  const att = state === 'attract';
  // direção para onde a câmera olha (relativa à pista): a do kart, ou a contrária se ele estiver de ré
  const psiT = k.psi + (k.v < -2 ? Math.PI : 0);
  let dist = att ? 15 : 8.6, hgt = att ? 6 : 3.5;
  if (state === 'countdown') { dist += cd * 3; hgt += cd * 2; }
  hgt += Math.max(0, k.y); // acompanha pulo/salto/rampa, mas não desce junto se ele cair no vão
  const snap = cam.k !== k || cam.T !== T;
  if (snap) cam.psi = psiT;
  else cam.psi = wrapAng(cam.psi + wrapAng(psiT - cam.psi) * (1 - Math.exp(-dt * (att ? 3 : 6))));
  const sT = wrapS(k.s - dist * Math.cos(cam.psi));
  // torção (roll) entre o trecho da câmera e o do kart: o asfalto longe do centro gira junto e a linha de
  // visão de um lado da pista até o kart passa por baixo dele. O centro quase não se mexe, então a câmera
  // chega pro meio conforme a pista torce. (r do kart · cima da câmera = seno do roll; pitch e yaw dão ~0.)
  frameAt(cam.s, FC); frameAt(k.s, FK);
  const twist = Math.min(1, Math.abs(FK.r.dot(FC.u)) / 0.35);
  const dT = clamp(k.d - dist * Math.sin(cam.psi), -CAM_DMAX, CAM_DMAX) * (1 - 0.85 * twist);
  if (snap || Math.abs(sDelta(cam.s, sT)) > 80) { cam.s = sT; cam.d = dT; cam.h = hgt; cam.k = k; cam.T = T; }
  else {
    const a = 1 - Math.exp(-dt * (att ? 2.5 : 9));
    cam.s = wrapS(cam.s + sDelta(cam.s, sT) * a);
    cam.d += (dT - cam.d) * a;
    cam.h += (hgt - cam.h) * a;
  }
  // piso rígido: nunca abaixo do chão sob a câmera (rampa de salto sobe até ~3 m; no vão não há chão)
  const gC = groundAt(cam.s), floor = (gC === gC ? Math.max(0, gC) : 0) + CAM_FLOOR;
  if (cam.h < floor) cam.h = floor;
  frameAt(cam.s, FC);
  camPos.copy(FC.p).addScaledVector(FC.r, cam.d).addScaledVector(FC.u, cam.h);
  const fw = k.v < -2 ? _v1.copy(k.wF).negate() : _v1.copy(k.wF);
  camFwd.lerp(fw, 1 - Math.exp(-dt * (att ? 3 : 6))).normalize();
  // "cima" da câmera: o da pista onde ela está, puxado para o do kart (sem lag grande, que entortava a vista)
  _v2.copy(FC.u).add(k.wU).normalize();
  camUp.lerp(_v2, 1 - Math.exp(-dt * 8)).normalize();
  camera.position.copy(camPos);
  camera.up.copy(camUp);
  _v3.copy(k.wP).addScaledVector(k.wU, 1.5).addScaledVector(camFwd, 5);
  camera.lookAt(_v3);
  fovBoost += ((k.boost > 0 ? 10 : 0) - fovBoost) * Math.min(1, dt * 4);
  const baseF = camera.aspect < 0.9 ? 82 : 70;
  if (Math.abs(camera.fov - (baseF + fovBoost)) > 0.05) { camera.fov = baseF + fovBoost; camera.updateProjectionMatrix(); }
  sky.position.copy(camera.position);
}

// =====================================================================
//  HUD
// =====================================================================
const $ = (id) => document.getElementById(id);
const hud = {
  root: $('hud'), lap: $('lap'), time: $('time'), posNum: $('posNum'), itemIcon: $('itemIcon'), itemCount: $('itemCount'),
  speed: $('speed'), drift: $('driftFill'), mini: $('mini'), msg: $('msg'), wrong: $('wrong'), boost: $('boostfx'),
};
const cache = {};
function setText(el, key, v) { if (cache[key] !== v) { cache[key] = v; el.textContent = v; } }
let msgTimer = 0;
function showMsg(t, ms) { hud.msg.textContent = t; hud.msg.classList.add('show'); clearTimeout(msgTimer); msgTimer = setTimeout(() => hud.msg.classList.remove('show'), ms); }
const fmt = (t) => { const m = Math.floor(t / 60), s = t - m * 60; return `${m}:${s.toFixed(2).padStart(5, '0')}`; };

const mini = hud.mini.getContext('2d');
const MM = 340;
const mmBase = document.createElement('canvas');
mmBase.width = mmBase.height = MM;
let mmMap = () => [0, 0];
function buildMinimap() {
  const span = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z) + 60;
  const sc = (MM - 40) / span, cx = CEN.x, cz = CEN.z;
  mmMap = (x, z) => [MM / 2 - (x - cx) * sc, MM / 2 - (z - cz) * sc];
  const g = mmBase.getContext('2d');
  g.clearRect(0, 0, MM, MM);
  g.lineJoin = g.lineCap = 'round';
  for (const [w, c] of [[16, 'rgba(0,0,0,.45)'], [9, '#e8eeff']]) {
    g.beginPath();
    for (let i = 0; i <= N; i += 6) { const j = i % N; const [x, y] = mmMap(T.pos[j * 3], T.pos[j * 3 + 2]); i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.closePath(); g.lineWidth = w; g.strokeStyle = c; g.stroke();
  }
  const [sx, sy] = mmMap(T.pos[0], T.pos[2]);
  g.fillStyle = '#ffcf3f'; g.fillRect(sx - 10, sy - 3, 20, 6);
}
function drawMini() {
  mini.clearRect(0, 0, MM, MM);
  mini.drawImage(mmBase, 0, 0);
  const order = [...karts].reverse();
  for (const k of order) {
    const [x, y] = mmMap(k.wP.x, k.wP.z);
    mini.beginPath(); mini.arc(x, y, k === player ? 13 : 8, 0, 6.283);
    mini.fillStyle = '#' + k.color.toString(16).padStart(6, '0'); mini.fill();
    mini.lineWidth = k === player ? 5 : 3; mini.strokeStyle = k === player ? '#fff' : '#1a2040'; mini.stroke();
  }
}
let miniT = 0, warnBeep = 0;
function updateHUD(dt) {
  if (state === 'attract') return;
  const k = player;
  const lap = clamp(Math.floor(k.prog / N) + 1, 1, LAPS);
  setText(hud.lap, 'lap', `VOLTA ${lap}/${LAPS}`);
  setText(hud.time, 'time', fmt(k.finished ? k.finishTime : raceTime));
  setText(hud.posNum, 'pos', `${rankOf(k)}º`);
  setText(hud.speed, 'spd', String(Math.round(Math.abs(k.v) * 3.6)));
  let icon = '', count = '';
  if (k.itemRoll > 0) { k.rollIcon += dt * 14; icon = ROULETTE[Math.floor(k.rollIcon) % 3]; }
  else if (k.item) { icon = ITEMS[k.item].icon; if (k.uses > 1) count = `x${k.uses}`; }
  setText(hud.itemIcon, 'icon', icon); setText(hud.itemCount, 'cnt', count);
  const tier = k.drift ? driftTier(k.driftCharge) : 0;
  const pct = k.drift ? Math.min(100, (k.driftCharge / 2.6) * 100) : 0;
  hud.drift.style.width = pct.toFixed(0) + '%';
  hud.drift.style.background = ['#9aa', '#3dc8ff', '#ff9a1f', '#d65bff'][tier];
  hud.boost.style.opacity = k.boost > 0 ? 1 : 0;
  const wrong = state === 'race' && k.v > 4 && Math.cos(k.psi) < -0.25;
  let danger = false;
  for (const p of projectiles) {
    if (p.owner === k && p.age < 0.5) continue;
    const behind = sDelta(p.s, k.s);
    if (behind > 3 && behind < 110 && Math.cos(p.psi) > 0) { danger = true; break; }
  }
  if (danger && !wrong) {
    setText(hud.wrong, 'warn', '⚠ ORBE CHEGANDO POR TRÁS!');
    warnBeep -= dt;
    if (warnBeep <= 0) { warnBeep = 0.35; Snd.tone(1250, 0.07, 'square', 0.07); }
  } else setText(hud.wrong, 'warn', '⟲ DIREÇÃO ERRADA');
  hud.wrong.classList.toggle('hidden', !(wrong || danger));
  miniT -= dt;
  if (miniT <= 0) { miniT = 1 / 20; drawMini(); }
}


// =====================================================================
//  MENUS
// =====================================================================
const panels = { menu: $('menu'), pause: $('pause'), results: $('results'), lobby: $('lobby') };
const touchUI = $('touch');
const hex = (c) => '#' + c.toString(16).padStart(6, '0');
const hideAll = () => { for (const p of Object.values(panels)) p.classList.add('hidden'); };
function syncCC() { document.querySelectorAll('.ccRow button').forEach((x) => x.classList.toggle('sel', +x.dataset.cc === ccSel)); }
document.querySelectorAll('.ccRow button').forEach((b) => b.addEventListener('click', () => { ccSel = +b.dataset.cc; syncCC(); sendOpts(); }));

// escolha de pista (menu e lobby). No menu, a corrida de demonstração ao fundo já mostra a pista.
let trackSel = 0;
try { trackSel = trackIdx(localStorage.getItem('orbita.track')); } catch { /* sem storage */ }
function syncTrackUI() {
  document.querySelectorAll('.trackRow button').forEach((b) => b.classList.toggle('sel', +b.dataset.i === trackSel));
  document.querySelectorAll('.trackDesc').forEach((d) => { d.textContent = TRACKS[trackSel].desc; });
}
function selectTrack(i) {
  trackSel = i;
  try { localStorage.setItem('orbita.track', TRACKS[i].id); } catch { /* sem storage */ }
  syncTrackUI();
  if (state === 'attract' && curTrack !== i) setupRace(true);
}
document.querySelectorAll('.trackRow').forEach((row) => TRACKS.forEach((t, i) => {
  const b = document.createElement('button');
  b.dataset.i = i; b.textContent = `${t.icon} ${t.name}`;
  b.addEventListener('click', () => { selectTrack(i); sendOpts(); });
  row.append(b);
}));
syncTrackUI();

// ---------------------------------------------------------------- garagem: kart + cor (menu e lobby)
// Lembrados neste navegador. Online a sala decide a cor (uma por jogador) e o kart vai no cfg da largada.
let kartSel = DEFAULT_KART, colorSel = 0;
try {
  kartSel = kartIdOk(localStorage.getItem('orbita.kart'));
  colorSel = colorOk(Number(localStorage.getItem('orbita.color') ?? 0));
} catch { /* sem storage */ }
let pendingColor = -1; // cor pedida à sala, esperando confirmação
let showKartUntil = 0; // no menu, a câmera da demonstração mostra o kart recém-escolhido por uns segundos
const meOnline = () => (online ? online.players.find((p) => p.id === online.id) : null);
const myColor = () => { const me = meOnline(); return me && Number.isInteger(me.color) ? colorOk(me.color) : colorSel; };

// miniaturas 3D: um renderer pequeno à parte desenha cada modelo e copia pro <canvas> do botão.
// Só roda com o menu/lobby na tela (nunca durante a corrida) e a ~30 fps.
const PV_W = 104, PV_H = 66, pvDpr = Math.min(window.devicePixelRatio || 1, 2);
const pvScene = new THREE.Scene();
pvScene.add(new THREE.HemisphereLight(0xd8ecff, 0x8a7a9a, 2.3));
{ const l = new THREE.DirectionalLight(0xfff0dc, 2.6); l.position.set(3, 6, 4); pvScene.add(l); }
const pvCam = new THREE.PerspectiveCamera(30, PV_W / PV_H, 0.1, 50);
pvCam.position.set(0, 3.4, 9.2); pvCam.lookAt(0, 0.75, 0);
const pvKarts = {};
let pvR = null, pvColor = -1, pvAcc = 0;
function pvBuild(color) {
  if (pvColor === color) return;
  pvColor = color;
  const r = ROSTER[color];
  for (const m of KART_MODELS) {
    const old = pvKarts[m.id];
    if (old) { pvScene.remove(old.root); old.dispose(); }
    const km = buildKart(m.id, r.color, r.helmet);
    km.root.visible = false;
    pvScene.add(km.root);
    pvKarts[m.id] = km;
  }
}
const garages = []; // { panel, karts: [{ id, btn, cv, ctx, phase }], colors: [btn] }
document.querySelectorAll('.garage').forEach((el) => {
  const g = { panel: el.closest('.panel'), karts: [], colors: [] };
  KART_MODELS.forEach((m, i) => {
    const b = document.createElement('button');
    b.className = 'kartBtn'; b.dataset.k = m.id;
    const cv = document.createElement('canvas');
    cv.width = PV_W * pvDpr; cv.height = PV_H * pvDpr;
    const lb = document.createElement('span');
    lb.textContent = `${m.icon} ${m.name}`;
    b.append(cv, lb);
    b.addEventListener('click', () => selectKart(m.id));
    el.querySelector('.kartRow').append(b);
    g.karts.push({ id: m.id, btn: b, cv, ctx: cv.getContext('2d'), phase: i * 1.6 });
  });
  ROSTER.forEach((r, c) => {
    const b = document.createElement('button');
    b.className = 'colorBtn';
    b.style.setProperty('--c', hex(r.color)); b.style.setProperty('--a', hex(r.helmet));
    b.setAttribute('aria-label', 'Cor ' + r.name);
    b.addEventListener('click', () => selectColor(c));
    el.querySelector('.colorRow').append(b);
    g.colors.push(b);
  });
  garages.push(g);
});
function drawPreviews(dt) {
  pvAcc += dt;
  if (pvAcc < 1 / 30 || pvR === false) return;
  pvAcc = 0;
  let g = null;
  for (const x of garages) if (!x.panel.classList.contains('hidden')) g = x;
  if (!g) return;
  if (!pvR) {
    try { pvR = new THREE.WebGLRenderer({ antialias: true, alpha: true }); } catch { pvR = false; return; } // sem 2º contexto: fica só o nome
    pvR.setPixelRatio(pvDpr); pvR.setSize(PV_W, PV_H, false);
  }
  pvBuild(myColor());
  const t = performance.now() / 1000;
  for (const b of g.karts) {
    const km = pvKarts[b.id];
    km.root.visible = true;
    km.root.rotation.y = t * (b.id === kartSel ? 1.3 : 0.5) + b.phase;
    pvR.render(pvScene, pvCam);
    km.root.visible = false;
    b.ctx.clearRect(0, 0, b.cv.width, b.cv.height);
    b.ctx.drawImage(pvR.domElement, 0, 0);
  }
}
function syncGarage() {
  const mine = myColor(), taken = new Map(); // cor -> nome de quem já pegou (online)
  if (online) for (const p of online.players) if (p.id !== online.id && Number.isInteger(p.color)) taken.set(p.color, p.name);
  for (const g of garages) {
    for (const b of g.karts) b.btn.classList.toggle('sel', b.id === kartSel);
    g.colors.forEach((b, c) => {
      const who = taken.get(c);
      b.classList.toggle('sel', c === mine);
      b.disabled = who !== undefined;
      b.title = who !== undefined ? `${ROSTER[c].name} (já é de ${who})` : ROSTER[c].name;
    });
  }
  document.querySelectorAll('.kartDesc').forEach((d) => { d.textContent = kartInfo(kartSel).desc; });
}
function selectKart(id) {
  kartSel = kartIdOk(id);
  try { localStorage.setItem('orbita.kart', kartSel); } catch { /* sem storage */ }
  syncGarage();
  if (state === 'attract') { setKartModel(player, kartSel); showKartUntil = performance.now() + 6000; }
  if (online) online.net.send({ t: 'kart', k: kartSel });
}
function selectColor(c) {
  c = colorOk(c);
  // online quem decide é a sala: cor de outro jogador fica bloqueada e a escolha só vale quando
  // o servidor confirmar (onRoom), porque outro pode ter pedido a mesma cor antes
  if (online) {
    if (!online.players.some((p) => p.id !== online.id && p.color === c)) { pendingColor = c; online.net.send({ t: 'color', c }); }
    return;
  }
  colorSel = c;
  try { localStorage.setItem('orbita.color', String(c)); } catch { /* sem storage */ }
  if (state === 'attract' && player.colorIdx !== c) {
    // na demonstração, o bot que tinha essa cor fica com a antiga do jogador
    const old = player.colorIdx, other = allKarts.find((k) => k !== player && k.active && k.colorIdx === c);
    if (other) { setKartModel(other, ROSTER[old].kart, old); other.name = ROSTER[old].name; setTagText(other, other.name); }
    setKartModel(player, kartSel, c); setTagText(player, player.name);
    showKartUntil = performance.now() + 6000;
  }
  syncGarage();
}
queueMicrotask(syncGarage); // depois do módulo inteiro carregar (usa o estado do online, declarado mais abaixo)

// nome do jogador (lembrado neste navegador)
const nameIn = $('nameIn'), codeIn = $('codeIn'), menuMsg = $('menuMsg');
function myName() { return nameIn.value.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 16); }
try { nameIn.value = localStorage.getItem('orbita.name') || ''; } catch { /* sem storage */ }
nameIn.addEventListener('change', () => { try { localStorage.setItem('orbita.name', myName()); } catch { /* sem storage */ } });
codeIn.addEventListener('input', () => { codeIn.value = codeIn.value.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4); });
codeIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') $('joinBtn').click(); });
{
  const sala = new URLSearchParams(location.search).get('sala');
  if (sala) codeIn.value = sala.toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4);
}
// online só aparece se o servidor tiver ONLINE_ENABLED=true; sem isso (ou sem servidor) fica só o solo
let onlineEnabled = false;
Net.onlineEnabled().then((on) => { onlineEnabled = on; $('onlineBox').classList.toggle('hidden', !on); });

function showRaceUI() {
  hideAll();
  hud.root.classList.remove('hidden');
  if (isTouch) { touchUI.classList.remove('hidden'); document.body.classList.add('touch'); }
  canvas.focus();
}
function startRace() {
  leaveOnline();
  Snd.init();
  showRaceUI();
  setupRace(false);
}
function toMenu() {
  leaveOnline();
  syncGarage();
  hideAll(); panels.menu.classList.remove('hidden');
  hud.root.classList.add('hidden'); touchUI.classList.add('hidden');
  setupRace(true);
}
function togglePause() {
  if (online) {
    // online o jogo não para: o painel só abre por cima e o kart fica sem comando
    if (state !== 'race' && state !== 'countdown' && state !== 'finished') return;
    if (!panels.results.classList.contains('hidden') || !panels.lobby.classList.contains('hidden')) return;
    online.menuOpen = !panels.pause.classList.toggle('hidden');
    return;
  }
  if (state === 'paused') { state = prevState; panels.pause.classList.add('hidden'); return; }
  if (state === 'race' || state === 'countdown' || state === 'finished') {
    if (!panels.results.classList.contains('hidden')) return;
    prevState = state; state = 'paused'; panels.pause.classList.remove('hidden');
  }
}
$('startBtn').addEventListener('click', startRace);
$('resumeBtn').addEventListener('click', togglePause);
$('restartBtn').addEventListener('click', startRace);
$('againBtn').addEventListener('click', () => (online ? showLobby() : startRace()));
$('menuBtn').addEventListener('click', toMenu);
$('menuBtn2').addEventListener('click', toMenu);
document.addEventListener('visibilitychange', () => { if (!online && document.hidden && (state === 'race' || state === 'countdown')) togglePause(); });

function renderResults() {
  const r = ranking();
  $('resTitle').textContent = rankOf(player) === 1 ? '🏆 VITÓRIA!' : `${rankOf(player)}º LUGAR`;
  const tb = $('resTable');
  tb.textContent = '';
  r.forEach((k, i) => {
    const tr = tb.insertRow();
    if (k === player) tr.className = 'me';
    tr.insertCell().textContent = `${i + 1}º`;
    const td = tr.insertCell();
    const sw = document.createElement('span');
    sw.className = 'sw'; sw.style.background = hex(k.color);
    td.append(sw, k.name + (online && !k.human ? ' 🤖' : ''));
    tr.insertCell().textContent = k.finished ? fmt(k.finishTime) : '—';
  });
}

// =====================================================================
//  ONLINE (salas)
// =====================================================================
let online = null; // { net, id, code, host, players, racing, cfg, at, menuOpen }

function setUrlRoom(code) {
  const q = new URLSearchParams(location.search);
  if (code) q.set('sala', code); else q.delete('sala');
  const s = q.toString();
  history.replaceState(null, '', location.pathname + (s ? '?' + s : ''));
}
function setOnlineUI(on) {
  $('restartBtn').classList.toggle('hidden', on);
  $('menuBtn').textContent = on ? 'Sair da sala' : 'Menu';
  $('menuBtn2').textContent = on ? 'Sair da sala' : 'Menu';
  $('againBtn').textContent = on ? 'Voltar à sala' : 'Correr de novo';
}
function leaveOnline() {
  if (!online) return;
  const o = online;
  online = null;
  o.net.send({ t: 'leave' });
  o.net.close();
  setOnlineUI(false);
  setUrlRoom(null);
}
// host avisa a sala da pista/cilindrada/bots escolhidos
function sendOpts() {
  if (!online || online.host !== online.id) return;
  online.net.send({ t: 'opts', o: { track: TRACKS[trackSel].id, cc: ccSel, bots: $('botsChk').checked } });
}
$('botsChk').addEventListener('change', sendOpts);
function setMenuBusy(b) { for (const id of ['createBtn', 'joinBtn', 'startBtn']) $(id).disabled = b; }

async function goOnline(action) {
  if (!onlineEnabled) return;
  const name = myName();
  if (!name) { menuMsg.textContent = 'Digite seu nome primeiro.'; nameIn.focus(); return; }
  const code = codeIn.value;
  if (action === 'join' && !/^[A-Z]{4}$/.test(code)) { menuMsg.textContent = 'O código da sala tem 4 letras.'; codeIn.focus(); return; }
  try { localStorage.setItem('orbita.name', name); } catch { /* sem storage */ }
  Snd.init();
  menuMsg.textContent = 'Conectando…';
  setMenuBusy(true);
  const net = new Net();
  try { await net.connect(); } catch {
    menuMsg.textContent = 'Não foi possível conectar ao servidor online.';
    setMenuBusy(false);
    return;
  }
  setMenuBusy(false);
  online = { net, id: -1, code: '', host: -1, players: [], racing: false, cfg: null, at: 0, menuOpen: false };
  net.on('joined', (m) => {
    online.id = m.id; online.code = m.code;
    menuMsg.textContent = '';
    setOnlineUI(true);
    setUrlRoom(m.code);
    showLobby();
    sendOpts();
  });
  net.on('room', onRoom);
  net.on('start', onStart);
  net.on('st', (m) => { if (online.cfg && state !== 'attract' && m.ts >= online.at) onSnapshot(m); });
  net.on('ev', (m) => { if (online.cfg && state !== 'countdown') onNetEvent(m); });
  net.on('err', (m) => { leaveOnline(); menuMsg.textContent = m.m; });
  net.on('close', () => { toMenu(); menuMsg.textContent = 'A conexão com o servidor caiu.'; });
  net.send(action === 'create' ? { t: 'create', name, kart: kartSel, color: colorSel } : { t: 'join', code, name, kart: kartSel, color: colorSel });
}
$('createBtn').addEventListener('click', () => goOnline('create'));
$('joinBtn').addEventListener('click', () => goOnline('join'));
$('leaveBtn').addEventListener('click', toMenu);
$('lobbyStart').addEventListener('click', hostStart);
$('copyBtn').addEventListener('click', async () => {
  const q = new URLSearchParams(location.search);
  q.set('sala', online.code);
  const url = location.origin + location.pathname + '?' + q.toString();
  try { await navigator.clipboard.writeText(url); $('lobbyMsg').textContent = 'Link copiado! Mande pros amigos.'; }
  catch { $('lobbyMsg').textContent = url; }
});

function showLobby() {
  if (!online) return;
  online.menuOpen = true;
  hideAll();
  hud.root.classList.add('hidden'); touchUI.classList.add('hidden');
  panels.lobby.classList.remove('hidden');
  $('lobbyMsg').textContent = '';
  syncCC();
  renderLobby();
}
function renderLobby() {
  if (!online) return;
  const amHost = online.host === online.id;
  $('roomCode').textContent = online.code;
  $('lobbyCount').textContent = `${online.players.length}/8 jogadores`;
  const list = $('plist');
  list.textContent = '';
  for (const p of online.players) {
    const row = document.createElement('div');
    row.className = 'pl' + (p.id === online.id ? ' me' : '');
    const sw = document.createElement('span');
    sw.className = 'sw'; sw.style.background = hex(ROSTER[colorOk(p.color ?? p.id)].color);
    row.append(sw, `${kartInfo(p.kart).icon} ` + p.name + (p.id === online.id ? ' (você)' : ''));
    if (p.id === online.host) row.append(' 👑');
    list.append(row);
  }
  const o = online.opts;
  $('lobbyOpts').textContent = o ? `${TRACKS[trackIdx(o.track)].icon} ${TRACKS[trackIdx(o.track)].name} · ${o.cc}cc${o.bots ? ' · com bots' : ''}` : '';
  $('lobbyOpts').classList.toggle('hidden', amHost);
  $('hostOpts').classList.toggle('hidden', !amHost);
  $('lobbyStart').classList.toggle('hidden', !amHost);
  $('lobbyWait').classList.toggle('hidden', amHost);
  syncGarage();
  $('lobbyWait').textContent = online.racing && !online.cfg ? 'Corrida em andamento… você entra na próxima.' : 'Aguardando o anfitrião começar…';
}
function onRoom(m) {
  const wasHost = online.host === online.id;
  online.host = m.host; online.players = m.players; online.racing = m.racing; online.code = m.code;
  online.opts = m.opts || null;
  // a sala confirmou a cor que eu pedi: vira a preferência salva neste navegador
  const me = meOnline();
  if (me && me.color === pendingColor) {
    colorSel = pendingColor; pendingColor = -1;
    try { localStorage.setItem('orbita.color', String(colorSel)); } catch { /* sem storage */ }
  }
  // quem não é host acompanha a escolha do host (e vê a prévia da pista ao fundo)
  if (m.opts && online.host !== online.id) {
    ccSel = [100, 150, 200].includes(m.opts.cc) ? m.opts.cc : ccSel;
    $('botsChk').checked = !!m.opts.bots;
    syncCC();
    selectTrack(trackIdx(m.opts.track));
  }
  if (online.cfg && state !== 'attract') {
    // quem saiu no meio da corrida some da pista
    const ids = new Set(m.players.map((p) => p.id));
    for (const k of [...karts]) if (k.human && !ids.has(k.id)) removeKart(k);
    // virei o anfitrião no meio da corrida: passo a simular os bots a partir do último estado
    if (!wasHost && online.host === online.id) {
      for (const k of karts) {
        if (k.human || k.local) continue;
        k.local = true; k.auto = true; k.baseSkill = k.skill = online.cfg.bots[k.id] ?? 0.95;
        k.item = null; k.uses = 0; k.itemRoll = 0; k.hopped = false; k.driftHeld = false; k.vh = 0; k.drift = 0; k.driftCharge = 0;
        k.air = null; k.falling = 0; k.wasGap = false; k.gy = 0; k.h = Math.max(0, k.y); k.ah = k.y; k.avh = 0;
      }
    }
  }
  // lista do lobby só é redesenhada quando ele está na tela (showLobby redesenha ao abrir)
  if (!panels.lobby.classList.contains('hidden')) renderLobby();
}
function shuffle(a) {
  for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function hostStart() {
  if (!online || online.host !== online.id) return;
  const humans = online.players.map((p) => p.id);
  const bots = {};
  if ($('botsChk').checked) {
    let i = 0;
    for (let id = 0; id < 8; id++) if (!humans.includes(id)) bots[id] = BOT_SKILLS[i++];
  }
  // largada parecida com o modo solo: bots mais fortes na frente, humanos embaralhados no meio
  const botIds = Object.keys(bots).map(Number).sort((a, b) => bots[b] - bots[a]);
  const front = Math.max(0, Math.min(botIds.length, botIds.length - 2));
  const grid = [...botIds.slice(0, front), ...shuffle([...humans]), ...botIds.slice(front)];
  online.net.send({ t: 'start', cfg: { cc: ccSel, track: TRACKS[trackSel].id, grid, bots } });
}
function onStart(m) {
  if (!(online.id in m.cfg.names)) return;
  online.cfg = m.cfg; online.at = m.at; online.menuOpen = false;
  showRaceUI();
  setupRace(false, m.cfg);
}

// =====================================================================
//  LOOP
// =====================================================================
let lastCount = -1;
function step(dt) {
  worldT = online && online.net ? stepClock / 1000 : worldT + dt;
  if (state === 'countdown') {
    cd = online ? (online.at - stepClock) / 1000 : cd - dt;
    const n = Math.ceil(cd);
    if (n !== lastCount && n <= 3 && n >= 1) { lastCount = n; showMsg(String(n), 700); Snd.tone(440, 0.18, 'square', 0.12); }
    if (cd <= 0) { state = 'race'; raceTime = online ? -cd : 0; showMsg('VAI!', 800); Snd.tone(880, 0.45, 'square', 0.14); }
    const inp = playerInput();
    player.wheelRot += inp.gas ? dt * 30 : 0;
    return;
  }
  if (state !== 'race' && state !== 'finished' && state !== 'attract') return;
  // online o cronômetro vem do relógio do servidor: todo mundo vê o mesmo tempo
  raceTime = online && online.cfg ? (stepClock - online.at) / 1000 : raceTime + dt;
  rubberBand();
  for (const k of karts) {
    if (!k.local) { updateRemote(k, dt); continue; }
    const inp = k.auto ? aiInput(k, dt) : playerInput();
    updateKart(k, inp, dt);
  }
  if (itemPressed && !player.auto && !(online && online.menuOpen)) useItem(player);
  itemPressed = false;
  collideKarts();
  updateProjectiles(dt);
  for (const b of boxes) if (b.off > 0) { b.off -= dt; if (b.off <= 0) b.mesh.visible = true; }
  if (state === 'finished' && resultsTimer > 0) {
    resultsTimer -= dt;
    if (resultsTimer <= 0 && panels.lobby.classList.contains('hidden')) {
      renderResults(); hideAll(); panels.results.classList.remove('hidden'); touchUI.classList.add('hidden');
      if (online) online.menuOpen = true;
    }
  }
}

const qb = new THREE.Quaternion(), eb = new THREE.Euler();
let last = performance.now(), resT = 0;
function frame(now) {
  requestAnimationFrame(frame);
  // até 0.1s por frame em passos de no máx. 1/60s: com FPS baixo o jogo não vira câmera lenta
  // (importante online, senão quem tem PC fraco anda mais devagar que os outros)
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (online && online.net) simClock = online.net.offsetAt(now) + now; // estado simulado neste frame = este instante
  netStat.frame(dt);
  if (state !== 'paused') {
    const n = Math.max(1, Math.ceil(dt * 60 - 0.05));
    for (let i = 0; i < n; i++) { stepClock = simClock - (n - 1 - i) * dt * 1000 / n; step(dt / n); }
    inputSeen();
    if (online && online.cfg && state !== 'attract') sendSnapshots(dt);
  }
  if (state !== 'paused') placeAll(dt);
  const t = now / 1000;
  for (const b of boxes) {
    if (!b.mesh.visible) continue;
    frameAt(b.s, FT);
    b.mesh.position.copy(FT.p).addScaledVector(FT.r, b.d).addScaledVector(FT.u, 1.9 + Math.sin(t * 2 + b.ph) * 0.25);
    frameQuat(FT, b.mesh.quaternion).multiply(qb.setFromEuler(eb.set(0.5, t * 1.6 + b.ph, 0.35)));
  }
  for (let i = 0; i < OBST.length; i++) if (OBST[i].amp) placeObstacle(OBST[i]);
  for (const r of rings) r.material.color.setHSL((t * 0.15 + r.userData.h) % 1, 0.95, 0.6);
  for (const p of pulses) { const k = 1 + Math.sin(t * p.speed) * p.amp; p.obj.scale.set(p.base.x * k, p.base.y * k, 1); }
  sky.material.uniforms.time.value = t;
  if (state !== 'paused') updateParticles(dt);
  if (!panels.menu.classList.contains('hidden') || !panels.lobby.classList.contains('hidden')) drawPreviews(dt);
  updateCamera(dt);
  updateHUD(dt);
  if (state === 'finished' && !panels.results.classList.contains('hidden')) { resT -= dt; if (resT <= 0) { resT = 0.5; renderResults(); } }
  const p = camTarget();
  Snd.engine(p.v, state === 'race' || state === 'countdown' || state === 'finished', p.boost > 0);
  renderer.render(scene, camera);
}

setupRace(true);
requestAnimationFrame(frame);
window.__game = {
  renderer, scene, camera, groundAt, // debug/perf: renderer.info.render.calls / renderer.info.memory
  step, sim(sec) { for (let i = 0; i < sec * 60; i++) { step(1 / 60); } placeAll(0); }, karts, allKarts, setupRace, startRace, keys, projectiles, hazards, TRACKS, loadTrack, get T() { return T; }, get track() { return curTrack; },
  set debugCam(v) { debugCam = v; },
  get jumps() { return JUMPS; }, get obstacles() { return OBST; }, obstD, groundAt, selectKart, get kartSel() { return kartSel; },
  get state() { return state; }, get cd() { return cd; }, get player() { return player; }, get online() { return online; },
};
