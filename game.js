import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  BOULDERS,
  BRIDGE,
  CHECKPOINTS,
  CHEVRONS,
  COURSE_LEN,
  RAMPS,
  SCENIC_ROCKS,
  START_FLAT_END,
  TREES,
  baseY,
  bridgeDeckY,
  clamp,
  mix,
  rampHeightAt,
  ridgeHalfWidth,
  sm,
  terrainYFromTrail,
  trailD2xDs2,
  trailHalfWidth,
  trailToWorld,
  trailX,
  trailYaw,
} from './course.mjs';
import { aiControl, createRider, stepRider } from './physics.mjs';
import { SoundEngine } from './audio.mjs';

const $ = id => document.getElementById(id);
const { sin, cos, abs, min, max, PI, exp, sqrt, floor } = Math;
const TAU = PI * 2;
const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const C = hex => new T.Color(hex);

// ---------- Renderer, Scene, Golden-Hour Lighting & Sky ----------
const canvas = $('world');
const renderer = new T.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  powerPreference: 'high-performance',
});
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFSoftShadowMap;
renderer.outputColorSpace = T.SRGBColorSpace;

const scene = new T.Scene();
scene.background = C(0x88b9dc);
scene.fog = new T.FogExp2(0xbad4e8, 0.00185);

const cam = new T.PerspectiveCamera(62, 1, 0.04, 2600);

const sun = new T.DirectionalLight(0xffe4b8, 2.65);
sun.castShadow = true;
sun.shadow.mapSize.set(1024, 1024);
Object.assign(sun.shadow.camera, {
  left: -16,
  right: 16,
  top: 16,
  bottom: -16,
  near: 1,
  far: 85,
});
sun.shadow.normalBias = 0.03;
sun.shadow.bias = -0.0004;

const hemi = new T.HemisphereLight(0x9fd3ff, 0x8a6d4b, 1.38);
scene.add(hemi, sun, sun.target);

// Panoramic city + snow-peaks sky dome using the bundled base64 city.png.
const texLoader = new T.TextureLoader();
const skyTex = texLoader.load(
  skyline,
  () => {
    $('loader').hidden = true;
  },
  undefined,
  () => {
    $('loader').hidden = true;
  }
);
skyTex.colorSpace = T.SRGBColorSpace;
skyTex.wrapS = T.MirroredRepeatWrapping;
// Guarantee loader dismisses quickly even if texture decode delays.
setTimeout(() => {
  const ld = $('loader');
  if (ld) ld.hidden = true;
}, 1800);

const sky = new T.Mesh(
  new T.SphereGeometry(2000, 40, 24),
  new T.ShaderMaterial({
    uniforms: { map: { value: skyTex } },
    side: T.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader:
      'varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform sampler2D map;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float angle = atan(d.x, -d.z);
        float u = 0.5 + 0.495 * tanh(angle * 0.88);
        float v = 0.785 + asin(clamp(d.y, -1.0, 1.0)) / 1.27;
        vec3 c = texture2D(map, vec2(u, clamp(v, 0.001, 0.999))).rgb;
        c = mix(c, vec3(0.11, 0.38, 0.76), smoothstep(0.90, 1.02, v));
        c = mix(c, vec3(0.24, 0.35, 0.43), 1.0 - smoothstep(-0.14, 0.06, v));
        gl_FragColor = vec4(c * 0.94 + vec3(0.03, 0.04, 0.05), 1.0);
        #include <colorspace_fragment>
      }
    `,
  })
);
sky.renderOrder = -10;
scene.add(sky);

// ---------- Shared Material & Texture Helpers ----------
let seed = 913;
function rand() {
  seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
  return (seed >>> 0) / 4294967296;
}

function makeCanvasTexture(size, draw) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  draw(cv.getContext('2d'), size);
  const t = new T.CanvasTexture(cv);
  t.wrapS = t.wrapT = T.RepeatWrapping;
  t.anisotropy = min(4, renderer.capabilities.getMaxAnisotropy());
  return t;
}

const gritTex = makeCanvasTexture(256, (ctx, n) => {
  const img = ctx.createImageData(n, n);
  for (let i = 0; i < n * n; i++) {
    const x = i % n;
    const y = (i / n) | 0;
    const wave = sin(x * 0.098) * cos(y * 0.098) * 14 + sin((x + y) * 0.07) * 9;
    const c = clamp(210 + (rand() - 0.5) * 62 + wave, 110, 255);
    img.data[i * 4] = c;
    img.data[i * 4 + 1] = c;
    img.data[i * 4 + 2] = c;
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  for (let i = 0; i < 1600; i++) {
    ctx.fillStyle = rand() < 0.45 ? 'rgba(60,48,34,0.28)' : 'rgba(255,248,230,0.26)';
    ctx.fillRect(rand() * n, rand() * n, 1 + rand() * 3, 1 + rand() * 2);
  }
});

const plankTex = makeCanvasTexture(256, (ctx, n) => {
  ctx.fillStyle = '#8d643d';
  ctx.fillRect(0, 0, n, n);
  const boards = 8;
  const bh = n / boards;
  for (let i = 0; i < boards; i++) {
    const shade = 0.85 + rand() * 0.3;
    ctx.fillStyle = `rgb(${Math.round(148 * shade)},${Math.round(104 * shade)},${Math.round(64 * shade)})`;
    ctx.fillRect(0, i * bh + 1, n, bh - 2);
    ctx.fillStyle = 'rgba(42,26,12,0.45)';
    ctx.fillRect(0, i * bh, n, 2);
    for (let g = 0; g < 6; g++) {
      ctx.fillStyle = 'rgba(65,42,22,0.16)';
      ctx.fillRect(0, i * bh + rand() * bh, n, 1.5);
    }
  }
});
plankTex.colorSpace = T.SRGBColorSpace;

const chevronTex = makeCanvasTexture(128, (ctx, n) => {
  ctx.fillStyle = '#182027';
  ctx.fillRect(0, 0, n, n);
  ctx.strokeStyle = '#ffbe26';
  ctx.lineWidth = 22;
  ctx.lineCap = 'square';
  ctx.lineJoin = 'miter';
  ctx.beginPath();
  ctx.moveTo(32, 22);
  ctx.lineTo(88, 64);
  ctx.lineTo(32, 106);
  ctx.stroke();
});
chevronTex.colorSpace = T.SRGBColorSpace;

const finishTex = makeCanvasTexture(256, (ctx, n) => {
  const cells = 8;
  const sz = n / cells;
  for (let r = 0; r < cells; r++) {
    for (let c = 0; c < cells; c++) {
      ctx.fillStyle = (r + c) % 2 === 0 ? '#f6f6f0' : '#141a20';
      ctx.fillRect(c * sz, r * sz, sz, sz);
    }
  }
});
finishTex.colorSpace = T.SRGBColorSpace;
finishTex.repeat.set(3, 0.5);

const stdMat = (color, metalness = 0, roughness = 0.78) =>
  new T.MeshStandardMaterial({ color, metalness, roughness });

const makeSignMat = (text, bg, fg, size = 120, w = 512, h = 160) => {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.font = `900 italic ${size}px Arial, sans-serif`;
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + 4, w - 28);
  const t = new T.CanvasTexture(cv);
  t.colorSpace = T.SRGBColorSpace;
  return new T.MeshBasicMaterial({ map: t, side: T.DoubleSide });
};

const grp = (parent = scene) => {
  const g = new T.Group();
  parent.add(g);
  return g;
};

function addMesh(parent, geo, mat, pos = [0, 0, 0], cast = true, receive = true) {
  const m = new T.Mesh(geo, mat);
  m.position.set(pos[0], pos[1], pos[2]);
  m.castShadow = cast;
  m.receiveShadow = receive;
  parent.add(m);
  return m;
}

const unitBox = new T.BoxGeometry(1, 1, 1);
const unitSphere = new T.SphereGeometry(1, 12, 10);
const cylCache = new Map();

function box(g, m, p, sz, cast = true) {
  const o = addMesh(g, unitBox, m, p, cast, true);
  o.scale.set(sz[0], sz[1], sz[2]);
  return o;
}

function ball(g, m, p, sz, cast = true) {
  const o = addMesh(g, unitSphere, m, p, cast, true);
  o.scale.set(sz[0], sz[1], sz[2]);
  return o;
}

function tube(g, m, a, b, r1, r2 = r1, seg = 8, cast = true) {
  const va = V(a[0], a[1], a[2]);
  const vb = V(b[0], b[1], b[2]);
  const dir = vb.sub(va);
  const len = dir.length();
  const key = `${r1.toFixed(3)}_${r2.toFixed(3)}_${seg}`;
  let geo = cylCache.get(key);
  if (!geo) {
    geo = new T.CylinderGeometry(r2, r1, 1, seg);
    cylCache.set(key, geo);
  }
  const o = addMesh(g, geo, m, va.addScaledVector(dir, 0.5).toArray(), cast, true);
  o.scale.y = len;
  o.quaternion.setFromUnitVectors(V(0, 1, 0), dir.normalize());
  return o;
}

function batchGroup(g) {
  const buckets = new Map();
  for (const child of [...g.children]) {
    if (!child.isMesh) continue;
    child.updateMatrix();
    let geo = child.geometry.clone().applyMatrix4(child.matrix);
    if (geo.index) geo = geo.toNonIndexed();
    if (!buckets.has(child.material)) buckets.set(child.material, []);
    buckets.get(child.material).push(geo);
    g.remove(child);
  }
  for (const [m, geos] of buckets) {
    addMesh(g, mergeGeometries(geos), m, [0, 0, 0], true, true);
  }
}

// ---------- Opaque Vertex-Colored Terrain Chunks (Dirt Trail + Berms + Meadow + Cliffs) ----------
const terrainMat = new T.MeshStandardMaterial({
  map: gritTex,
  vertexColors: true,
  roughness: 0.94,
  metalness: 0.0,
  bumpMap: gritTex,
  bumpScale: 0.065,
  side: T.FrontSide,
});

const LAT_SAMPLES = [
  -34, -26, -21, -18, -15.5, -13.5, -11.5, -9.8, -8.2, -6.8, -5.6, -4.6, -3.7, -2.9, -2.2,
  -1.5, -0.9, -0.35, 0, 0.35, 0.9, 1.5, 2.2, 2.9, 3.7, 4.6, 5.6, 6.8, 8.2, 9.8, 11.5,
  13.5, 15.5, 18, 21, 26, 34,
];

const cDirt = C(0x9e7b50);
const cRut = C(0x735432);
const cDust = C(0xb89668);
const cGrassDark = C(0x456e24);
const cGrassWarm = C(0x88a73a);
const cCliffDark = C(0x565c59);
const cCliffLight = C(0x9d988b);
const cEdgeGrass = C(0x6d7d38);
const tmpCol = new T.Color();

const terrainChunks = [];
const CHUNK_LEN = 80;
const STEP_S = 2.0;

function buildTerrainChunk(sStart, len) {
  const rows = Math.round(len / STEP_S);
  const cols = LAT_SAMPLES.length;
  const pos = [];
  const col = [];
  const uvs = [];
  const idx = [];

  for (let i = 0; i <= rows; i++) {
    const s = sStart + i * STEP_S;
    const thw = trailHalfWidth(s);
    const rhw = ridgeHalfWidth(s);
    const curv = Math.abs(trailD2xDs2(s));
    const cx = trailX(s);

    for (let j = 0; j < cols; j++) {
      const lat = LAT_SAMPLES[j];
      const a = abs(lat);
      const { wx, wz } = trailToWorld(s, lat);
      const y = terrainYFromTrail(s, lat);

      pos.push(wx, y, wz);
      uvs.push((wx - cx) * 0.22, s * 0.22);

      // Compute crisp visual material zones: dirt singletrack + twin ruts + grass + cliff rock.
      const dirtFactor = 1 - sm((a - (thw - 0.35)) / 1.45);
      const cliffFactor = sm((a - (rhw - 0.35)) / 2.2);

      // Grass base with organic sunlit variation.
      const gw = clamp(0.45 + 0.32 * sin(s * 0.08 + lat * 0.35) + 0.18 * cos(s * 0.19 - lat * 0.5), 0, 1);
      tmpCol.copy(cGrassDark).lerp(cGrassWarm, gw);

      // Slight dusty grass verge along trail shoulders.
      const verge = sm(1 - abs(a - thw) / 1.6);
      tmpCol.lerp(cEdgeGrass, verge * 0.45);

      // Warm packed dirt trail with twin dark tire ruts & sunlit center crown.
      if (dirtFactor > 0.001) {
        const rut = Math.exp(-Math.pow((a - 0.72) / 0.5, 2)) + 0.5 * Math.exp(-Math.pow((a - 1.95) / 0.55, 2)) * (curv > 0.008 ? 1 : 0);
        const centerDust = Math.exp(-Math.pow(lat / 0.45, 2));
        const dCol = cDirt.clone().lerp(cDust, centerDust * 0.35).lerp(cRut, clamp(rut * 0.52, 0, 0.65));
        tmpCol.lerp(dCol, dirtFactor);
      }

      // Rocky slate cliffs past ridge edge.
      if (cliffFactor > 0.001) {
        const strata = clamp(0.45 + 0.35 * sin(y * 0.65 + s * 0.13) + 0.2 * cos(lat * 0.4), 0, 1);
        const rCol = cCliffDark.clone().lerp(cCliffLight, strata);
        tmpCol.lerp(rCol, cliffFactor);
      }

      // Slightly darker ground inside the carved canyon gully below the bridge.
      if (s > 1012 && s < 1068) {
        const g = Math.sin(PI * (s - 1012) / 56);
        tmpCol.multiplyScalar(1 - 0.22 * g * g);
      }

      col.push(tmpCol.r, tmpCol.g, tmpCol.b);

      if (i > 0 && j > 0) {
        const l = i * cols + j;
        const a0 = l - cols - 1;
        const b0 = l - cols;
        const c0 = l - 1;
        const d0 = l;
        // Upward (+Y) winding for FrontSide.
        idx.push(a0, b0, d0, a0, d0, c0);
      }
    }
  }

  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();

  const m = addMesh(scene, g, terrainMat, [0, 0, 0], false, true);
  terrainChunks.push({ midS: sStart + len * 0.5, mesh: m });
}

for (let s = -40; s < COURSE_LEN + 120; s += CHUNK_LEN) {
  buildTerrainChunk(s, CHUNK_LEN);
}

// ---------- Handcrafted World Structures (Start Deck, Ramps, Bridge, Gates, Chevrons) ----------
const timberMat = new T.MeshStandardMaterial({ map: plankTex, roughness: 0.88, metalness: 0.02 });
const timberDark = stdMat(0x523925, 0.02, 0.9);
const amberMat = stdMat(0xffa91f, 0.12, 0.45);
const amberGlow = new T.MeshStandardMaterial({
  color: 0xffc038,
  emissive: 0xff8c00,
  emissiveIntensity: 0.35,
  roughness: 0.4,
});
const limeMat = new T.MeshStandardMaterial({
  color: 0xd2ff37,
  emissive: 0x7ca600,
  emissiveIntensity: 0.45,
  roughness: 0.38,
});
const steelMat = stdMat(0x3a434a, 0.55, 0.42);
const chevronMat = new T.MeshStandardMaterial({ map: chevronTex, roughness: 0.55 });
const finishMat = new T.MeshStandardMaterial({ map: finishTex, roughness: 0.5, side: T.DoubleSide });

// Start Deck & Summit Gate
{
  const g = grp();
  const deck = box(g, timberMat, [0, -0.08, -2], [9.2, 0.22, 16], true);
  deck.receiveShadow = true;
  for (const side of [-1, 1]) {
    box(g, timberDark, [side * 4.5, 0.42, -2], [0.24, 0.85, 16]);
    box(g, amberMat, [side * 4.5, 0.9, -2], [0.3, 0.12, 16]);
    // Gate pillars at s = 9
    box(g, timberDark, [side * 4.35, 2.5, -9], [0.36, 5.1, 0.36]);
  }
  box(g, timberDark, [0, 4.95, -9], [9.2, 0.48, 0.48]);
  const sign = addMesh(g, new T.PlaneGeometry(7.2, 1.35), makeSignMat('SKYBREAK', '#121f2a', '#d2ff37', 120), [0, 4.95, -8.72], false, false);
  const signBack = addMesh(g, new T.PlaneGeometry(7.2, 1.35), makeSignMat('SUMMIT', '#121f2a', '#ffa91f', 120), [0, 4.95, -9.28], false, false);
  signBack.rotation.y = PI;
  // Clean painted start line
  box(g, new T.MeshBasicMaterial({ color: 0xf6f6ec }), [0, 0.04, 0], [8.8, 0.02, 0.36], false);
  void sign;
}

// 9 Wooden Jump Ramps matching course.mjs RAMPS geometry exactly
function buildRampMesh(r) {
  const g = grp();
  const segs = 10;
  const pos = [];
  const uvs = [];
  const idx = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const s = mix(r.s0, r.s1, t);
    const topY = rampHeightAt(r, s);
    const wL = trailToWorld(s, r.lat - r.halfW);
    const wR = trailToWorld(s, r.lat + r.halfW);
    pos.push(wL.wx, topY + 0.02, wL.wz);
    uvs.push(0, t * 2.5);
    pos.push(wR.wx, topY + 0.02, wR.wz);
    uvs.push(1, t * 2.5);
    if (i > 0) {
      const k = i * 2;
      idx.push(k - 2, k - 1, k + 1, k - 2, k + 1, k);
    }
  }
  const deckGeo = new T.BufferGeometry();
  deckGeo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  deckGeo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  deckGeo.setIndex(idx);
  deckGeo.computeVertexNormals();
  addMesh(g, deckGeo, timberMat, [0, 0, 0], true, true);

  // Side walls / stringers and vertical timber struts under the lip.
  for (const side of [-1, 1]) {
    const sPos = [];
    const sIdx = [];
    for (let i = 0; i <= segs; i++) {
      const t = i / segs;
      const s = mix(r.s0, r.s1, t);
      const lat = r.lat + side * r.halfW;
      const w = trailToWorld(s, lat);
      const top = rampHeightAt(r, s) + 0.02;
      const bot = terrainYFromTrail(s, lat) - 0.5;
      sPos.push(w.wx, top, w.wz, w.wx, bot, w.wz);
      if (i > 0) {
        const k = i * 2;
        if (side > 0) sIdx.push(k - 2, k - 1, k + 1, k - 2, k + 1, k);
        else sIdx.push(k - 2, k + 1, k - 1, k - 2, k, k + 1);
      }
    }
    const wallGeo = new T.BufferGeometry();
    wallGeo.setAttribute('position', new T.Float32BufferAttribute(sPos, 3));
    wallGeo.setIndex(sIdx);
    wallGeo.computeVertexNormals();
    addMesh(g, wallGeo, timberDark, [0, 0, 0], true, true);

    // Subtle raised side edge rail.
    const lipStart = trailToWorld(r.s0, r.lat + side * r.halfW);
    const lipEnd = trailToWorld(r.s1, r.lat + side * r.halfW);
    tube(
      g,
      amberMat,
      [lipStart.wx, rampHeightAt(r, r.s0) + 0.08, lipStart.wz],
      [lipEnd.wx, rampHeightAt(r, r.s1) + 0.08, lipEnd.wz],
      0.08,
      0.08,
      6
    );
  }

  // Bright amber/orange takeoff strip at lip for instant visual sightline.
  const endC = trailToWorld(r.s1 - 0.45, r.lat);
  const strip = box(g, amberGlow, [endC.wx, rampHeightAt(r, r.s1 - 0.45) + 0.06, endC.wz], [r.halfW * 2.02, 0.12, 0.9], false);
  strip.rotation.y = trailYaw(r.s1);
  // Pair of small wooden lip marker flags on each side.
  for (const side of [-1, 1]) {
    const fw = trailToWorld(r.s1 - 0.15, r.lat + side * (r.halfW + 0.12));
    const fy = rampHeightAt(r, r.s1 - 0.15);
    box(g, timberDark, [fw.wx, fy + 0.75, fw.wz], [0.1, 1.5, 0.1]);
    box(g, amberMat, [fw.wx, fy + 1.35, fw.wz], [0.35, 0.28, 0.08], false);
  }
}

for (const r of RAMPS) buildRampMesh(r);

// Timber Canyon Bridge (s = 1016..1064)
{
  const g = grp();
  const segs = 24;
  const pos = [];
  const uvs = [];
  const idx = [];
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const s = mix(BRIDGE.s0 - 1, BRIDGE.s1 + 1, t);
    const y = bridgeDeckY(s);
    const wL = trailToWorld(s, -BRIDGE.halfW);
    const wR = trailToWorld(s, BRIDGE.halfW);
    pos.push(wL.wx, y, wL.wz, wR.wx, y, wR.wz);
    uvs.push(0, t * 14, 1, t * 14);
    if (i > 0) {
      const k = i * 2;
      idx.push(k - 2, k - 1, k + 1, k - 2, k + 1, k);
    }
  }
  const deckGeo = new T.BufferGeometry();
  deckGeo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  deckGeo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  deckGeo.setIndex(idx);
  deckGeo.computeVertexNormals();
  addMesh(g, deckGeo, timberMat, [0, 0, 0], true, true);

  // Guardrails, vertical posts, and deep support piers into the canyon.
  for (const side of [-1, 1]) {
    for (let i = 0; i < segs; i++) {
      const sA = mix(BRIDGE.s0, BRIDGE.s1, i / segs);
      const sB = mix(BRIDGE.s0, BRIDGE.s1, (i + 1) / segs);
      const pA = trailToWorld(sA, side * (BRIDGE.halfW + 0.05));
      const pB = trailToWorld(sB, side * (BRIDGE.halfW + 0.05));
      const yA = bridgeDeckY(sA);
      const yB = bridgeDeckY(sB);
      tube(g, timberDark, [pA.wx, yA + 0.95, pA.wz], [pB.wx, yB + 0.95, pB.wz], 0.08, 0.08, 6);
      tube(g, timberDark, [pA.wx, yA + 0.45, pA.wz], [pB.wx, yB + 0.45, pB.wz], 0.05, 0.05, 6);
      tube(g, timberDark, [pA.wx, yA - 0.16, pA.wz], [pB.wx, yB - 0.16, pB.wz], 0.16, 0.16, 6);
    }
    for (let s = BRIDGE.s0; s <= BRIDGE.s1 + 0.5; s += 8) {
      const p = trailToWorld(s, side * BRIDGE.halfW);
      const yTop = bridgeDeckY(s);
      const yGround = terrainYFromTrail(s, side * BRIDGE.halfW) - 1.5;
      tube(g, timberDark, [p.wx, yGround, p.wz], [p.wx, yTop + 1.15, p.wz], 0.15, 0.12, 6);
    }
  }
  // Entry and exit portal arches.
  for (const s of [BRIDGE.s0, BRIDGE.s1]) {
    const yaw = trailYaw(s);
    const p = trailToWorld(s, 0);
    const y = bridgeDeckY(s);
    const portal = grp(g);
    portal.position.set(p.wx, y, p.wz);
    portal.rotation.y = yaw;
    box(portal, timberDark, [-BRIDGE.halfW, 2.2, 0], [0.28, 4.4, 0.28]);
    box(portal, timberDark, [BRIDGE.halfW, 2.2, 0], [0.28, 4.4, 0.28]);
    box(portal, amberMat, [0, 4.25, 0], [BRIDGE.halfW * 2 + 0.6, 0.36, 0.32]);
  }
}

// Checkpoints & Checkered Finish Arch
const checkpointMeshes = [];
CHECKPOINTS.forEach((s, idx) => {
  const isFinish = idx === CHECKPOINTS.length - 1;
  const g = grp();
  const c = trailToWorld(s, 0);
  const y = terrainYFromTrail(s, 0);
  g.position.set(c.wx, y, c.wz);
  g.rotation.y = trailYaw(s);
  const half = isFinish ? 5.2 : trailHalfWidth(s) + 0.4;
  const h = isFinish ? 5.6 : 4.2;
  const postMat = isFinish ? steelMat : timberDark;
  box(g, postMat, [-half, h / 2, 0], [0.3, h, 0.3]);
  box(g, postMat, [half, h / 2, 0], [0.3, h, 0.3]);
  if (isFinish) {
    box(g, steelMat, [0, h, 0], [half * 2 + 0.6, 0.32, 0.36]);
    const banner = addMesh(g, new T.PlaneGeometry(half * 2 - 0.2, 1.35), finishMat, [0, h - 0.72, 0], false, false);
    void banner;
    const fSign = addMesh(g, new T.PlaneGeometry(5.8, 1.05), makeSignMat('FINISH', '#101b24', '#d2ff37', 110), [0, h + 0.55, 0.19], false, false);
    void fSign;
  } else {
    const barMat = amberGlow.clone();
    const bar = box(g, barMat, [0, h, 0], [half * 2 + 0.5, 0.38, 0.28], false);
    checkpointMeshes.push({ index: idx, bar, barMat });
    const flagL = addMesh(g, new T.PlaneGeometry(0.9, 1.4), limeMat, [-half + 0.5, h - 0.85, 0], false, false);
    const flagR = addMesh(g, new T.PlaneGeometry(0.9, 1.4), limeMat, [half - 0.5, h - 0.85, 0], false, false);
    void flagL;
    void flagR;
  }
});

// Corner Chevron Signs (InstancedMesh: posts + arrow boards = 2 draw calls)
if (CHEVRONS.length > 0) {
  const postGeo = new T.BoxGeometry(0.11, 1.65, 0.11);
  const boardGeo = new T.BoxGeometry(0.92, 0.64, 0.08);
  const posts = new T.InstancedMesh(postGeo, timberDark, CHEVRONS.length);
  const boards = new T.InstancedMesh(boardGeo, chevronMat, CHEVRONS.length);
  const dummy = new T.Object3D();
  CHEVRONS.forEach((ch, i) => {
    dummy.position.set(ch.wx, ch.y + 0.78, ch.wz);
    dummy.rotation.set(0, ch.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    posts.setMatrixAt(i, dummy.matrix);

    dummy.position.set(ch.wx, ch.y + 1.42, ch.wz);
    // Flip board horizontally when turning left so arrow always points into the turn.
    dummy.rotation.set(0, ch.yaw + (ch.dir > 0 ? 0 : PI), 0);
    dummy.updateMatrix();
    boards.setMatrixAt(i, dummy.matrix);
  });
  posts.castShadow = true;
  boards.castShadow = true;
  scene.add(posts, boards);
}

// ---------- Lean Instanced Pine Trees, Boulders & Meadow Grass (5 draw calls total!) ----------
{
  // Pine Trees: 1 InstancedMesh trunk + 1 merged multi-tier foliage InstancedMesh
  const trunkGeo = new T.CylinderGeometry(0.1, 0.22, 1, 6);
  const tier1 = new T.ConeGeometry(1.15, 0.52, 7);
  tier1.translate(0, 0.42, 0);
  const tier2 = new T.ConeGeometry(0.86, 0.46, 7);
  tier2.translate(0, 0.68, 0);
  const tier3 = new T.ConeGeometry(0.55, 0.42, 7);
  tier3.translate(0, 0.92, 0);
  const foliageGeo = mergeGeometries([tier1, tier2, tier3]);
  const trunkInst = new T.InstancedMesh(trunkGeo, stdMat(0x523b2a, 0, 0.95), TREES.length);
  const foliageInst = new T.InstancedMesh(foliageGeo, new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.88 }), TREES.length);
  const dummy = new T.Object3D();
  const pinePalette = [C(0x284d32), C(0x315e38), C(0x3c6b39), C(0x224430)];
  TREES.forEach((tr, i) => {
    dummy.position.set(tr.wx, tr.y + tr.trunkH * 0.5 - 0.35, tr.wz);
    dummy.rotation.set(tr.tilt, tr.rot, tr.tilt * 0.5);
    dummy.scale.set(1 + tr.h * 0.08, tr.trunkH + 0.7, 1 + tr.h * 0.08);
    dummy.updateMatrix();
    trunkInst.setMatrixAt(i, dummy.matrix);

    const spread = 1.2 + tr.h * 0.14;
    dummy.position.set(tr.wx, tr.y + tr.h * 0.06, tr.wz);
    dummy.rotation.set(tr.tilt, tr.rot, tr.tilt * 0.5);
    dummy.scale.set(spread, tr.h * 0.92, spread);
    dummy.updateMatrix();
    foliageInst.setMatrixAt(i, dummy.matrix);
    foliageInst.setColorAt(i, pinePalette[i % pinePalette.length]);
  });
  trunkInst.castShadow = false;
  foliageInst.castShadow = true;
  foliageInst.receiveShadow = true;
  scene.add(trunkInst, foliageInst);
}

{
  // Playable + Scenic granite boulders (faceted low-poly dodecahedrons)
  const rockGeo = new T.DodecahedronGeometry(1, 0);
  const rockMat = new T.MeshStandardMaterial({ color: 0xffffff, roughness: 0.9, flatShading: true });
  const allRocks = [...BOULDERS, ...SCENIC_ROCKS];
  const rockInst = new T.InstancedMesh(rockGeo, rockMat, allRocks.length);
  const dummy = new T.Object3D();
  allRocks.forEach((rk, i) => {
    dummy.position.set(rk.wx, rk.y + rk.h * 0.36 - 0.1, rk.wz);
    dummy.rotation.set(rand() * 0.4, rk.rot, rand() * 0.4);
    dummy.scale.set(rk.r * 1.1, rk.h * 0.78, rk.r * 0.95);
    dummy.updateMatrix();
    rockInst.setMatrixAt(i, dummy.matrix);
    const tint = 0.56 + (i % 5) * 0.06;
    rockInst.setColorAt(i, C(0x888b8d).multiplyScalar(tint + 0.35));
  });
  rockInst.castShadow = true;
  rockInst.receiveShadow = true;
  scene.add(rockInst);
}

{
  // Lightweight grass tufts lining the dirt trail edges (~2,800 instances, 6 tris each!)
  const b1 = new T.ConeGeometry(0.11, 0.55, 3);
  b1.translate(-0.08, 0.25, 0);
  b1.rotateZ(0.22);
  const b2 = new T.ConeGeometry(0.1, 0.48, 3);
  b2.translate(0.09, 0.22, 0.04);
  b2.rotateZ(-0.26);
  const tuftGeo = mergeGeometries([b1, b2]);
  const tuftCount = 2600;
  const grassMat = new T.MeshLambertMaterial({ color: 0xffffff });
  const grassInst = new T.InstancedMesh(tuftGeo, grassMat, tuftCount);
  const dummy = new T.Object3D();
  const gA = C(0x527d29);
  const gB = C(0xa5be42);
  let placed = 0;
  for (let i = 0; i < tuftCount; i++) {
    const s = 14 + rand() * (COURSE_LEN - 20);
    if (s > 1008 && s < 1072) continue;
    const thw = trailHalfWidth(s);
    const rhw = ridgeHalfWidth(s);
    const side = rand() < 0.5 ? -1 : 1;
    const lat = side * (thw + 0.25 + rand() * Math.max(2, rhw - thw - 1.2));
    const { wx, wz } = trailToWorld(s, lat);
    const y = terrainYFromTrail(s, lat);
    const sc = 0.65 + rand() * 0.95;
    dummy.position.set(wx, y - 0.04, wz);
    dummy.rotation.set(0, rand() * TAU, 0);
    dummy.scale.set(sc * 0.85, sc, sc * 0.85);
    dummy.updateMatrix();
    grassInst.setMatrixAt(placed, dummy.matrix);
    grassInst.setColorAt(placed, gA.clone().lerp(gB, rand() * 0.85));
    placed++;
  }
  grassInst.count = placed;
  grassInst.receiveShadow = true;
  scene.add(grassInst);
}

// ---------- Articulated Steerable & Suspended 3D Mountain Bike + Rider ----------
const blackMat = stdMat(0x161c21, 0.2, 0.65);
const metalMat = stdMat(0x88969e, 0.82, 0.28);
const goldMat = stdMat(0xf0a630, 0.65, 0.25);
const rubberMat = stdMat(0x1c1c1e, 0.02, 0.95);
const darkMat = stdMat(0x283037, 0.1, 0.72);
const pantsMat = stdMat(0x232d37, 0.02, 0.86);
const shoeMat = stdMat(0x3a322d, 0.02, 0.85);
const whiteMat = stdMat(0xf5f5ef, 0.05, 0.7);
const visorMat = stdMat(0x18232d, 0.55, 0.2);

function makeWheel(parent, zPos = 0) {
  const w = grp(parent);
  w.position.set(0, 0.35, zPos);
  const tire = addMesh(w, new T.TorusGeometry(0.315, 0.042, 8, 28), rubberMat, [0, 0, 0], true, true);
  tire.rotation.y = PI / 2;
  const rim = addMesh(w, new T.TorusGeometry(0.275, 0.016, 6, 24), blackMat, [0, 0, 0], true, true);
  rim.rotation.y = PI / 2;
  const rotor = addMesh(w, new T.TorusGeometry(0.088, 0.008, 4, 16), metalMat, [-0.055, 0, 0], false, false);
  rotor.rotation.y = PI / 2;
  tube(w, metalMat, [-0.075, 0, 0], [0.075, 0, 0], 0.028, 0.028, 6);
  // Subtle gold decal blocks & spokes so wheel spin reads unmistakably!
  for (let i = 0; i < 10; i++) {
    const a = (i * TAU) / 10;
    tube(w, metalMat, [i % 2 ? -0.028 : 0.028, 0, 0], [0, 0.27 * cos(a), 0.27 * sin(a)], 0.004, 0.004, 4, false);
    if (i % 5 === 0) {
      const tag = box(w, goldMat, [0.018, 0.272 * cos(a), 0.272 * sin(a)], [0.012, 0.022, 0.06], false);
      tag.rotation.x = a;
    }
  }
  batchGroup(w);
  return w;
}

function makeBars(parent, origin = [0, 0, 0]) {
  const g = grp(parent);
  g.position.set(origin[0], origin[1], origin[2]);
  for (const s of [-1, 1]) {
    tube(g, blackMat, [0, 0.14, 0], [0.19 * s, 0.18, 0.02], 0.018, 0.016, 6);
    tube(g, blackMat, [0.19 * s, 0.18, 0.02], [0.4 * s, 0.185, 0.045], 0.014, 0.014, 6);
    tube(g, rubberMat, [0.27 * s, 0.182, 0.03], [0.42 * s, 0.185, 0.05], 0.023, 0.023, 6);
    tube(g, goldMat, [0.255 * s, 0.182, 0.028], [0.275 * s, 0.182, 0.03], 0.026, 0.026, 6);
    tube(g, metalMat, [0.245 * s, 0.172, -0.025], [0.355 * s, 0.168, -0.02], 0.009, 0.009, 5);
  }
  box(g, blackMat, [0, 0.135, 0.025], [0.08, 0.045, 0.11]);
  return g;
}

function createBikeModel(jerseyHex, frameHex, numberStr) {
  const root = grp();
  // Chassis tilts/bounces with rear suspension (frontWheel/fork pivots cleanly at headtube).
  const chassis = grp(root);
  const frameMat = stdMat(frameHex, 0.42, 0.3);
  const jerseyMat = stdMat(jerseyHex, 0.05, 0.72);
  const plateMat = makeSignMat(numberStr, '#f4efe2', '#141c24', 220, 256, 256);

  // Rear wheel mounted in rearSwing group so suspension visibly compresses!
  const rearWheel = makeWheel(root, 0.59);

  // Frame triangles (main front triangle + seatpost + rear stays)
  tube(chassis, frameMat, [0, 0.38, 0.1], [0, 0.82, -0.37], 0.044, 0.052, 8); // downtube
  tube(chassis, frameMat, [0, 0.77, 0.22], [0, 0.89, -0.37], 0.034, 0.028, 8); // top tube
  tube(chassis, blackMat, [0, 0.38, 0.1], [0, 0.94, 0.28], 0.028, 0.018, 8); // seat tube
  tube(chassis, goldMat, [0, 0.56, 0.16], [0, 0.74, -0.02], 0.032, 0.028, 8); // rear shock
  tube(chassis, blackMat, [0, 0.78, -0.4], [0, 0.97, -0.33], 0.048, 0.038, 8); // headtube
  ball(chassis, rubberMat, [0, 0.95, 0.27], [0.095, 0.036, 0.155]); // saddle
  tube(chassis, blackMat, [-0.07, 0.38, 0.1], [0.07, 0.38, 0.1], 0.068, 0.068, 8); // bottom bracket

  for (const s of [-1, 1]) {
    tube(chassis, blackMat, [0.075 * s, 0.36, 0.59], [0.042 * s, 0.38, 0.1], 0.02, 0.02, 6);
    tube(chassis, frameMat, [0.075 * s, 0.36, 0.59], [0.03 * s, 0.7, 0.18], 0.017, 0.017, 6);
  }

  // Steerable front fork assembly pivoted at headtube top!
  const forkPivot = grp(chassis);
  forkPivot.position.set(0, 0.89, -0.36);
  makeBars(forkPivot, [0, 0, -0.01]);
  // Upper stanchions (gold Kashima-style)
  for (const s of [-1, 1]) {
    tube(forkPivot, goldMat, [0.085 * s, 0.02, -0.02], [0.085 * s, -0.26, -0.14], 0.022, 0.022, 7);
    tube(forkPivot, blackMat, [0.085 * s, 0.02, -0.02], [0, 0.02, -0.02], 0.026, 0.026, 6);
  }
  // Sliding lower fork legs + front wheel
  const forkLower = grp(forkPivot);
  for (const s of [-1, 1]) {
    tube(forkLower, darkMat, [0.085 * s, -0.19, -0.11], [0.085 * s, -0.54, -0.24], 0.031, 0.028, 7);
    tube(forkLower, frameMat, [0.085 * s, -0.45, -0.21], [0.085 * s, -0.54, -0.24], 0.033, 0.033, 6);
  }
  const frontWheel = makeWheel(forkLower, -0.24);
  frontWheel.position.set(0, -0.54, -0.24);

  // Rider body (leans, crouches with suspension, shifts back on wheelie)
  const riderBody = grp(chassis);
  ball(riderBody, pantsMat, [0, 1.07, 0.2], [0.19, 0.145, 0.165]);
  const chest = grp(riderBody);
  chest.position.set(0, 1.1, 0.18);
  chest.rotation.x = -0.78;
  const torso = tube(chest, jerseyMat, [0, 0, 0], [0, 0.54, 0], 0.185, 0.235, 12);
  torso.scale.z = 0.66;
  ball(chest, jerseyMat, [0, 0.52, 0], [0.24, 0.125, 0.145]);
  addMesh(chest, new T.PlaneGeometry(0.24, 0.22), plateMat, [0, 0.34, 0.155], false, false).rotation.x = 0.08;
  tube(chest, blackMat, [0, 0.56, 0], [0, 0.68, 0], 0.095, 0.095, 8);

  // Arms gripping handlebars (follow chassis tilt smoothly)
  for (const s of [-1, 1]) {
    const sh = [0.22 * s, 1.44, -0.17];
    const el = [0.36 * s, 1.24, 0.0];
    const hd = [0.34 * s, 1.06, -0.34];
    ball(riderBody, jerseyMat, sh, [0.1, 0.1, 0.11]);
    tube(riderBody, jerseyMat, sh, el, 0.095, 0.072, 7);
    ball(riderBody, blackMat, el, [0.072, 0.072, 0.072]);
    tube(riderBody, blackMat, el, hd, 0.068, 0.045, 7);
    ball(riderBody, blackMat, hd, [0.065, 0.052, 0.058]);
  }

  // Full-face downhill helmet + goggles + visor
  const head = grp(riderBody);
  head.position.set(0, 1.66, -0.31);
  head.rotation.x = -0.14;
  ball(head, visorMat, [0, 0, 0], [0.155, 0.175, 0.19]);
  ball(head, jerseyMat, [0, 0.095, -0.165], [0.165, 0.024, 0.15]);
  ball(head, rubberMat, [0, -0.055, -0.08], [0.145, 0.11, 0.15]);
  box(head, whiteMat, [0, -0.015, 0.185], [0.09, 0.024, 0.015], false);

  // Articulated legs + pedals (exact 2-bone IK, turns only when p.pedalPhase moves!)
  const limbs = [];
  for (const s of [-1, 1]) {
    const thigh = tube(chassis, pantsMat, [0, 0, 0], [0, 1, 0], 0.11, 0.082, 7);
    const calf = tube(chassis, blackMat, [0, 0, 0], [0, 1, 0], 0.075, 0.046, 7);
    const knee = ball(chassis, rubberMat, [0, 0, 0], [0.082, 0.082, 0.088]);
    const crank = tube(chassis, metalMat, [0, 0, 0], [0, 1, 0], 0.018, 0.018, 5);
    const foot = grp(chassis);
    ball(foot, shoeMat, [0, 0.03, -0.025], [0.064, 0.052, 0.135]);
    box(foot, frameMat, [0, -0.025, 0], [0.12, 0.014, 0.11]);
    limbs.push({ thigh, calf, knee, foot, crank, s });
  }

  const tmpV = new T.Vector3();
  const tmpUp = new T.Vector3(0, 1, 0);
  function placeLink(o, a, b) {
    tmpV.subVectors(b, a);
    o.position.lerpVectors(a, b, 0.5);
    o.scale.y = Math.max(0.01, tmpV.length());
    o.quaternion.setFromUnitVectors(tmpUp, tmpV.normalize());
  }

  function animate(r, idleWave = 0) {
    // Steer front fork & bars!
    forkPivot.rotation.y = r.steerAngle;
    // Compress front fork suspension and rear chassis height.
    forkLower.position.y = clamp(-r.suspFront * 0.9, -0.09, 0.14);
    forkLower.position.z = clamp(-r.suspFront * 0.35, -0.04, 0.05);
    chassis.position.y = clamp(r.suspRear * 0.85, -0.14, 0.08);
    // Spin wheels.
    frontWheel.rotation.x = -r.wheelAngle;
    rearWheel.rotation.x = -r.wheelAngle;
    // Dynamic rider crouch/lean/wheelie weight shift.
    const crouch = clamp(-r.suspRear * 0.65 - (r.air > 0 ? 0.08 : 0), -0.15, 0.04) + idleWave;
    riderBody.position.y = crouch;
    riderBody.position.z = r.wheelie * 0.25 + (r.braking ? -0.06 : 0);
    riderBody.rotation.x = -crouch * 0.48 - r.wheelie * 0.35;
    riderBody.rotation.z = -r.roll * 0.25;

    for (const { thigh, calf, knee, foot, crank, s } of limbs) {
      const hip = V(s * 0.105, 1.05 + crouch, 0.2 + riderBody.position.z);
      const pedal = V(
        s * 0.145,
        0.4 + s * 0.155 * sin(r.pedalPhase),
        0.1 + s * 0.155 * cos(r.pedalPhase)
      );
      const v = pedal.clone().sub(hip);
      const mid = hip
        .clone()
        .lerp(pedal, 0.5)
        .addScaledVector(V(0.1 * s, -v.z, v.y).normalize(), sqrt(max(0.008, 0.45 * 0.45 - v.lengthSq() / 4)));
      placeLink(thigh, hip, mid);
      placeLink(calf, mid, pedal);
      knee.position.copy(mid);
      foot.position.copy(pedal);
      placeLink(crank, V(s * 0.095, 0.38, 0.1), pedal);
    }
  }

  return { root, animate };
}

const bikes = [
  createBikeModel(0xf04418, 0xee4c20, '07'),
  createBikeModel(0x167cff, 0x2088ff, '12'),
  createBikeModel(0xffb004, 0xffad10, '31'),
  createBikeModel(0x21d4a4, 0x1ecb9b, '45'),
];

// First-person steerable handlebar cockpit
const cockpit = grp();
const cockpitBars = grp(cockpit);
cockpitBars.position.set(0, 0, 0);
makeBars(cockpitBars, [0, -0.14, -0.34]);
for (const s of [-1, 1]) {
  tube(cockpitBars, goldMat, [s * 0.085, -0.02, -0.34], [s * 0.085, -0.52, -0.52], 0.024, 0.022, 7);
  tube(cockpitBars, blackMat, [s * 0.34, 0.04, -0.29], [s * 0.5, 0.12, 0.08], 0.046, 0.068, 7);
  tube(cockpitBars, stdMat(0xf04418, 0.25, 0.35), [s * 0.36, 0.05, -0.24], [s * 0.38, 0.06, -0.2], 0.054, 0.054, 6);
}
const cockpitWheel = makeWheel(cockpitBars, -0.56);
cockpitWheel.position.set(0, -0.68, -0.58);
cockpit.visible = false;

// ---------- Pooled Dust Particles & Tire Skid Marks (Zero Per-Frame Allocation!) ----------
const MAX_DUST = 140;
const dustInst = new T.InstancedMesh(
  new T.IcosahedronGeometry(0.24, 0),
  new T.MeshLambertMaterial({ color: 0xc8ad86, transparent: true, opacity: 0.62 }),
  MAX_DUST
);
dustInst.frustumCulled = false;
scene.add(dustInst);
const dustPool = Array.from({ length: MAX_DUST }, () => ({
  active: false,
  x: 0,
  y: -999,
  z: 0,
  vx: 0,
  vy: 0,
  vz: 0,
  age: 0,
  life: 1,
  size: 1,
}));
let dustCursor = 0;

function spawnDust(x, y, z, vx, vy, vz, size = 1, life = 0.65) {
  const d = dustPool[dustCursor];
  dustCursor = (dustCursor + 1) % MAX_DUST;
  d.active = true;
  d.x = x;
  d.y = y;
  d.z = z;
  d.vx = vx;
  d.vy = vy;
  d.vz = vz;
  d.age = 0;
  d.life = life;
  d.size = size;
}

const MAX_SKIDS = 120;
const skidGeo = new T.PlaneGeometry(0.18, 0.72);
skidGeo.rotateX(-PI / 2);
const skidInst = new T.InstancedMesh(
  skidGeo,
  new T.MeshBasicMaterial({ color: 0x3b2a19, transparent: true, opacity: 0.42, depthWrite: false }),
  MAX_SKIDS
);
skidInst.frustumCulled = false;
scene.add(skidInst);
const dummyObj = new T.Object3D();
let skidCursor = 0;
let skidDistAcc = 0;
for (let i = 0; i < MAX_SKIDS; i++) {
  dummyObj.position.set(0, -999, 0);
  dummyObj.scale.set(0, 0, 0);
  dummyObj.updateMatrix();
  skidInst.setMatrixAt(i, dummyObj.matrix);
}
skidInst.instanceMatrix.needsUpdate = true;

function spawnSkid(x, y, z, yaw, pitch) {
  dummyObj.position.set(x, y + 0.04, z);
  dummyObj.rotation.set(pitch, yaw, 0, 'YXZ');
  dummyObj.scale.set(1, 1, 1);
  dummyObj.updateMatrix();
  skidInst.setMatrixAt(skidCursor, dummyObj.matrix);
  skidCursor = (skidCursor + 1) % MAX_SKIDS;
  skidInst.instanceMatrix.needsUpdate = true;
}

function updateDust(dt) {
  let dirty = false;
  for (let i = 0; i < MAX_DUST; i++) {
    const d = dustPool[i];
    if (!d.active) continue;
    dirty = true;
    d.age += dt;
    if (d.age >= d.life) {
      d.active = false;
      dummyObj.position.set(0, -999, 0);
      dummyObj.scale.set(0, 0, 0);
      dummyObj.updateMatrix();
      dustInst.setMatrixAt(i, dummyObj.matrix);
      continue;
    }
    d.x += d.vx * dt;
    d.y += d.vy * dt;
    d.z += d.vz * dt;
    d.vy -= 1.2 * dt;
    const t = d.age / d.life;
    const sc = d.size * (0.45 + t * 1.45) * (1 - t * t);
    dummyObj.position.set(d.x, d.y, d.z);
    dummyObj.rotation.set(t * 2.1, t * 1.4, 0);
    dummyObj.scale.set(sc, sc, sc);
    dummyObj.updateMatrix();
    dustInst.setMatrixAt(i, dummyObj.matrix);
  }
  if (dirty) dustInst.instanceMatrix.needsUpdate = true;
}

// ---------- Game State, Modes, Controls & Hint Auto-Fade ----------
const sound = new SoundEngine();
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let mode = 'home'; // home | ride | pause | finish | help
let gameKind = 'solo'; // solo | race | duo
let pack = [];
let keys = {};
let jumpQueued = [false, false];
let camMode = 0; // 0: chase, 1: first-person, 2: low action
let elapsed = 0;
let count = 0;
let clock = 0;
let bestTime = 0;
let learnedSet = new Set();
let learnedDone = false;
let ridingTime = 0;
const camPos = [V(-4, 4, 8), V(4, 4, 8)];
const camLook = [V(0, 1, -10), V(0, 1, -10)];

try {
  bestTime = Number(localStorage.skybreakV2Best1600) || 0;
} catch {}

const fmt = t => {
  const cs = Math.round(t * 100);
  const m = floor(cs / 6000);
  const s = ((cs % 6000) / 100).toFixed(2).padStart(5, '0');
  return `${m}:${s}`;
};

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  const split = gameKind === 'duo';
  cam.aspect = w / h / (split ? 2 : 1);
  cam.updateProjectionMatrix();
  renderer.setPixelRatio(min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(w, h);
}
resize();
window.addEventListener('resize', resize);

function updateRecord() {
  $('record').textContent = bestTime ? `BEST  ${fmt(bestTime)}` : '';
}

function showState(m) {
  mode = m;
  keys = {};
  jumpQueued = [false, false];
  const isRide = m === 'ride';
  document.body.classList.toggle('split', gameKind === 'duo' && isRide);
  document.body.classList.toggle('riding', isRide);
  $('cover').hidden = m !== 'home';
  $('hud').hidden = !isRide;
  $('camera').hidden = !isRide;
  $('pause').hidden = !isRide;
  $('panel').hidden = m === 'home' || isRide;
  if (!isRide) sound.silence();
  updateRecord();
}

function openPanel(m, sub, title, bodyHtml, primaryText, onPrimary, secondaryText = 'Main menu', onSecondary = goHome) {
  showState(m);
  $('sub').textContent = sub;
  $('title').textContent = title;
  $('info').innerHTML = bodyHtml;
  $('go').textContent = primaryText;
  $('go').onclick = onPrimary;
  $('back').textContent = secondaryText;
  $('back').onclick = onSecondary;
}

function goHome() {
  gameKind = 'solo';
  pack = [];
  resize();
  showState('home');
}

function controlsHtml() {
  if (gameKind === 'duo') {
    return (
      '<strong>Player 1:</strong> W pedal · S brake/drift · A/D steer · Space jump/flip · Shift manual<br>' +
      '<strong>Player 2:</strong> ↑ pedal · ↓ brake/drift · ←/→ steer · / jump/flip · Right Shift manual<br><br>' +
      'C cycles camera view · R resets to checkpoint · Esc pauses.'
    );
  }
  return (
    'You have full manual control — the bike starts stopped at the summit.<br><br>' +
    '<strong>W / ↑</strong> Pedal &nbsp;·&nbsp; <strong>S / ↓</strong> Brake (steer to drift)<br>' +
    '<strong>A / D</strong> or <strong>← / →</strong> Steer &nbsp;·&nbsp; <strong>Space</strong> Jump (hold mid-air to backflip)<br>' +
    '<strong>Shift</strong> Manual / Wheelie &nbsp;·&nbsp; <strong>C</strong> Camera &nbsp;·&nbsp; <strong>R</strong> Respawn'
  );
}

function startGame(kind = 'solo') {
  gameKind = kind;
  const total = kind === 'solo' ? 1 : kind === 'duo' ? 2 : 4;
  pack = Array.from({ length: total }, (_, i) => createRider(i, total, kind === 'race' && i > 0));
  elapsed = 0;
  count = kind === 'solo' ? 0 : 3;
  ridingTime = 0;
  learnedSet.clear();
  learnedDone = false;
  $('hint').classList.remove('learned');
  $('hint').hidden = kind === 'duo';

  // Reset checkpoint gate glows
  for (const cm of checkpointMeshes) {
    cm.barMat.color.setHex(0xffc038);
    cm.barMat.emissive.setHex(0xff8c00);
  }
  // Reset skid marks
  for (let i = 0; i < MAX_SKIDS; i++) {
    dummyObj.position.set(0, -999, 0);
    dummyObj.scale.set(0, 0, 0);
    dummyObj.updateMatrix();
    skidInst.setMatrixAt(i, dummyObj.matrix);
  }
  skidInst.instanceMatrix.needsUpdate = true;

  // Snap cameras immediately behind spawn so there is no sweep-in jump.
  pack.forEach((p, i) => {
    const fx = -sin(p.yaw);
    const fz = -cos(p.yaw);
    if (i < 2) {
      camPos[i].set(p.wx - fx * 6.4, p.wy + 3.2, p.wz - fz * 6.4);
      camLook[i].set(p.wx + fx * 10, p.wy + 1.0, p.wz + fz * 10);
    }
  });

  resize();
  sound.unlock();
  if (count > 0) sound.countdown(false);
  showState('ride');
}

function togglePause() {
  if (mode === 'ride') {
    openPanel('pause', 'Paused', 'Take a breather', controlsHtml(), 'Resume', () => showState('ride'));
  } else if (mode === 'pause') {
    showState('ride');
  }
}

function handleFinish(winnerIdx) {
  sound.finish();
  const p = pack[0];
  const isNewBest = gameKind === 'solo' && (!bestTime || elapsed < bestTime);
  if (isNewBest) {
    bestTime = elapsed;
    try {
      localStorage.skybreakV2Best1600 = String(elapsed);
    } catch {}
  }
  if (gameKind === 'solo') {
    openPanel(
      'finish',
      isNewBest ? 'New personal best' : 'Run complete',
      fmt(elapsed),
      `Score: <strong>${Math.round(p.score)}</strong> &nbsp;·&nbsp; Top speed: <strong>${Math.round(p.maxSpeed * 3.6)} km/h</strong><br>` +
        `Backflips: <strong>${p.flips}</strong> &nbsp;·&nbsp; Crashes: <strong>${p.crashes}</strong>`,
      'Ride again',
      () => startGame('solo')
    );
  } else if (gameKind === 'race') {
    const rank = 1 + pack.filter(r => r.s > p.s).length;
    const labels = ['', '1st Place', '2nd Place', '3rd Place', '4th Place'];
    openPanel(
      'finish',
      winnerIdx === 0 ? 'Victory' : 'Race complete',
      labels[rank] || `${rank}th`,
      `Time: <strong>${fmt(elapsed)}</strong> &nbsp;·&nbsp; Score: <strong>${Math.round(p.score)}</strong><br>` +
        `Top speed: <strong>${Math.round(p.maxSpeed * 3.6)} km/h</strong> &nbsp;·&nbsp; Backflips: <strong>${p.flips}</strong>`,
      'Race again',
      () => startGame('race')
    );
  } else {
    openPanel(
      'finish',
      'Split-screen finish',
      `Player ${winnerIdx + 1} wins`,
      `Time: <strong>${fmt(elapsed)}</strong><br>P1 flips: ${pack[0].flips} &nbsp;·&nbsp; P2 flips: ${pack[1].flips}`,
      'Rematch',
      () => startGame('duo')
    );
  }
}

function readHumanInput(i) {
  const isP2 = gameKind === 'duo' && i === 1;
  const dualAllow = gameKind !== 'duo';
  const held = (a, b) => !!(isP2 ? keys[b] : keys[a] || (dualAllow && keys[b]));

  const left = held('a', 'arrowleft');
  const right = held('d', 'arrowright');
  const pedal = held('w', 'arrowup');
  const brake = held('s', 'arrowdown');
  const jumpHeld = !!(isP2 ? keys['/'] : keys[' ']);
  const wheelie = isP2 ? !!keys.shiftRight : !!(keys.shift || keys.shiftLeft || (dualAllow && keys.shiftRight));
  const jump = jumpQueued[i];
  jumpQueued[i] = false;

  if (i === 0 && !learnedDone) {
    if (pedal) learnedSet.add('pedal');
    if (left || right) learnedSet.add('steer');
    if (brake || jumpHeld) learnedSet.add('action');
    if (learnedSet.size >= 3 || ridingTime > 12) {
      learnedDone = true;
      $('hint').classList.add('learned');
    }
  }

  return {
    steer: (left ? 1 : 0) - (right ? 1 : 0),
    pedal,
    brake,
    jump,
    jumpHeld,
    wheelie,
  };
}

function processEvents(p, i) {
  const isPrimary = i === 0 || gameKind === 'duo';
  for (const ev of p.events) {
    if (ev.type === 'jump' && isPrimary) sound.jump();
    else if (ev.type === 'land') {
      if (isPrimary && ev.hit > 2.2) sound.land(ev.hit);
      if (ev.hit > 2.5) {
        const count = min(10, floor(ev.hit * 1.1));
        for (let k = 0; k < count; k++) {
          spawnDust(
            p.wx + (rand() - 0.5) * 0.7,
            p.wy + 0.12,
            p.wz + (rand() - 0.5) * 0.7,
            (rand() - 0.5) * 2.8,
            0.8 + rand() * 1.9,
            (rand() - 0.5) * 2.8,
            0.9 + rand() * 0.6,
            0.55 + rand() * 0.3
          );
        }
      }
    } else if (ev.type === 'bump' && isPrimary) sound.bump();
    else if (ev.type === 'crash') {
      if (isPrimary) sound.crash();
      for (let k = 0; k < 18; k++) {
        spawnDust(
          p.wx + (rand() - 0.5) * 1.1,
          p.wy + 0.35,
          p.wz + (rand() - 0.5) * 1.1,
          (rand() - 0.5) * 5.2,
          1.4 + rand() * 3.2,
          (rand() - 0.5) * 5.2,
          1.2 + rand() * 0.9,
          0.85 + rand() * 0.45
        );
      }
    } else if (ev.type === 'trick' && isPrimary) sound.trick();
    else if (ev.type === 'checkpoint') {
      if (isPrimary) sound.checkpoint();
      const gate = checkpointMeshes.find(cm => cm.index === ev.index - 1);
      if (gate) {
        gate.barMat.color.setHex(0xd2ff37);
        gate.barMat.emissive.setHex(0x88cc00);
      }
    }
  }
}

function tickSim(dt) {
  if (count > 0) {
    const prevCeil = Math.ceil(count);
    count = max(0, count - dt);
    const curCeil = Math.ceil(count);
    if (curCeil !== prevCeil) sound.countdown(curCeil === 0);
    return;
  }

  elapsed += dt;
  if (pack[0] && pack[0].v > 1) ridingTime += dt;

  let winner = -1;
  for (let i = 0; i < pack.length; i++) {
    const p = pack[i];
    const input = p.isAI ? aiControl(p, dt) : readHumanInput(i);
    stepRider(p, input, dt);
    processEvents(p, i);

    // Spawn dust & skid marks on drifts, hard braking, and off-trail grass carving.
    if (p.air <= 0 && !p.crashed && p.v > 2.5) {
      const rx = -sin(p.yaw);
      const rz = -cos(p.yaw);
      const backX = p.wx - rx * 0.6;
      const backZ = p.wz - rz * 0.6;
      if (p.drifting || (p.braking && p.v > 7.5)) {
        skidDistAcc += p.v * dt;
        if (skidDistAcc > 0.42) {
          skidDistAcc = 0;
          spawnSkid(backX, p.wy, backZ, p.yaw, p.pitch);
        }
        if (rand() < 0.72) {
          spawnDust(
            backX + (rand() - 0.5) * 0.3,
            p.wy + 0.1,
            backZ + (rand() - 0.5) * 0.3,
            -p.vx * 0.18 + (rand() - 0.5) * 1.4,
            0.5 + rand() * 1.2,
            -p.vz * 0.18 + (rand() - 0.5) * 1.4,
            0.75 + rand() * 0.55,
            0.55 + rand() * 0.3
          );
        }
      } else if (p.surface === 'grass' && p.v > 6 && rand() < 0.25) {
        spawnDust(backX, p.wy + 0.1, backZ, (rand() - 0.5) * 1.1, 0.4 + rand() * 0.7, (rand() - 0.5) * 1.1, 0.6, 0.45);
      }
    }

    if (p.finished && winner < 0) winner = i;
  }

  // Rider-to-rider gentle lateral separation in multi-rider modes.
  for (let i = 0; i < pack.length; i++) {
    for (let j = i + 1; j < pack.length; j++) {
      const a = pack[i];
      const b = pack[j];
      if (abs(a.air - b.air) > 0.9 || a.crashed || b.crashed) continue;
      const dx = a.wx - b.wx;
      const dz = a.wz - b.wz;
      const d = Math.hypot(dx, dz);
      if (d > 0.01 && d < 0.92) {
        const push = (0.92 - d) * 0.5;
        a.wx += (dx / d) * push;
        a.wz += (dz / d) * push;
        b.wx -= (dx / d) * push;
        b.wz -= (dz / d) * push;
      }
    }
  }

  if (winner >= 0) handleFinish(winner);
}

// ---------- Rendering & Dynamic Cameras ----------
function renderView(viewIdx, dt) {
  const isMenu = mode === 'home' || mode === 'help';
  const r = pack[viewIdx] || createRider(0, 1, false);
  const split = gameKind === 'duo' && mode === 'ride';
  const usePOV = !isMenu && !split && camMode === 1 && !r.flipping && !r.crashed;

  // Position all visible bikes
  bikes.forEach((b, i) => {
    const p = isMenu ? (i === 0 ? r : null) : pack[i];
    const vis = !!p && !(usePOV && i === viewIdx) && abs(p.s - r.s) < 220;
    b.root.visible = vis;
    if (!vis) return;
    b.root.position.set(p.wx, p.wy + 0.02, p.wz);
    b.root.rotation.order = 'YXZ';
    const flipPitch = p.flipping ? p.flipAngle : 0;
    b.root.rotation.set(
      p.pitch + p.wheelie * 0.85 + flipPitch,
      p.yaw + p.driftSlip * 0.25 + p.whip,
      p.roll,
      'YXZ'
    );
    b.animate(p, isMenu ? 0.008 * sin(clock * 2) : 0);
  });

  // Update camera
  cockpit.visible = usePOV;
  if (isMenu) {
    const drift = reducedMotion.matches ? 0 : sin(clock * 0.26);
    cam.fov = cam.aspect < 0.85 ? 64 : 54;
    cam.position.set(-2.9 + drift * 0.35, 2.55, 3.85);
    cam.lookAt(0.4, 1.05, -2.5);
  } else if (usePOV) {
    cam.fov = 70 + clamp(r.v * 0.32, 0, 12);
    const fx = -sin(r.yaw);
    const fz = -cos(r.yaw);
    const rx = cos(r.yaw);
    const rz = -sin(r.yaw);
    const eyeY = r.wy + 1.56 + r.suspRear * 0.65 + (r.crashed ? -0.6 : 0);
    cam.position.set(r.wx - fx * 0.06, eyeY, r.wz - fz * 0.06);
    const targetLook = V(
      r.wx + fx * 12 + rx * r.steerAngle * 2.2,
      eyeY + Math.tan(r.pitch) * 12 - 0.9,
      r.wz + fz * 12 + rz * r.steerAngle * 2.2
    );
    cam.lookAt(targetLook);
    if (!reducedMotion.matches) cam.rotation.z += r.roll * 0.32;
    cockpit.position.copy(cam.position);
    cockpit.quaternion.copy(cam.quaternion);
    cockpitBars.rotation.y = r.steerAngle * 0.85;
    cockpitBars.position.y = r.suspFront * 0.45;
    cockpitWheel.rotation.x = -r.wheelAngle;
  } else {
    const low = camMode === 2 && !split;
    const fx = -sin(r.yaw);
    const fz = -cos(r.yaw);
    const backDist = (low ? 4.4 : 6.1) + sm((r.v - 10) / 22) * 1.4 + sm(r.air * 0.3) * 0.85;
    const height = (low ? 2.15 : 3.25) + sm(r.air * 0.25) * 0.5;
    const desiredPos = V(
      r.wx - fx * backDist,
      max(r.wy + height, terrainYFromTrail(r.s - backDist * 0.8, r.lat) + 1.45),
      r.wz - fz * backDist
    );
    const lookAhead = low ? 10 : 12.5 + r.v * 0.32;
    const desiredLook = V(
      r.wx + fx * lookAhead,
      r.wy + 1.15 + Math.tan(r.pitch) * (lookAhead * 0.35),
      r.wz + fz * lookAhead
    );
    if (r.crashed) {
      desiredPos.set(r.wx - fx * 6.8 + cos(clock) * 1.2, r.wy + 3.6, r.wz - fz * 6.8 + sin(clock) * 1.2);
      desiredLook.set(r.wx, r.wy + 0.6, r.wz);
    }
    const follow = 1 - exp(-dt * 9.5);
    const lookFollow = 1 - exp(-dt * 12);
    camPos[viewIdx].lerp(desiredPos, follow);
    camLook[viewIdx].lerp(desiredLook, lookFollow);
    cam.fov = (split ? 64 : low ? 66 : 60) + clamp(r.v * 0.42, 0, 18);
    cam.position.copy(camPos[viewIdx]);
    cam.lookAt(camLook[viewIdx]);
    if (!reducedMotion.matches && !r.crashed) {
      cam.rotation.z += r.roll * 0.14;
    }
  }
  cam.updateProjectionMatrix();

  sky.position.copy(cam.position);
  sky.rotation.y = -0.08 + r.s * 0.00014;
  sun.target.position.set(r.wx, r.wy, r.wz);
  sun.position.copy(sun.target.position).add(V(-28, 30, -14));

  for (const ch of terrainChunks) {
    ch.mesh.visible = ch.midS > r.s - 110 && ch.midS < r.s + 360;
  }

  const w = window.innerWidth;
  const h = window.innerHeight;
  if (split) {
    renderer.setViewport(viewIdx * (w / 2), 0, w / 2, h);
    renderer.setScissor(viewIdx * (w / 2), 0, w / 2, h);
    renderer.setScissorTest(true);
  } else {
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, h);
  }
  renderer.render(scene, cam);
}

function updateHud() {
  const p = pack[0];
  if (!p) return;
  $('timer').textContent = fmt(elapsed);
  $('speed').textContent = String(Math.round(p.v * 3.6));
  const pct = clamp((p.s / COURSE_LEN) * 100, 0, 100);
  $('distFill').style.width = `${pct}%`;
  $('meters').textContent = `${max(0, Math.ceil(COURSE_LEN - p.s))} M`;
  $('score').textContent = String(Math.round(p.score));
  $('rankBox').hidden = gameKind === 'solo';
  if (gameKind !== 'solo') {
    const rank = 1 + pack.filter(r => r.s > p.s).length;
    $('rank').textContent = `${rank} / ${pack.length}`;
  }
  $('notice').textContent =
    count > 0 ? String(Math.ceil(count)) : gameKind !== 'solo' && elapsed < 0.7 ? 'GO!' : p.flash > 0 ? p.msg : '';
  $('notice').classList.toggle('danger', p.crashed);

  if (gameKind === 'duo' && pack[1]) {
    for (let i = 0; i < 2; i++) {
      const a = pack[i];
      const gap = a.s - pack[1 - i].s;
      const gTxt = abs(gap) < 0.6 ? 'EVEN' : `${Math.round(abs(gap))}M ${gap > 0 ? 'AHEAD' : 'BACK'}`;
      $('duo' + i).textContent = `P${i + 1} · ${Math.round(a.v * 3.6)} KM/H · ${gTxt}`;
      $('duoTip' + i).textContent = a.flash > 0 ? a.msg : `${max(0, Math.ceil(COURSE_LEN - a.s))}M LEFT`;
    }
  }
}

// ---------- Input Wiring ----------
$('startSolo').onclick = () => startGame('solo');
$('startRace').onclick = () => startGame('race');
$('startDuo').onclick = () => startGame('duo');
$('pause').onclick = togglePause;
$('camera').onclick = () => {
  camMode = (camMode + 1) % 3;
};
$('audio').onclick = () => {
  const on = sound.toggle();
  $('audio').querySelector('use').setAttribute('href', on ? '#ico-sound' : '#ico-mute');
  $('audio').setAttribute('aria-label', on ? 'Mute sound' : 'Unmute sound');
};
$('fullscreen').hidden = !document.fullscreenEnabled;
$('fullscreen').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen();
};

window.addEventListener('keydown', e => {
  const k = e.code === 'ShiftRight' ? 'shiftRight' : e.code === 'ShiftLeft' ? 'shiftLeft' : e.key.toLowerCase();
  if (k === ' ' || k.startsWith('arrow') || (k === '/' && gameKind === 'duo')) e.preventDefault();
  if (e.repeat) return;

  if (k === 'enter') {
    if (mode === 'home') startGame('solo');
    else if (mode !== 'ride') $('go').click();
    return;
  }
  if (k === 'escape' || k === 'p') {
    togglePause();
    return;
  }
  if (k === 'm') {
    $('audio').click();
    return;
  }
  if (k === 'f' && !($('fullscreen').hidden)) {
    $('fullscreen').click();
    return;
  }
  if (mode === 'ride') {
    keys[k] = true;
    if (k === ' ') jumpQueued[0] = true;
    if (k === '/' && gameKind === 'duo') jumpQueued[1] = true;
    if (k === 'c') camMode = (camMode + 1) % 3;
    if (k === 'r' && pack[0]) {
      sound.unlock();
      stepRider(pack[0], { respawn: true }, 0.016);
    }
  } else if (k === 'r' && (mode === 'pause' || mode === 'finish')) {
    startGame(gameKind);
  }
});

window.addEventListener('keyup', e => {
  const k = e.code === 'ShiftRight' ? 'shiftRight' : e.code === 'ShiftLeft' ? 'shiftLeft' : e.key.toLowerCase();
  keys[k] = false;
});

window.addEventListener('blur', () => {
  if (mode === 'ride') togglePause();
});

for (const btn of document.querySelectorAll('[data-key]')) {
  const k = btn.dataset.key;
  btn.addEventListener('pointerdown', e => {
    btn.setPointerCapture(e.pointerId);
    keys[k] = true;
    if (k === ' ') jumpQueued[0] = true;
    sound.unlock();
  });
  const release = () => {
    keys[k] = false;
  };
  btn.addEventListener('pointerup', release);
  btn.addEventListener('pointercancel', release);
  btn.addEventListener('lostpointercapture', release);
}

// ---------- Main Loop ----------
showState('home');
let lastTime = performance.now();
function loop(now) {
  let dt = min(0.05, max(0.001, (now - lastTime) * 0.001));
  lastTime = now;
  clock += dt;

  if (mode === 'ride') {
    let rem = dt;
    while (rem > 0 && mode === 'ride') {
      const step = min(rem, 1 / 120);
      tickSim(step);
      rem -= step;
    }
    updateDust(dt);
    sound.update(pack[0], count <= 0, dt);
    updateHud();
  }

  renderView(0, dt);
  if (gameKind === 'duo' && mode === 'ride') renderView(1, dt);
  requestAnimationFrame(loop);
}
requestAnimationFrame(loop);
