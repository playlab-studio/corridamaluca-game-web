// Modelos de kart do Corrida Maluca: Hot Rod, Raio, Buggy e Fórmula (cada jogador escolhe o seu).
//
// Performance: cada kart vira poucas draw calls. Todas as peças de um mesmo acabamento são fundidas
// numa geometria só, com a cor gravada por vértice (materiais compartilhados entre todos os karts):
//   gloss (pintura brilhante) + matte (borracha, chassi, metal) + glow (neon/luzes, sem iluminação)
//   + 2 rodas dianteiras + 1 eixo traseiro + sombra (+ chamas só no boost) ≈ 7 draw calls por kart (o antigo usava ~26).
//
// Eixos: +z = frente, +y = cima, x = lateral. O chão é y = 0 e as rodas encostam nele.
// Interface devolvida: { model, hover, root, body, wheels, fronts, flames, shadow, setFlame(f), dispose() }
import * as THREE from 'three';

export const KART_MODELS = [
  { id: 'hotrod', icon: '🔥', name: 'Hot Rod', desc: 'Motor V8 exposto com blower cromado, rodas traseiras gigantes, chamas pintadas na lateral e santantônio.' },
  { id: 'raio', icon: '⚡', name: 'Raio', desc: 'Nave em cunha que flutua, com dois motores laterais, aletas duplas e faixas de neon por baixo.' },
  { id: 'buggy', icon: '🏜️', name: 'Buggy', desc: 'Off-road parrudo: pneus com cravos, gaiola de proteção, barra de faróis e estepe atrás.' },
  { id: 'formula', icon: '🏁', name: 'Fórmula', desc: 'Monoposto de rodas expostas: bico longo, asa dianteira larga, entrada de ar e asa traseira alta.' },
];

// ---------------------------------------------------------------- materiais compartilhados
const MATS = {
  gloss: new THREE.MeshPhongMaterial({ vertexColors: true, shininess: 80, specular: 0x666666 }),
  matte: new THREE.MeshLambertMaterial({ vertexColors: true }),
  glow: new THREE.MeshBasicMaterial({ vertexColors: true }),
  flame: new THREE.MeshBasicMaterial({ color: 0xffa64a, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false }),
  shadow: new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.32, depthWrite: false }),
};
export const DEFAULT_KART = 'hotrod';
export const KART_MATERIALS = MATS; // para o game.js marcar como compartilhado (não descartar)

// geometrias unitárias (só servem de molde: são clonadas e fundidas)
const U = {
  box: new THREE.BoxGeometry(1, 1, 1),
  cyl: new THREE.CylinderGeometry(1, 1, 1, 18),
  cylX: new THREE.CylinderGeometry(1, 1, 1, 20).rotateZ(Math.PI / 2),
  cylZ: new THREE.CylinderGeometry(1, 1, 1, 16).rotateX(Math.PI / 2),
  sph: new THREE.SphereGeometry(1, 18, 12),
  sphLo: new THREE.SphereGeometry(1, 8, 6),          // peças pequenas (faróis, luvas): poucos triângulos bastam
  cone: new THREE.ConeGeometry(1, 1, 16),
  caps: new THREE.CapsuleGeometry(0.5, 1, 4, 10),
  torus: new THREE.TorusGeometry(1, 0.22, 8, 28),
  torusLo: new THREE.TorusGeometry(1, 0.22, 6, 12),
  halo: new THREE.TorusGeometry(0.42, 0.05, 6, 16, Math.PI),
  arch: new THREE.CylinderGeometry(1, 1, 1, 16, 1, true, 0, Math.PI).rotateZ(Math.PI / 2), // meio tubo aberto (para-lama)
  disc: new THREE.CircleGeometry(1, 20).rotateX(-Math.PI / 2),                              // disco virado pra cima
};
const FLAME_GEO = new THREE.ConeGeometry(1, 1, 10);
const SHADOW_GEO = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2);

const C = { dark: 0x1d2029, rubber: 0x18181d, metal: 0x9aa3b5, chrome: 0xdfe6f0, white: 0xf4f6fa, glass: 0x5aa8e8, visor: 0x14213d };

// ---------------------------------------------------------------- montador
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(), _p = new THREE.Vector3();
const _c = new THREE.Color(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0);

class Parts {
  constructor() { this.L = { gloss: [], matte: [], glow: [] }; }
  // peça: molde + cor + posição/escala/rotação (euler) ou quaternion pronto
  add(layer, geo, color, p, s = [1, 1, 1], r = [0, 0, 0], quat = null) {
    const small = s[0] <= 0.2 && s[1] <= 0.2 && s[2] <= 0.2;
    if (small && geo === U.sph) geo = U.sphLo;
    else if (small && geo === U.torus) geo = U.torusLo;
    const g = geo.index ? geo.toNonIndexed() : geo.clone();
    g.deleteAttribute('uv');
    _m.compose(_p.set(p[0], p[1], p[2]), quat || _q.setFromEuler(_e.set(r[0], r[1], r[2])), _s.set(s[0], s[1], s[2]));
    g.applyMatrix4(_m);
    const n = g.attributes.position.count, col = new Float32Array(n * 3);
    _c.set(color);
    for (let i = 0; i < n; i++) { col[i * 3] = _c.r; col[i * 3 + 1] = _c.g; col[i * 3 + 2] = _c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    this.L[layer].push(g);
    return this;
  }
  // tubo (cilindro) de a até b — gaiolas, suportes, braços
  tube(layer, a, b, r, color) {
    _a.set(a[0], a[1], a[2]); _b.set(b[0], b[1], b[2]);
    const len = _a.distanceTo(_b);
    const mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2];
    const q = new THREE.Quaternion().setFromUnitVectors(_up, _b.sub(_a).normalize());
    return this.add(layer, U.cyl, color, mid, [r, len, r], undefined, q);
  }
  // geometria pronta (já com cor por vértice), só posicionada
  raw(layer, geo, p) { this.L[layer].push(geo.clone().translate(p[0], p[1], p[2])); return this; }
  mesh(layer) { return this.L[layer].length ? new THREE.Mesh(merge(this.L[layer]), MATS[layer]) : null; }
}

function merge(list) {
  let n = 0;
  for (const g of list) n += g.attributes.position.count;
  const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3), col = new Float32Array(n * 3);
  let o = 0;
  for (const g of list) {
    pos.set(g.attributes.position.array, o * 3);
    nor.set(g.attributes.normal.array, o * 3);
    col.set(g.attributes.color.array, o * 3);
    o += g.attributes.position.count;
    g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  out.setAttribute('color', new THREE.BufferAttribute(col, 3));
  out.computeBoundingSphere();
  return out;
}

// perfil lateral (pontos z,y) extrudado na largura, com bordas arredondadas -> carenagens
// ponto: [z, y] reta; ['q', cz, cy, z, y] curva quadrática
function profile(pts, width, bevel = 0.12) {
  const sh = new THREE.Shape();
  sh.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i];
    if (p[0] === 'q') sh.quadraticCurveTo(p[1], p[2], p[3], p[4]); else sh.lineTo(p[0], p[1]);
  }
  const d = Math.max(0.01, width - 2 * bevel);
  const g = new THREE.ExtrudeGeometry(sh, { depth: d, bevelEnabled: bevel > 0, bevelThickness: bevel, bevelSize: bevel * 0.8, bevelSegments: 3, curveSegments: 8 });
  g.rotateY(-Math.PI / 2);
  g.translate(d / 2, 0, 0);
  return g;
}
// roda: pneu + aro + cubo + raios (giram juntos, então é 1 mesh só)
function wheelGeo({ r, w, tire = C.rubber, rim = C.metal, hub, spokes = 5, tread = false, slick = false }) {
  const P = new Parts();
  P.add('matte', U.cylX, tire, [0, 0, 0], [w, r, r]);
  P.add('matte', U.torus, tire, [0, 0, 0], [r * 0.8, r * 0.8, w * 2.1], [0, Math.PI / 2, 0]); // ombro arredondado
  if (tread) for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    P.add('matte', U.box, tire, [0, Math.cos(a) * r, Math.sin(a) * r], [w * 1.02, r * 0.16, r * 0.24], [-a, 0, 0]);
  }
  if (slick) P.add('matte', U.cylX, 0x2a2a31, [0, 0, 0], [w * 0.2, r * 1.003, r * 1.003]);
  P.add('matte', U.cylX, rim, [0, 0, 0], [w * 1.04, r * 0.6, r * 0.6]);
  P.add('matte', U.cylX, C.dark, [0, 0, 0], [w * 1.06, r * 0.45, r * 0.45]);
  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2;
    P.add('matte', U.box, rim, [0, Math.cos(a) * r * 0.25, Math.sin(a) * r * 0.25], [w * 1.08, r * 0.42, r * 0.1], [-a, 0, 0]);
  }
  P.add('matte', U.cylX, hub ?? rim, [0, 0, 0], [w * 1.12, r * 0.14, r * 0.14]);
  return merge(P.L.matte);
}
// propulsor de flutuação (Disco/Raio): simétrico em volta do eixo x, então girar como roda não aparece
function hoverGeo({ r, w, energy = C.metal }) {
  const P = new Parts();
  P.add('matte', U.cylX, C.dark, [0, 0, 0], [w, r * 0.8, r * 0.8]);
  P.add('matte', U.torus, energy, [0, 0, 0], [r * 0.78, r * 0.78, w * 1.6], [0, Math.PI / 2, 0]);
  P.add('matte', U.cylX, C.chrome, [0, 0, 0], [w * 1.15, r * 0.3, r * 0.3]);
  return merge(P.L.matte);
}

// piloto sentado em z, com o banco em y
function driver(P, z, y, suit, helmet, accent) {
  P.add('matte', U.caps, suit, [0, y + 0.42, z], [0.78, 0.5, 0.58]);                       // tronco
  for (const sx of [-1, 1]) {
    P.tube('matte', [sx * 0.34, y + 0.62, z + 0.05], [sx * 0.24, y + 0.5, z + 0.55], 0.1, suit); // braços até o volante
    P.add('matte', U.sph, C.dark, [sx * 0.22, y + 0.49, z + 0.58], [0.1, 0.1, 0.1]);       // luvas
  }
  P.add('gloss', U.sph, helmet, [0, y + 1.05, z], [0.43, 0.42, 0.46]);                       // capacete
  P.add('gloss', U.sph, C.visor, [0, y + 1.07, z + 0.18], [0.36, 0.17, 0.32]);               // viseira
  P.add('gloss', U.box, accent, [0, y + 1.32, z - 0.02], [0.1, 0.1, 0.8], [0.15, 0, 0]);    // faixa no capacete
  P.add('matte', U.torus, C.dark, [0, y + 0.55, z + 0.66], [0.2, 0.2, 0.2], [-1.15, 0, 0]);  // volante
}

// ---------------------------------------------------------------- modelos
// cada um devolve { P, wheels: [{x, z, r, w, front}], wheel: (r,w,front)=>geo, flames: [[x,y,z,scale]] }
const MODELS = {
  hotrod(col) {
    const P = new Parts();
    for (const sx of [-1, 1]) P.add('matte', U.box, C.dark, [sx * 0.5, 0.48, 0.2], [0.14, 0.16, 3.9]);    // longarinas
    P.tube('matte', [-1.0, 0.4, 1.75], [1.0, 0.4, 1.75], 0.06, C.chrome);                                  // eixo dianteiro
    P.add('gloss', profile([[0.35, 0.5], [2.05, 0.5], ['q', 2.3, 0.52, 2.25, 0.8], [2.1, 0.98], [0.35, 1.0]], 0.95, 0.12), col.paint, [0, 0, 0]); // capô estreito
    P.add('matte', U.box, C.chrome, [0, 0.78, 2.26], [0.74, 0.5, 0.08]);                                   // grade
    for (let i = 0; i < 5; i++) P.add('matte', U.box, C.dark, [0, 0.6 + i * 0.09, 2.31], [0.6, 0.035, 0.03]);
    // V8 com blower atravessando o capô
    P.add('matte', U.box, C.metal, [0, 1.08, 1.2], [0.7, 0.3, 0.9]);
    P.add('matte', U.box, C.chrome, [0, 1.35, 1.22], [0.52, 0.26, 0.62]);
    for (let i = 0; i < 4; i++) P.add('matte', U.box, C.metal, [0, 1.49, 0.98 + i * 0.16], [0.56, 0.03, 0.05]);
    P.add('matte', U.box, C.dark, [0, 1.62, 1.3], [0.44, 0.24, 0.36]);                                      // tomada de ar
    P.add('glow', U.box, col.neon, [0, 1.63, 1.49], [0.34, 0.12, 0.02]);
    for (const sx of [-1, 1]) {
      for (let i = 0; i < 4; i++) P.tube('matte', [sx * 0.33, 1.02, 0.88 + i * 0.2], [sx * 0.64, 0.78, 0.8 + i * 0.2], 0.045, C.chrome); // coletores
      P.add('matte', U.cylZ, C.chrome, [sx * 0.66, 0.74, 0.7], [0.08, 0.08, 1.5]);                       // escape lateral
      P.tube('matte', [sx * 0.42, 0.85, 1.95], [sx * 0.8, 1.02, 2.0], 0.035, C.chrome);                   // haste do farol
      P.add('matte', U.sph, C.chrome, [sx * 0.82, 1.06, 2.02], [0.17, 0.17, 0.17]);
      P.add('glow', U.cylZ, 0xfff2c4, [sx * 0.82, 1.06, 2.15], [0.13, 0.13, 0.04]);
      for (const [y, l] of [[0.66, 0.95], [0.8, 1.3], [0.94, 0.85]])                                        // chamas pintadas na cabine
        P.add('gloss', U.cone, col.accent, [sx * 0.69, y, 0.42 - l / 2], [0.03, l, 0.13], [-Math.PI / 2, 0, 0]);
      P.tube('matte', [sx * 0.45, 1.0, -0.95], [sx * 0.4, 1.78, -1.0], 0.05, C.chrome);                   // santantônio
      P.add('glow', U.box, 0xff3048, [sx * 0.5, 0.86, -1.83], [0.22, 0.1, 0.04]);                         // lanternas
      P.add('matte', U.cylZ, C.chrome, [sx * 0.35, 0.5, -1.75], [0.1, 0.1, 0.5]);                         // escapamento traseiro
      P.add('glow', U.torus, col.neon, [sx * 0.35, 0.5, -2.0], [0.08, 0.08, 0.12]);
      P.add('glow', U.box, col.neon, [sx * 0.58, 0.36, 0.2], [0.04, 0.05, 3.0]);                          // neon por baixo
    }
    P.tube('matte', [-0.4, 1.78, -1.0], [0.4, 1.78, -1.0], 0.05, C.chrome);
    P.add('gloss', profile([[-1.8, 0.45], [0.45, 0.45], [0.45, 1.12], [0.05, 1.15], [-0.2, 0.92], [-1.15, 0.95], ['q', -1.8, 0.98, -1.85, 0.6]], 1.35, 0.14), col.paint, [0, 0, 0]); // cabine
    P.add('gloss', U.box, col.accent, [0, 1.02, -1.45], [1.2, 0.04, 0.4]);
    P.add('gloss', U.box, C.glass, [0, 1.3, 0.32], [0.95, 0.3, 0.04], [-0.35, 0, 0]);                     // para-brisa
    P.tube('matte', [0, 1.1, 0.11], [0, 0.95, 0.42], 0.05, C.dark);                                       // coluna de direção
    driver(P, -0.55, 0.55, col.suit, col.helmet, col.paint);
    return {
      P, flames: [[-0.35, 0.5, -2.1, 0.6], [0.35, 0.5, -2.1, 0.6]],
      wheels: [[1.0, 1.75, 0.4, 0.26, 1], [-1.0, 1.75, 0.4, 0.26, 1], [1.16, -1.2, 0.72, 0.72, 0], [-1.16, -1.2, 0.72, 0.72, 0]],
      wheel: (r, w, front) => wheelGeo({ r, w, rim: C.chrome, hub: col.accent, spokes: front ? 8 : 5 }),
    };
  },

  raio(col) {
    const P = new Parts();
    P.add('gloss', profile([[-1.85, 0.5], [2.7, 0.5], [2.75, 0.58], [0.6, 0.98], [-0.6, 1.08], [-1.85, 1.05]], 1.0, 0.06), col.paint, [0, 0, 0]); // casco em cunha
    P.add('gloss', U.box, col.accent, [0, 0.8, 1.7], [0.18, 0.03, 2.0], [0.183, 0, 0]);                   // faixa do bico
    P.add('matte', U.box, C.dark, [0, 1.07, -0.35], [0.62, 0.04, 0.9]);                                   // cockpit
    P.add('gloss', profile([[0.22, 0.95], [0.95, 0.88], [0.35, 1.25], [0.2, 1.25]], 0.7, 0.05), C.glass, [0, 0, 0]); // para-brisa
    P.add('matte', U.box, C.dark, [0, 1.15, -1.25], [0.5, 0.16, 0.6]);                                    // entrada de ar
    P.add('glow', U.box, col.neon, [0, 1.15, -0.94], [0.4, 0.08, 0.02]);
    for (const sx of [-1, 1]) {
      P.add('gloss', U.cylZ, col.paint, [sx * 1.0, 0.6, -0.2], [0.3, 0.26, 3.0]);                         // motores laterais
      P.add('gloss', U.cone, col.paint, [sx * 1.0, 0.6, 1.6], [0.3, 0.6, 0.26], [Math.PI / 2, 0, 0]);
      P.add('gloss', U.box, col.accent, [sx * 1.0, 0.86, -0.1], [0.12, 0.03, 2.4]);
      P.add('gloss', U.box, col.paint, [sx * 0.7, 0.64, -0.6], [0.5, 0.06, 1.4]);                         // asa de ligação
      P.add('matte', U.cylZ, C.metal, [sx * 1.0, 0.6, -1.8], [0.25, 0.22, 0.3]);                          // bocais
      P.add('glow', U.cylZ, col.neon, [sx * 1.0, 0.6, -1.96], [0.2, 0.17, 0.03]);
      P.add('gloss', profile([[-1.75, 0.8], [-1.15, 0.8], [-1.55, 1.55], [-1.85, 1.55]], 0.07, 0.025), col.accent, [sx * 1.0, 0, 0]); // aletas
      P.add('glow', U.box, col.neon, [sx * 1.0, 0.33, -0.2], [0.16, 0.03, 2.6]);                          // neon por baixo
      P.add('glow', U.sph, 0xfff2c4, [sx * 1.0, 0.6, 1.9], [0.07, 0.07, 0.07]);
      P.add('glow', U.box, 0xff3048, [sx * 0.35, 0.8, -1.86], [0.25, 0.06, 0.03]);
      for (const z of [1.0, -1.1]) P.add('glow', U.disc, col.neon, [sx * 1.0, 0.1, z], [0.34, 1, 0.34]);
    }
    driver(P, -0.3, 0.62, col.suit, col.helmet, col.paint);
    return {
      P, hover: true, flames: [[-1.0, 0.6, -2.08, 0.85], [1.0, 0.6, -2.08, 0.85]],
      // flutua: os propulsores não giram nem esterçam, então vão fundidos na carroceria (4 draw calls a menos)
      pods: [[1.0, 1.0, 0.28, 0.3], [-1.0, 1.0, 0.28, 0.3], [1.0, -1.1, 0.28, 0.3], [-1.0, -1.1, 0.28, 0.3]],
      pod: (r, w) => hoverGeo({ r, w, energy: col.neon }),
      wheels: [],
    };
  },

  buggy(col) {
    const P = new Parts();
    P.add('matte', profile([[-1.5, 0.42], [1.4, 0.42], [1.95, 0.7], [1.2, 0.78], [-1.5, 0.78]], 1.5, 0.08), C.dark, [0, 0, 0]); // chassi/protetor
    P.add('gloss', profile([[-1.2, 0.72], [1.15, 0.72], [1.75, 0.88], [1.78, 1.05], [1.0, 1.1], [0.3, 1.0], [-0.6, 1.0], [-1.2, 1.12]], 1.4, 0.12), col.paint, [0, 0, 0]);
    for (const sx of [-1, 1]) {
      P.add('gloss', U.arch, col.paint, [sx * 1.25, 0.55, 1.38], [0.62, 0.7, 0.7]);           // para-lamas em arco
      P.add('gloss', U.arch, col.paint, [sx * 1.3, 0.66, -1.25], [0.74, 0.82, 0.82]);
      P.tube('matte', [sx * 0.6, 0.8, 1.1], [sx * 1.2, 0.6, 1.35], 0.07, C.metal);             // suspensão
      P.tube('matte', [sx * 0.6, 0.8, -1.0], [sx * 1.25, 0.7, -1.25], 0.08, C.metal);
      P.add('glow', U.box, col.neon, [sx * 0.72, 0.6, 0.1], [0.04, 0.06, 2.2]);
    }
    // gaiola
    const cage = col.accent, y0 = 0.95, y1 = 2.25;
    const pts = [[-0.62, -0.95], [0.62, -0.95], [-0.62, 0.35], [0.62, 0.35]];
    for (const [x, z] of pts) P.tube('matte', [x, y0, z], [x * 0.85, y1, z + (z > 0 ? -0.25 : 0.1)], 0.065, cage);
    P.tube('matte', [-0.53, y1, 0.1], [0.53, y1, 0.1], 0.065, cage);
    P.tube('matte', [-0.53, y1, -0.85], [0.53, y1, -0.85], 0.065, cage);
    P.tube('matte', [-0.53, y1, 0.1], [-0.53, y1, -0.85], 0.065, cage);
    P.tube('matte', [0.53, y1, 0.1], [0.53, y1, -0.85], 0.065, cage);
    P.tube('matte', [-0.62, y0, -0.95], [0.53, y1, -0.85], 0.055, cage);
    // barra de faróis
    P.add('matte', U.box, C.dark, [0, y1 + 0.12, 0.12], [1.15, 0.16, 0.16]);
    for (const x of [-0.42, -0.14, 0.14, 0.42]) P.add('glow', U.cylZ, 0xfff2c4, [x, y1 + 0.12, 0.21], [0.09, 0.09, 0.03]);
    P.add('matte', U.box, C.dark, [0, 0.9, 1.85], [0.9, 0.3, 0.08]);                          // grade
    for (const sx of [-1, 1]) P.add('glow', U.sph, 0xfff2c4, [sx * 0.55, 0.95, 1.8], [0.13, 0.13, 0.06]);
    P.add('matte', U.box, C.metal, [0, 1.05, -1.45], [0.95, 0.5, 0.55]);                      // motor
    P.add('matte', U.cylX, C.chrome, [0, 1.42, -1.4], [0.7, 0.16, 0.16]);                     // filtro de ar
    for (const sx of [-1, 1]) P.add('matte', U.cylZ, C.chrome, [sx * 0.38, 0.88, -1.95], [0.1, 0.1, 0.5]);
    P.add('matte', U.torus, C.rubber, [0, 1.25, -1.88], [0.42, 0.42, 1.1]);                   // estepe
    P.add('matte', U.cylZ, C.metal, [0, 1.25, -1.88], [0.22, 0.22, 0.16]);
    driver(P, -0.3, 0.95, col.suit, col.helmet, col.paint);
    return {
      P, flames: [[-0.38, 0.88, -2.25, 0.65], [0.38, 0.88, -2.25, 0.65]],
      wheels: [[1.25, 1.38, 0.55, 0.46, 1], [-1.25, 1.38, 0.55, 0.46, 1], [1.3, -1.25, 0.66, 0.6, 0], [-1.3, -1.25, 0.66, 0.6, 0]],
      wheel: (r, w) => wheelGeo({ r, w, tread: true, rim: C.dark, hub: col.accent, spokes: 6 }),
    };
  },

  formula(col) {
    const P = new Parts();
    P.add('matte', U.box, C.dark, [0, 0.27, -0.1], [1.9, 0.07, 3.2]);                        // assoalho
    P.add('gloss', profile([[-1.3, 0.3], [2.55, 0.3], ['q', 2.85, 0.32, 2.8, 0.42], [1.4, 0.62], [0.4, 0.82], [-1.3, 0.82]], 0.62, 0.12), col.paint, [0, 0, 0]);
    P.add('gloss', profile([[-1.65, 0.6], [-0.5, 0.82], [-0.32, 1.38], [-0.62, 1.45], [-1.65, 0.92]], 0.5, 0.1), col.paint, [0, 0, 0]); // entrada de ar
    P.add('matte', U.box, C.dark, [0, 1.25, -0.36], [0.3, 0.22, 0.06]);
    for (const sx of [-1, 1]) {
      P.add('gloss', profile([[-1.1, 0.3], [0.55, 0.3], [0.75, 0.6], [0.35, 0.72], [-1.1, 0.56]], 0.55, 0.1), col.paint, [sx * 0.6, 0, 0]); // sidepods
      P.add('gloss', U.box, col.accent, [sx * 0.6, 0.73, -0.25], [0.42, 0.04, 1.0]);
      P.add('matte', U.box, C.dark, [sx * 1.2, 0.36, 2.72], [0.04, 0.24, 0.5]);              // placas da asa dianteira
      P.add('gloss', U.box, col.accent, [sx * 0.95, 1.28, -1.85], [0.05, 0.6, 0.68]);        // placas da asa traseira
      P.tube('matte', [sx * 0.3, 0.55, 1.75], [sx * 1.1, 0.45, 1.45], 0.045, C.dark);       // braços da suspensão
      P.tube('matte', [sx * 0.45, 0.5, -0.9], [sx * 1.1, 0.55, -1.15], 0.045, C.dark);
      P.add('matte', U.box, C.dark, [sx * 0.38, 0.98, 0.35], [0.18, 0.08, 0.06]);           // retrovisores
      P.add('glow', U.box, col.neon, [sx * 0.88, 0.32, -0.3], [0.04, 0.05, 1.4]);
    }
    P.add('gloss', U.box, col.accent, [0, 0.28, 2.75], [2.4, 0.05, 0.42]);                   // asa dianteira
    P.add('gloss', U.box, col.paint, [0, 0.38, 2.68], [2.2, 0.04, 0.22], [-0.25, 0, 0]);
    P.add('matte', U.box, C.dark, [0, 0.95, -1.78], [0.08, 0.55, 0.2]);                       // pilone
    P.add('gloss', U.box, col.paint, [0, 1.3, -1.85], [1.9, 0.06, 0.48], [0.1, 0, 0]);      // asa traseira
    P.add('gloss', U.box, col.accent, [0, 1.48, -1.97], [1.9, 0.05, 0.22], [0.45, 0, 0]);
    P.add('matte', U.halo, C.dark, [0, 1.22, -0.1], [1.05, 1.25, 1], [Math.PI / 2 - 0.12, 0, 0]); // halo
    P.tube('matte', [0, 0.8, 0.5], [0, 1.22, 0.42], 0.05, C.dark);
    P.add('glow', U.box, 0xff3048, [0, 0.5, -1.95], [0.2, 0.1, 0.05]);                       // luz de chuva
    driver(P, -0.05, 0.42, col.suit, col.helmet, col.paint);
    return {
      P, flames: [[0, 0.62, -2.05, 0.85]],
      wheels: [[1.2, 1.45, 0.45, 0.4, 1], [-1.2, 1.45, 0.45, 0.4, 1], [1.22, -1.15, 0.56, 0.56, 0], [-1.22, -1.15, 0.56, 0.56, 0]],
      wheel: (r, w) => wheelGeo({ r, w, slick: true, rim: 0x2e313b, hub: col.accent, spokes: 8 }),
    };
  },
};

// cores derivadas da cor do time: pintura, detalhe, neon (mais claro), macacão
function palette(color, accent) {
  const paint = new THREE.Color(color);
  const neon = paint.clone().lerp(new THREE.Color(0xffffff), 0.35);
  const suit = paint.clone().multiplyScalar(0.35);
  return { paint: paint.getHex(), accent, helmet: accent, neon: neon.getHex(), suit: suit.getHex() };
}

export function buildKart(model, color, accent = 0xffffff) {
  const def = (Object.hasOwn(MODELS, model) ? MODELS[model] : MODELS[DEFAULT_KART])(palette(color, accent));
  const root = new THREE.Group(), body = new THREE.Group();
  root.add(body);
  for (const [x, z, r, w] of def.pods || []) { const g = def.pod(r, w); def.P.raw('matte', g, [x, r, z]); g.dispose(); }
  for (const layer of ['gloss', 'matte', 'glow']) { const m = def.P.mesh(layer); if (m) body.add(m); }
  const wheels = [], fronts = [], owned = [], axles = new Map();
  for (const [x, z, r, w, front] of def.wheels) {
    if (!front) {
      // traseiras giram juntas e não esterçam: viram um eixo só (1 draw call para as duas)
      const key = z + ':' + r + ':' + w;
      if (!axles.has(key)) axles.set(key, { z, r, w, xs: [] });
      axles.get(key).xs.push(x);
      continue;
    }
    const piv = new THREE.Group();
    piv.position.set(x, r, z);
    root.add(piv);
    const g = def.wheel(r, w, front);
    owned.push(g);
    const wm = new THREE.Mesh(g, MATS.matte);
    piv.add(wm);
    wheels.push(wm);
    fronts.push(piv);
  }
  for (const a of axles.values()) {
    const base = def.wheel(a.r, a.w, 0);
    const g = merge(a.xs.map((x) => base.clone().translate(x, 0, 0)));
    base.dispose();
    owned.push(g);
    const piv = new THREE.Group();
    piv.position.set(0, a.r, a.z);
    root.add(piv);
    const wm = new THREE.Mesh(g, MATS.matte);
    piv.add(wm);
    wheels.push(wm);
  }
  const flames = def.flames.map(([x, y, z, k]) => {
    const f = new THREE.Mesh(FLAME_GEO, MATS.flame);
    f.position.set(x, y, z); f.rotation.x = -Math.PI / 2; f.userData.k = k;
    body.add(f);
    return f;
  });
  const shadow = new THREE.Mesh(SHADOW_GEO, MATS.shadow);
  shadow.scale.set(1.9, 1, 2.6); shadow.position.y = 0.05;
  root.add(shadow);
  // f = 0 desliga (esconde: chama apagada não gasta draw call); ~1 = boost normal
  const setFlame = (f) => {
    const on = f > 0;
    for (const m of flames) {
      m.visible = on;
      if (on) { const k = m.userData.k * f; m.scale.set(0.4 * k, 1.4 * k * (1 + Math.random() * 0.3), 0.4 * k); }
    }
  };
  setFlame(0);
  // libera só o que é deste kart (camadas fundidas e rodas); materiais e moldes são compartilhados
  const dispose = () => {
    for (const m of body.children) if (m.geometry && m.geometry !== FLAME_GEO) m.geometry.dispose();
    for (const g of owned) g.dispose();
  };
  return { model: Object.hasOwn(MODELS, model) ? model : DEFAULT_KART, hover: !!def.hover, root, body, wheels, fronts, flames, shadow, setFlame, dispose };
}
