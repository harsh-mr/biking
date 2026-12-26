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
  TREES,
  baseY,
  bridgeDeckY,
  clamp,
  mix,
  rampHeightAt,
  ridgeHalfWidth,
  sampleSurface,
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
const { sin, cos, abs, min, max, PI, exp, sqrt, floor, atan2 } = Math;
const TAU = PI * 2;
const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const C = hex => new T.Color(hex);

// Optional capture-mode flags (inactive for all regular players).
const urlParams = new URLSearchParams(location.search);
const CAP_MODE = urlParams.has('cap');
const CAP_S = CAP_MODE ? clamp(Number(urlParams.get('s')) || 0, 0, COURSE_LEN - 20) : 0;
const CAP_CAM = CAP_MODE && urlParams.has('cam') ? clamp(Number(urlParams.get('cam')) || 0, 0, 2) : 0;

// Deterministic PRNG for visual placement & procedural textures.
let seed = 710;
function rand() {
  seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
  return (seed >>> 0) / 4294967296;
}

// ---------- Renderer, Scene, Golden-Hour Lighting & Atmospheric Sky ----------
const canvas = $('world');
const renderer = new T.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  powerPreference: 'high-performance',
});
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.04;
renderer.outputColorSpace = T.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFSoftShadowMap;

const scene = new T.Scene();
scene.background = C(0x88b9dc);
scene.fog = new T.FogExp2(0xa5c5da, 0.00125);

const cam = new T.PerspectiveCamera(62, 1, 0.036, 2600);

// Warm late-afternoon sun aligned to the upper-left flare in city.png.
const sun = new T.DirectionalLight(0xffe8c2, 2.45);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, {
  left: -18,
  right: 18,
  top: 18,
  bottom: -18,
  near: 1,
  far: 95,
});
sun.shadow.normalBias = 0.02;
sun.shadow.bias = -0.0002;

const hemi = new T.HemisphereLight(0xcbe6ff, 0x7e6d52, 1.55);
scene.add(hemi, sun, sun.target);

// Panoramic city + alpine peaks sky dome.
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
setTimeout(() => {
  const ld = $('loader');
  if (ld) ld.hidden = true;
}, 1800);

const sky = new T.Mesh(
  new T.SphereGeometry(2100, 48, 32),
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
        vec3 a = normalize(vDir);
        float angle = atan(a.x, -a.z);
        float u = 0.5 + 0.495 * tanh(angle * 0.88);
        float v = 0.785 + asin(clamp(a.y, -1.0, 1.0)) / 1.27;
        vec3 c = texture2D(map, vec2(u, clamp(v, 0.001, 0.999))).rgb;
        c = mix(c, vec3(0.085, 0.34, 0.73), smoothstep(0.90, 1.01, v));
        c = mix(c, vec3(0.16, 0.28, 0.36), 1.0 - smoothstep(-0.12, 0.07, v));
        gl_FragColor = vec4(c * 0.91 + vec3(0.04, 0.055, 0.07), 1.0);
        #include <colorspace_fragment>
      }
    `,
  })
);
sky.renderOrder = -10;
scene.add(sky);

// Fast optional 6-tap radial speed-rush & subtle vignette post-FX.
const postTarget = new T.WebGLRenderTarget(1, 1, { samples: CAP_MODE ? 0 : 2 });
const fxUniforms = {
  frame: { value: postTarget.texture },
  rush: { value: 0 },
  slide: { value: 0 },
  bars: { value: 0 },
};
const postScene = new T.Scene();
const orthoCam = new T.OrthographicCamera(-1, 1, 1, -1, 0, 2);
postScene.add(
  new T.Mesh(
    new T.PlaneGeometry(2, 2),
    new T.ShaderMaterial({
      uniforms: fxUniforms,
      depthWrite: false,
      depthTest: false,
      vertexShader: 'varying vec2 uv0; void main(){ uv0 = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: `
        varying vec2 uv0;
        uniform sampler2D frame;
        uniform float rush, slide, bars;
        void main() {
          vec2 p = uv0 - vec2(0.5, 0.51);
          float dist = length(p);
          float edge = smoothstep(0.18, 0.65, dist);
          float strength = rush * edge * (1.0 - 0.9 * bars * (1.0 - smoothstep(0.08, 0.26, uv0.y)));
          vec2 flow = (p * vec2(0.075, 0.065) + vec2(0.042 * slide, 0.0)) * strength;
          vec3 col = texture2D(frame, uv0).rgb;
          if (strength > 0.008) {
            float offset = fract(dot(gl_FragCoord.xy, vec2(0.754877, 0.56984)));
            for (int i = 0; i < 6; i++) {
              col += texture2D(frame, uv0 + flow * ((float(i) + offset) * 0.16667 - 0.5)).rgb;
            }
            col /= 7.0;
          }
          // Subtle cinematic vignette.
          col *= mix(1.0, 0.88, smoothstep(0.45, 0.85, dist));
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }
      `,
    })
  )
);

// ---------- Shared Helpers & Procedural PBR Textures ----------
const basicMat = color => new T.MeshBasicMaterial({ color });
const stdMat = (color, metalness = 0, roughness = 0.77) =>
  new T.MeshStandardMaterial({ color, metalness, roughness });

const grp = (parent = scene) => {
  const g = new T.Group();
  parent.add(g);
  return g;
};

function addMesh(parent, geo, mat, pos = [0, 0, 0], cast = true, receive = true) {
  const o = new T.Mesh(geo, mat);
  o.position.set(pos[0], pos[1], pos[2]);
  o.castShadow = cast;
  o.receiveShadow = receive;
  parent.add(o);
  return o;
}

const unitBox = new T.BoxGeometry(1, 1, 1);
const unitOrb = new T.SphereGeometry(1, 16, 12);
const cylCache = new Map();

function box(g, m, p, sz, cast = true) {
  const o = addMesh(g, unitBox, m, p, cast, true);
  o.scale.set(sz[0], sz[1], sz[2]);
  return o;
}

function ball(g, m, p, sz, cast = true) {
  const o = addMesh(g, unitOrb, m, p, cast, true);
  o.scale.set(sz[0], sz[1], sz[2]);
  return o;
}

function tube(g, m, a, b, r, r2 = r, seg = 10, cast = true) {
  const va = V(a[0], a[1], a[2]);
  const vb = V(b[0], b[1], b[2]);
  const dir = vb.sub(va);
  const len = dir.length();
  const key = `${r.toFixed(4)}_${r2.toFixed(4)}_${seg}`;
  let geo = cylCache.get(key);
  if (!geo) {
    geo = new T.CylinderGeometry(r2, r, 1, seg);
    cylCache.set(key, geo);
  }
  const o = addMesh(g, geo, m, va.addScaledVector(dir, 0.5).toArray(), cast, true);
  o.scale.y = Math.max(0.001, len);
  o.quaternion.setFromUnitVectors(V(0, 1, 0), dir.normalize());
  return o;
}

function wire(g, m, pts, r, cast = false) {
  return addMesh(
    g,
    new T.TubeGeometry(new T.CatmullRomCurve3(pts.map(p => V(p[0], p[1], p[2]))), 18, r, 6, false),
    m,
    [0, 0, 0],
    cast,
    true
  );
}

// Safe geometry merger: converts indexed buffers to non-indexed and keeps only common attributes.
function safeMerge(geos) {
  if (!geos.length) return null;
  const list = geos.map(raw => {
    const g = raw.index ? raw.toNonIndexed() : raw.clone();
    if (!g.attributes.normal) g.computeVertexNormals();
    return g;
  });
  const common = Object.keys(list[0].attributes).filter(k =>
    list.every(g => Boolean(g.attributes[k]))
  );
  for (const g of list) {
    for (const k of Object.keys(g.attributes)) {
      if (!common.includes(k)) g.deleteAttribute(k);
    }
  }
  return mergeGeometries(list, false);
}

function batchGroup(g) {
  const buckets = new Map();
  for (const child of [...g.children]) {
    if (!child.isMesh) continue;
    child.updateMatrix();
    const geom = child.geometry.clone().applyMatrix4(child.matrix);
    if (!buckets.has(child.material)) buckets.set(child.material, []);
    buckets.get(child.material).push(geom);
    g.remove(child);
  }
  for (const [m, geos] of buckets) {
    const merged = safeMerge(geos);
    if (merged) addMesh(g, merged, m, [0, 0, 0], true, true);
  }
}

function makeTexture(size, draw, srgb = false) {
  const cv = document.createElement('canvas');
  cv.width = cv.height = size;
  draw(cv.getContext('2d'), size);
  const t = new T.CanvasTexture(cv);
  t.wrapS = t.wrapT = T.RepeatWrapping;
  t.anisotropy = min(8, renderer.capabilities.getMaxAnisotropy());
  if (srgb) t.colorSpace = T.SRGBColorSpace;
  return t;
}

// 7-octave bilinear smoothstep organic soil/gravel/turf micro-detail texture.
const gritTex = makeTexture(512, (ctx, n) => {
  const pix = ctx.createImageData(n, n);
  const fields = [4, 8, 16, 32, 64, 128, 256].map(k => [
    k,
    Float32Array.from({ length: k * k }, () => rand() - 0.5),
  ]);
  for (let i = 0; i < n * n; i++) {
    const x = i % n;
    const y = (i / n) | 0;
    let c = 204 + 86 * (rand() - 0.5);
    for (const [k, data] of fields) {
      const a = (x * k) / n;
      const b = (y * k) / n;
      const u = a | 0;
      const v = b | 0;
      const f = sm(a - u);
      const l = sm(b - v);
      const s0 = v * k;
      const s1 = ((v + 1) % k) * k;
      const j = (u + 1) % k;
      c += mix(mix(data[s0 + u], data[s0 + j], f), mix(data[s1 + u], data[s1 + j], f), l) * 38;
    }
    const v8 = clamp(Math.round(c), 0, 255);
    const idx = i * 4;
    pix.data[idx] = v8;
    pix.data[idx + 1] = v8;
    pix.data[idx + 2] = v8;
    pix.data[idx + 3] = 255;
  }
  ctx.putImageData(pix, 0, 0);
  for (let i = 0; i < 4200; i++) {
    ctx.fillStyle = rand() < 0.48 ? '#332d2655' : '#fff8e878';
    ctx.fillRect(rand() * n, rand() * n, 1 + rand() * 3, 1 + rand() * 2);
  }
});

// Weathered North-Shore cedar plank texture (realistic wood grain, subtle gaps, sunlit bevels, bolt heads).
const woodTex = makeTexture(
  512,
  (ctx, n) => {
    ctx.fillStyle = '#5a4635';
    ctx.fillRect(0, 0, n, n);
    const boards = 12;
    const bh = n / boards;
    for (let i = 0; i < boards; i++) {
      const y0 = i * bh;
      const shade = 0.78 + rand() * 0.3;
      const r = Math.round(146 * shade);
      const g = Math.round(118 * shade);
      const b = Math.round(88 * shade);
      ctx.fillStyle = `rgb(${r},${g},${b})`;
      ctx.fillRect(0, y0 + 1.5, n, bh - 2.5);
      // Soft top-edge highlight so sun catches individual planks.
      ctx.fillStyle = 'rgba(232,208,176,0.22)';
      ctx.fillRect(0, y0 + 1.5, n, 2);
      // Organic wood grain fibers
      for (let f = 0; f < 22; f++) {
        ctx.fillStyle = rand() < 0.5 ? 'rgba(66,48,32,0.16)' : 'rgba(210,185,152,0.11)';
        ctx.fillRect(0, y0 + 3 + rand() * (bh - 6), n, 1 + rand() * 1.8);
      }
      // Subtle board joint seam
      ctx.fillStyle = 'rgba(32,22,14,0.44)';
      ctx.fillRect(0, y0, n, 2);
      // Small weathered carriage bolts near ends
      ctx.fillStyle = 'rgba(54,48,42,0.58)';
      for (const bx of [22, n - 22]) {
        ctx.beginPath();
        ctx.arc(bx, y0 + bh * 0.35, 2.5, 0, TAU);
        ctx.arc(bx, y0 + bh * 0.68, 2.5, 0, TAU);
        ctx.fill();
      }
    }
  },
  true
);

// Subtle weathered cedar lip strip with matte crimson & cream chevrons (NO neon glow!).
const rampLipTex = makeTexture(
  512,
  (ctx, n) => {
    ctx.fillStyle = '#8b2f24';
    ctx.fillRect(0, 0, n, n);
    ctx.fillStyle = '#e6dfd0';
    for (let x = -n; x < n * 2; x += 96) {
      ctx.beginPath();
      ctx.moveTo(x, n);
      ctx.lineTo(x + 48, n);
      ctx.lineTo(x + 128, 0);
      ctx.lineTo(x + 80, 0);
      ctx.closePath();
      ctx.fill();
    }
    ctx.fillStyle = 'rgba(42,30,22,0.22)';
    for (let i = 0; i < 80; i++) ctx.fillRect(rand() * n, rand() * n, rand() * 24, 2);
  },
  true
);

// Matte dark slate chevron sign texture (warm ochre chevron).
const chevronTex = makeTexture(
  192,
  (ctx, n) => {
    ctx.fillStyle = '#1f262b';
    ctx.fillRect(0, 0, n, n);
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 8;
    ctx.strokeRect(8, 8, n - 16, n - 16);
    ctx.strokeStyle = '#e9b84a';
    ctx.lineWidth = 28;
    ctx.lineCap = 'square';
    ctx.lineJoin = 'miter';
    ctx.beginPath();
    ctx.moveTo(52, 34);
    ctx.lineTo(132, n / 2);
    ctx.lineTo(52, n - 34);
    ctx.stroke();
  },
  true
);

const finishTex = makeTexture(
  256,
  (ctx, n) => {
    const cells = 8;
    const sz = n / cells;
    for (let r = 0; r < cells; r++) {
      for (let c = 0; c < cells; c++) {
        ctx.fillStyle = (r + c) % 2 === 0 ? '#eeeae0' : '#181e24';
        ctx.fillRect(c * sz, r * sz, sz, sz);
      }
    }
  },
  true
);
finishTex.repeat.set(3, 0.5);

// Soft radial billowing dust puff alpha sprite.
const dustTex = makeTexture(
  64,
  (ctx, n) => {
    const grad = ctx.createRadialGradient(n / 2, n / 2, 2, n / 2, n / 2, n / 2);
    grad.addColorStop(0, 'rgba(218, 198, 168, 0.92)');
    grad.addColorStop(0.45, 'rgba(196, 173, 140, 0.45)');
    grad.addColorStop(1, 'rgba(182, 158, 126, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, n, n);
  },
  true
);
dustTex.wrapS = dustTex.wrapT = T.ClampToEdgeWrapping;

// Feathered tire tread skid decal texture.
const skidTex = makeTexture(
  64,
  (ctx, n) => {
    ctx.clearRect(0, 0, n, n);
    const g = ctx.createLinearGradient(0, 0, 0, n);
    g.addColorStop(0, 'rgba(58,40,24,0)');
    g.addColorStop(0.2, 'rgba(58,40,24,0.68)');
    g.addColorStop(0.8, 'rgba(58,40,24,0.68)');
    g.addColorStop(1, 'rgba(58,40,24,0)');
    ctx.fillStyle = g;
    ctx.fillRect(14, 0, 36, n);
    ctx.fillStyle = 'rgba(34,22,12,0.45)';
    for (let y = 4; y < n; y += 10) {
      ctx.fillRect(16, y, 12, 4);
      ctx.fillRect(36, y + 4, 12, 4);
    }
  },
  true
);
skidTex.wrapS = skidTex.wrapT = T.ClampToEdgeWrapping;

function makeSignMat(text, bg, fg, sz = 160, w = 512, h = 512) {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const ctx = cv.getContext('2d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);
  ctx.font = `italic 900 ${sz}px Arial, sans-serif`;
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, w / 2, h / 2 + 6, w - 32);
  const t = new T.CanvasTexture(cv);
  t.colorSpace = T.SRGBColorSpace;
  return new T.MeshBasicMaterial({ map: t, side: T.DoubleSide });
}

// ---------- High-Resolution Sculpted Ridge Terrain + Cliff-Fade Shader ----------
const terrainMat = new T.MeshStandardMaterial({
  map: gritTex,
  vertexColors: true,
  roughness: 0.96,
  metalness: 0.0,
  bumpMap: gritTex,
  bumpScale: 0.075,
  side: T.DoubleSide,
});
terrainMat.transparent = true;
terrainMat.forceSinglePass = true;
terrainMat.depthWrite = true;
terrainMat.onBeforeCompile = shader => {
  shader.vertexShader =
    'attribute float fade; varying float cliffFade;\n' +
    shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\ncliffFade = fade;'
    );
  shader.fragmentShader =
    'varying float cliffFade;\n' +
    shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      'diffuseColor.a *= cliffFade * (1.0 - smoothstep(185.0, 355.0, length(vViewPosition)));\n#include <opaque_fragment>'
    );
};

const LAT_HALF = [
  0.5, 1.0, 1.5, 2.0, 2.55, 3.15, 3.8, 4.5, 5.3, 6.2, 7.2, 8.3, 9.5, 10.8, 12.2, 13.8, 15.5,
  17.5, 20, 23, 27, 31, 36, 42, 48,
];
const LAT_SAMPLES = [...LAT_HALF.slice().reverse().map(v => -v), 0, ...LAT_HALF];

const cDirt = C(0x8e6f4c);
const cRut = C(0x5f462b);
const cDust = C(0xb2956d);
const cGrassDark = C(0x32581a);
const cGrassWarm = C(0x9eb83e);
const cVerge = C(0x697635);
const cCliffDark = C(0x4b514a);
const cCliffLight = C(0xa69d8c);
const tmpCol = new T.Color();
const tmpCol2 = new T.Color();

const terrainChunks = [];
const CHUNK_LEN = 64;
const STEP_S = 0.65;

function buildTerrainChunk(sStart, len) {
  const rows = Math.round(len / STEP_S);
  const cols = LAT_SAMPLES.length;
  const pos = [];
  const col = [];
  const uvs = [];
  const fade = [];
  const idx = [];

  for (let i = 0; i <= rows; i++) {
    const s = sStart + (i / rows) * len;
    const thw = trailHalfWidth(s);
    const rhw = ridgeHalfWidth(s);
    const curv = abs(trailD2xDs2(s));
    const bY = baseY(s);

    for (let j = 0; j < cols; j++) {
      const lat = LAT_SAMPLES[j];
      const a = abs(lat);
      const w = trailToWorld(s, lat);
      let wx = w.wx;
      const wz = w.wz;
      const y = terrainYFromTrail(s, lat);
      const dropY = max(0, bY - y);

      // Jagged craggy cliff wall displacement past ridge edge.
      if (a > rhw + 0.8 && dropY > 4) {
        wx +=
          Math.sign(lat) *
          min(3.5, dropY * 0.09) *
          (0.45 * sin(s * 0.45 + y * 0.06) + 0.35 * sin(s * 1.35) + 0.2 * cos(s * 0.21 + y * 0.28));
      }

      pos.push(wx, y, wz);
      uvs.push((lat + Math.sign(lat) * 0.68 * max(0, dropY - 3)) * 0.23, s * 0.23);
      fade.push(1 - sm((dropY - 22) / 110));

      // Organic noise-modulated trail edge so dirt blends naturally into meadow grass.
      const edgeNoise = 0.48 * sin(s * 0.34 + lat * 1.3) + 0.24 * cos(s * 0.78 - lat * 0.85);
      const dirtFactor = 1 - sm((a - (thw - 0.55 + edgeNoise * 0.45)) / 1.55);
      const cliffFactor = sm((a - (rhw + 0.1 + edgeNoise * 0.9)) / 2.6);

      // Lush sunlit alpine meadow base.
      const meadowT = clamp(
        0.46 + 0.22 * sin(s * 0.26 + lat) + 0.18 * cos(0.85 * lat - s * 0.21) + 0.16 * rand(),
        0,
        1
      );
      tmpCol.copy(cGrassDark).lerp(cGrassWarm, meadowT);
      tmpCol.multiplyScalar(0.88 + 0.14 * sin(s * 0.14 + lat * 0.18));

      // Worn olive verge hugging trail shoulder.
      const verge = sm(1 - abs(a - (thw + 0.15)) / 1.4);
      tmpCol.lerp(cVerge, verge * 0.48);

      // Warm earthen dirt trail with meandering twin tire ruts & sunlit berm crown.
      if (dirtFactor > 0.001) {
        const rutCenter = 0.68 + 0.18 * sin(s * 0.07);
        const rut =
          Math.exp(-Math.pow((a - rutCenter) / 0.46, 2)) +
          0.55 * Math.exp(-Math.pow((a - 2.0) / 0.58, 2)) * (curv > 0.008 ? 1 : 0.25);
        const centerDust = Math.exp(-Math.pow(lat / 0.42, 2));
        tmpCol2
          .copy(cDirt)
          .lerp(cDust, centerDust * 0.38 + (curv > 0.01 ? sm((a - 1.5) / 2.0) * 0.28 : 0))
          .lerp(cRut, clamp(rut * 0.58, 0, 0.72));
        tmpCol.lerp(tmpCol2, dirtFactor);
      }

      // Cool slate-granite cliff strata past the ridge lip.
      if (cliffFactor > 0.001) {
        const strata = clamp(0.32 + 0.26 * sin(y * 0.75 + s * 0.09) + 0.34 * rand(), 0, 1);
        tmpCol2.copy(cCliffDark).lerp(cCliffLight, strata);
        tmpCol2.multiplyScalar(0.78 + 0.18 * sin(y * 0.48) + 0.1 * cos(y * 1.65));
        tmpCol.lerp(tmpCol2, cliffFactor);
      }

      // Deep shaded gully beneath the canyon timber bridge.
      if (s > 1012 && s < 1068) {
        const gt = Math.sin((PI * (s - 1012)) / 56);
        tmpCol.multiplyScalar(1 - 0.28 * gt * gt);
      }

      col.push(tmpCol.r, tmpCol.g, tmpCol.b);

      if (i > 0 && j > 0) {
        const l = i * cols + j;
        idx.push(l - cols - 1, l - cols, l, l - cols - 1, l, l - 1);
      }
    }
  }

  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  g.setAttribute('fade', new T.Float32BufferAttribute(fade, 1));
  g.setIndex(idx);
  g.computeVertexNormals();

  const m = addMesh(scene, g, terrainMat, [0, 0, 0], false, true);
  m.renderOrder = 0;
  terrainChunks.push({ midS: sStart + len * 0.5, mesh: m });
}

for (let s = -40; s < COURSE_LEN + 100; s += CHUNK_LEN) {
  buildTerrainChunk(s, CHUNK_LEN);
}

// (Removed flat flankMat sheets so the city skyline and snowy mountain range stay seamless.)

// ---------- Lush Wind-Blown Curved Multi-Blade Alpine Grass & Wildflowers ----------
const breeze = { value: 0 };
const grassMat = new T.MeshLambertMaterial({ vertexColors: true, side: T.DoubleSide });
grassMat.onBeforeCompile = sh => {
  sh.uniforms.breeze = breeze;
  sh.vertexShader =
    'uniform float breeze;\n' +
    sh.vertexShader.replace(
      '#include <begin_vertex>',
      `#include <begin_vertex>
      vec3 root = instanceMatrix[3].xyz;
      float gust = sin(breeze * 1.9 + root.x * 1.3 + root.z * 0.75) + 0.35 * sin(root.z * 3.1 - breeze * 2.8);
      transformed.x += position.y * position.y * 0.13 * gust;
      transformed.y *= 1.0 - smoothstep(38.0, 68.0, distance(cameraPosition, root));`
    );
  sh.fragmentShader = sh.fragmentShader.replace(
    '#include <normal_fragment_begin>',
    '#include <normal_fragment_begin>\nnormal *= faceDirection;'
  );
};

function makeGrassTuft(withFlowers) {
  const P = [];
  const K = [];
  const F = [];
  const bladeCount = withFlowers ? 8 : 10;
  for (let i = 0; i < bladeCount; i++) {
    const a = rand() * TAU;
    const b = rand() * TAU;
    const q = P.length / 3;
    const r = 0.145 * sqrt(rand());
    const h = 0.48 + 0.54 * rand();
    const w = 0.008 + 0.01 * rand();
    const shade = 0.58 + 0.5 * rand();
    for (const [t, k] of [
      [0, -1],
      [0, 1],
      [0.58, -0.66],
      [0.58, 0.66],
      [1, 0],
    ]) {
      const l = r + 0.12 * t * t;
      P.push(l * cos(a) + w * k * cos(b), h * t - 0.09, l * sin(a) + w * k * sin(b));
      const f = (0.22 + 1.16 * t) * shade;
      K.push(f * (0.74 + 0.42 * t), f, f * (0.52 + 0.5 * t));
    }
    F.push(q, q + 1, q + 2, q + 1, q + 3, q + 2, q + 2, q + 3, q + 4);
  }
  if (withFlowers) {
    for (let n = 0; n < 3; n++) {
      const x = rand() * 0.28 - 0.14;
      const z = rand() * 0.28 - 0.14;
      const y = 0.85 + rand() * 0.4;
      const isButtercup = n % 2 === 0;
      const pr = isButtercup ? 0.98 : 0.96;
      const pg = isButtercup ? 0.82 : 0.95;
      const pb = isButtercup ? 0.22 : 0.89;
      const q = P.length / 3;
      P.push(x - 0.008, 0, z, x + 0.008, 0, z, x, y, z);
      K.push(0.28, 0.42, 0.22, 0.28, 0.42, 0.22, 0.65, 0.78, 0.42);
      F.push(q, q + 1, q + 2);
      for (let j = 0; j < 6; j++) {
        const u = (j * TAU) / 6;
        const m = P.length / 3;
        P.push(
          x,
          y,
          z,
          x + 0.042 * cos(u),
          y + 0.072,
          z + 0.042 * sin(u),
          x + 0.042 * cos(u + 0.95),
          y + 0.052,
          z + 0.042 * sin(u + 0.95)
        );
        K.push(1.0, 0.86, 0.25, pr, pg, pb, pr * 0.94, pg * 0.94, pb * 0.94);
        F.push(m, m + 1, m + 2);
      }
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(P, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(K, 3));
  g.setIndex(F);
  g.computeVertexNormals();
  for (let i = 0; i < P.length / 3; i++) g.attributes.normal.setXYZ(i, 0, 1, 0);
  return g;
}

const grassTufts = [makeGrassTuft(false), makeGrassTuft(true)];
const grassPatches = [];
{
  const dummy = new T.Object3D();
  const cA = C(0x456e20);
  const cB = C(0xc2c94f);
  const PATCH_LEN = 32;
  for (let s0 = -16; s0 < COURSE_LEN + 48; s0 += PATCH_LEN) {
    const plainInst = new T.InstancedMesh(grassTufts[0], grassMat, 1650);
    const flowerInst = new T.InstancedMesh(grassTufts[1], grassMat, 280);
    plainInst.count = 0;
    flowerInst.count = 0;
    plainInst.receiveShadow = true;
    flowerInst.receiveShadow = true;
    plainInst.frustumCulled = false;
    flowerInst.frustumCulled = false;

    for (let i = 0; i < 1650; i++) {
      const s = s0 + rand() * PATCH_LEN;
      if (s > 1011 && s < 1069) continue;
      const thw = trailHalfWidth(s);
      const rhw = ridgeHalfWidth(s);
      const side = rand() < 0.5 ? -1 : 1;
      const onPadBand = s < 7.2 && s > -3.8;
      // 48% hug the trail shoulder so blades lean organically over the dirt edge.
      const lat = onPadBand
        ? side * (4.05 + rand() * 8.5)
        : rand() < 0.48
          ? side * (thw - 0.18 + rand() * 2.8)
          : side * (thw + 2.1 + rand() * max(1.0, rhw - thw - 2.6));
      if (onPadBand && abs(lat) < 4.0) continue;
      const { wx, wz } = trailToWorld(s, lat);
      const y = terrainYFromTrail(s, lat);
      const h = (0.22 + 0.24 * rand()) * (0.86 + 0.28 * sin(lat * 1.9 + s * 0.65));
      const isFlower = rand() < 0.16 && flowerInst.count < 280;
      const target = isFlower ? flowerInst : plainInst;
      if (target.count >= target.instanceMatrix.count) continue;

      dummy.position.set(wx, y, wz);
      dummy.rotation.set(0, rand() * TAU, 0);
      dummy.scale.set(0.95 + rand() * 0.35, h, 0.95 + rand() * 0.35);
      dummy.updateMatrix();
      target.setMatrixAt(target.count, dummy.matrix);
      target.setColorAt(
        target.count,
        tmpCol.copy(cA).lerp(cB, clamp(0.32 + 0.28 * sin(s * 0.28 + lat) + 0.4 * rand(), 0, 1))
      );
      target.count++;
    }
    scene.add(plainInst, flowerInst);
    grassPatches.push({ midS: s0 + PATCH_LEN * 0.5, mesh: plainInst });
    grassPatches.push({ midS: s0 + PATCH_LEN * 0.5, mesh: flowerInst });
  }
}

// ---------- High-Craft Natural World Props (North-Shore Wood, Pine-Needle Spruce, Mossy Granite) ----------
const cedarMat = new T.MeshStandardMaterial({
  map: woodTex,
  bumpMap: woodTex,
  bumpScale: 0.045,
  roughness: 0.9,
  metalness: 0.02,
});
const cedarLogMat = stdMat(0x523e2d, 0.0, 0.94);
const rampLipMat = new T.MeshStandardMaterial({
  map: rampLipTex,
  roughness: 0.72,
  metalness: 0.04,
});
const chevronMat = new T.MeshStandardMaterial({ map: chevronTex, roughness: 0.62 });
const finishMat = new T.MeshStandardMaterial({
  map: finishTex,
  roughness: 0.6,
  side: T.DoubleSide,
});
const steelMat = stdMat(0x283037, 0.5, 0.48);

// Natural flush trailhead start pad (unobstructed golden-hour skyline & clean left margin for title!).
{
  const g = grp();
  box(g, cedarMat, [0, -0.06, -1.8], [7.6, 0.14, 10.6], false);
  for (const side of [-1, 1]) {
    tube(g, cedarLogMat, [side * 3.85, 0.08, 3.5], [side * 3.85, 0.08, -7.1], 0.11, 0.1, 8);
  }
  // Trailhead marker post placed cleanly right of the rider silhouette.
  tube(g, cedarLogMat, [4.65, -0.3, -3.8], [4.65, 1.5, -3.8], 0.085, 0.075, 8);
  const trailSign = box(g, makeSignMat('RIDGE TRAIL  1.6 KM', '#1f262b', '#f2e8d4', 52, 512, 160), [4.05, 1.24, -3.8], [1.28, 0.34, 0.06]);
  trailSign.rotation.y = -0.22;
  // Soft weathered chalk start strip on deck.
  const line = box(g, new T.MeshBasicMaterial({ color: 0xe8e0cf, transparent: true, opacity: 0.45 }), [0, 0.025, 0], [7.3, 0.015, 0.18], false);
  void line;
}

// Weathered North-Shore wooden jump ramps with trestle struts & matte lip stripes.
function buildRampMesh(r) {
  const g = grp();
  const segs = 12;
  const pos = [];
  const uvs = [];
  const idx = [];

  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const s = mix(r.s0, r.s1, t);
    const topY = rampHeightAt(r, s);
    const wL = trailToWorld(s, r.lat - r.halfW);
    const wR = trailToWorld(s, r.lat + r.halfW);
    pos.push(wL.wx, topY + 0.02, wL.wz, wR.wx, topY + 0.02, wR.wz);
    uvs.push(0, t * 2.8, 1, t * 2.8);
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
  addMesh(g, deckGeo, cedarMat, [0, 0, 0], true, true);

  // Rough-hewn side log stringers + vertical timber A-frame trestle legs.
  for (const side of [-1, 1]) {
    for (let i = 0; i < segs; i++) {
      const sA = mix(r.s0, r.s1, i / segs);
      const sB = mix(r.s0, r.s1, (i + 1) / segs);
      const wA = trailToWorld(sA, r.lat + side * r.halfW);
      const wB = trailToWorld(sB, r.lat + side * r.halfW);
      const yA = rampHeightAt(r, sA);
      const yB = rampHeightAt(r, sB);
      tube(g, cedarLogMat, [wA.wx, yA - 0.1, wA.wz], [wB.wx, yB - 0.1, wB.wz], 0.11, 0.11, 7);
    }
    for (const frac of [0.38, 0.68, 0.96]) {
      const sL = mix(r.s0, r.s1, frac);
      const wL = trailToWorld(sL, r.lat + side * (r.halfW - 0.12));
      const yTop = rampHeightAt(r, sL) - 0.08;
      const yBot = terrainYFromTrail(sL, r.lat + side * (r.halfW - 0.12)) - 0.6;
      tube(g, cedarLogMat, [wL.wx, yBot, wL.wz], [wL.wx, yTop, wL.wz], 0.12, 0.1, 7);
    }
    // Cross-brace on the rear lip
    const wLip = trailToWorld(r.s1 - 0.35, r.lat + side * (r.halfW - 0.12));
    const wMid = trailToWorld(r.s1 - 0.35, r.lat);
    const yLipTop = rampHeightAt(r, r.s1 - 0.35) - 0.12;
    const yLipBot = terrainYFromTrail(r.s1 - 0.35, r.lat) - 0.3;
    tube(g, cedarLogMat, [wMid.wx, yLipBot, wMid.wz], [wLip.wx, yLipTop - 0.2, wLip.wz], 0.075, 0.075, 6);
  }
  // Matte chevron takeoff lip board + subtle wooden pennant stakes.
  const lipC = trailToWorld(r.s1 - 0.48, r.lat);
  const strip = box(g, rampLipMat, [lipC.wx, rampHeightAt(r, r.s1 - 0.48) + 0.035, lipC.wz], [r.halfW * 2.02, 0.06, 0.92], false);
  strip.rotation.y = trailYaw(r.s1);
  for (const side of [-1, 1]) {
    const fw = trailToWorld(r.s1 - 0.12, r.lat + side * (r.halfW + 0.15));
    const fy = rampHeightAt(r, r.s1 - 0.12);
    tube(g, cedarLogMat, [fw.wx, fy - 0.2, fw.wz], [fw.wx, fy + 1.15, fw.wz], 0.035, 0.03, 6);
    const flag = addMesh(g, new T.PlaneGeometry(0.42, 0.24), stdMat(0xb63d2d, 0, 0.9), [fw.wx + side * 0.2, fy + 1.0, fw.wz], false, false);
    flag.material.side = T.DoubleSide;
  }
}
for (const r of RAMPS) buildRampMesh(r);

// Rustic Timber Canyon Bridge (s = 1016..1064).
{
  const g = grp();
  const segs = 28;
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
    uvs.push(0, t * 15, 1, t * 15);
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
  addMesh(g, deckGeo, cedarMat, [0, 0, 0], true, true);

  // Heavy log beams, rustic timber guardrails, and A-frame piers into the rocky gully.
  for (const side of [-1, 1]) {
    for (let i = 0; i < segs; i++) {
      const sA = mix(BRIDGE.s0, BRIDGE.s1, i / segs);
      const sB = mix(BRIDGE.s0, BRIDGE.s1, (i + 1) / segs);
      const pA = trailToWorld(sA, side * (BRIDGE.halfW + 0.06));
      const pB = trailToWorld(sB, side * (BRIDGE.halfW + 0.06));
      const yA = bridgeDeckY(sA);
      const yB = bridgeDeckY(sB);
      tube(g, cedarLogMat, [pA.wx, yA + 0.92, pA.wz], [pB.wx, yB + 0.92, pB.wz], 0.075, 0.075, 6);
      tube(g, cedarLogMat, [pA.wx, yA + 0.44, pA.wz], [pB.wx, yB + 0.44, pB.wz], 0.048, 0.048, 6);
      tube(g, cedarLogMat, [pA.wx, yA - 0.19, pA.wz], [pB.wx, yB - 0.19, pB.wz], 0.18, 0.18, 7);
    }
    for (let s = BRIDGE.s0; s <= BRIDGE.s1 + 0.5; s += 6) {
      const p = trailToWorld(s, side * BRIDGE.halfW);
      const yTop = bridgeDeckY(s);
      const yG = terrainYFromTrail(s, side * BRIDGE.halfW) - 1.5;
      tube(g, cedarLogMat, [p.wx, yG, p.wz], [p.wx, yTop + 1.05, p.wz], 0.15, 0.11, 7);
    }
  }
  // Cross bracing between bridge piers underneath deck.
  for (let s = BRIDGE.s0 + 6; s < BRIDGE.s1 - 4; s += 6) {
    const pL = trailToWorld(s, -BRIDGE.halfW);
    const pR = trailToWorld(s, BRIDGE.halfW);
    const yT = bridgeDeckY(s) - 0.25;
    const yB = min(terrainYFromTrail(s, -BRIDGE.halfW), terrainYFromTrail(s, BRIDGE.halfW)) - 0.4;
    if (yT - yB > 2.0) {
      tube(g, cedarLogMat, [pL.wx, yB, pL.wz], [pR.wx, yT, pR.wz], 0.08, 0.08, 6);
      tube(g, cedarLogMat, [pR.wx, yB, pR.wz], [pL.wx, yT, pL.wz], 0.08, 0.08, 6);
    }
  }
}

// Sleek racing feather-flag checkpoints + matte finish arch.
const checkpointFlags = [];
CHECKPOINTS.forEach((s, idx) => {
  const isFinish = idx === CHECKPOINTS.length - 1;
  const g = grp();
  const c = trailToWorld(s, 0);
  const y = terrainYFromTrail(s, 0);
  g.position.set(c.wx, y, c.wz);
  g.rotation.y = trailYaw(s);

  if (isFinish) {
    const half = 5.4;
    const h = 5.2;
    box(g, steelMat, [-half, h / 2, 0], [0.28, h, 0.28]);
    box(g, steelMat, [half, h / 2, 0], [0.28, h, 0.28]);
    box(g, steelMat, [0, h, 0], [half * 2 + 0.5, 0.26, 0.3]);
    addMesh(g, new T.PlaneGeometry(half * 2 - 0.2, 1.2), finishMat, [0, h - 0.65, 0], false, false);
    addMesh(
      g,
      new T.PlaneGeometry(5.2, 0.96),
      makeSignMat('FINISH', '#141d24', '#f2e8d4', 110, 512, 140),
      [0, h + 0.48, 0.16],
      false,
      false
    );
  } else {
    const half = trailHalfWidth(s) + 0.65;
    const flagMat = stdMat(0xc4412d, 0, 0.82);
    flagMat.side = T.DoubleSide;
    for (const side of [-1, 1]) {
      // Thin flexible dark carbon pole + graceful curved feather banner.
      wire(
        g,
        steelMat,
        [
          [side * half, -0.2, 0],
          [side * half, 2.3, 0],
          [side * (half - 0.18), 3.4, 0],
          [side * (half - 0.55), 3.85, 0],
        ],
        0.04,
        true
      );
      const banner = addMesh(g, new T.PlaneGeometry(0.68, 2.25), flagMat, [side * (half - 0.34), 2.55, 0], true, false);
      banner.rotation.y = side * 0.18;
    }
    checkpointFlags.push({ index: idx, mat: flagMat });
  }
});

// Subtle slender alpine corner chevron markers.
if (CHEVRONS.length > 0) {
  const postGeo = new T.BoxGeometry(0.08, 1.35, 0.08);
  const boardGeo = new T.BoxGeometry(0.68, 0.48, 0.05);
  const posts = new T.InstancedMesh(postGeo, cedarLogMat, CHEVRONS.length);
  const boards = new T.InstancedMesh(boardGeo, chevronMat, CHEVRONS.length);
  const dummy = new T.Object3D();
  CHEVRONS.forEach((ch, i) => {
    dummy.position.set(ch.wx, ch.y + 0.62, ch.wz);
    dummy.rotation.set(0, ch.yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    posts.setMatrixAt(i, dummy.matrix);

    dummy.position.set(ch.wx, ch.y + 1.18, ch.wz);
    dummy.rotation.set(0, ch.yaw + (ch.dir > 0 ? 0 : PI), 0);
    dummy.updateMatrix();
    boards.setMatrixAt(i, dummy.matrix);
  });
  posts.castShadow = true;
  boards.castShadow = true;
  scene.add(posts, boards);
}

// ---------- Realistic Feathery Pine-Needle Alpha-Cutout Alpine Spruce Trees ----------
const pineNeedleTex = makeTexture(
  256,
  (ctx, n) => {
    ctx.clearRect(0, 0, n, n);
    // Woody central twig branching outward.
    ctx.strokeStyle = '#3d2c1e';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(n / 2, n - 8);
    ctx.lineTo(n / 2, 16);
    ctx.stroke();

    const drawSprig = (x0, y0, ang, len, spread, isTip) => {
      const x1 = x0 + cos(ang) * len;
      const y1 = y0 + sin(ang) * len;
      ctx.strokeStyle = '#3e2d20';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(x0, y0);
      ctx.lineTo(x1, y1);
      ctx.stroke();

      const needles = floor(len * 0.85);
      for (let k = 0; k <= needles; k++) {
        const t = k / max(1, needles);
        const bx = mix(x0, x1, t);
        const by = mix(y0, y1, t);
        const nLen = (1 - t * 0.45) * spread * (0.75 + rand() * 0.5);
        for (const side of [-1, 1]) {
          const na = ang + side * (0.55 + rand() * 0.42);
          const shade = t * 0.55 + (isTip ? 0.35 : 0) + rand() * 0.25;
          const r = Math.round(mix(58, 136, shade));
          const g = Math.round(mix(104, 178, shade));
          const b = Math.round(mix(58, 84, shade));
          ctx.strokeStyle = `rgb(${r},${g},${b})`;
          ctx.lineWidth = 2.6 + (1 - t) * 1.4;
          ctx.beginPath();
          ctx.moveTo(bx, by);
          ctx.lineTo(bx + cos(na) * nLen, by + sin(na) * nLen);
          ctx.stroke();
        }
      }
    };

    // Dense overlapping side twigs radiating toward outer pine silhouette.
    for (let i = 0; i < 11; i++) {
      const f = i / 10;
      const y = mix(n - 20, 34, f);
      const len = mix(106, 22, f * 0.92) * (0.85 + rand() * 0.3);
      drawSprig(n / 2, y, -PI * 0.5 - (0.98 - f * 0.32), len, mix(22, 11, f), f > 0.65);
      drawSprig(n / 2, y, -PI * 0.5 + (0.98 - f * 0.32), len, mix(22, 11, f), f > 0.65);
    }
    // Full feathery terminal tuft at outer tip.
    drawSprig(n / 2, 46, -PI * 0.5, 38, 16, true);
  },
  true
);
pineNeedleTex.wrapS = pineNeedleTex.wrapT = T.ClampToEdgeWrapping;

function makeBoughCard(w, len, droop) {
  const g = new T.PlaneGeometry(w, len, 2, 3);
  g.translate(0, len * 0.5, 0);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const t = y / len;
    // Slight natural V-cup cross section and graceful downward gravity droop.
    const cup = abs(x / (w * 0.5)) * 0.08 * w;
    p.setZ(i, -t * t * droop * len + cup);
  }
  // Lay outward along +Z with tip drooping downward.
  g.rotateX(PI * 0.5);
  g.computeVertexNormals();
  return g;
}

function makePineGeos(variantSeed) {
  const oldSeed = seed;
  seed = variantSeed;

  const trunk = new T.CylinderGeometry(0.024, 0.072, 0.96, 7);
  trunk.translate(0, 0.45, 0);

  const boughs = [];
  // Bright tint multipliers so texture green is shaded, never squared to black.
  const cDark = C(0x889c84);
  const cMid = C(0xc0d2b0);
  const cTip = C(0xf4f7df);

  // Two vertical crossed inner-foliage filler cards prevent bare pole gaps from any angle.
  for (let a = 0; a < 2; a++) {
    const core = new T.PlaneGeometry(0.46, 0.72, 1, 2);
    core.translate(0, 0.56, 0);
    core.rotateY((a * PI) / 2);
    const cp = core.attributes.position;
    const cc = [];
    for (let k = 0; k < cp.count; k++) {
      const vt = clamp((cp.getY(k) - 0.2) / 0.72, 0, 1);
      tmpCol.copy(cDark).lerp(cMid, vt * 0.75);
      cc.push(tmpCol.r, tmpCol.g, tmpCol.b);
    }
    core.setAttribute('color', new T.Float32BufferAttribute(cc, 3));
    boughs.push(core);
  }

  const tiers = 12;
  for (let j = 0; j < tiers; j++) {
    const t = j / (tiers - 1);
    const yBase = 0.16 + t * 0.78;
    const count = j === tiers - 1 ? 4 : j > 7 ? 5 : 6;
    const baseLen = mix(0.45, 0.13, Math.pow(t, 0.88));
    const baseW = baseLen * 1.32;
    for (let b = 0; b < count; b++) {
      const ang = (b * TAU) / count + j * 0.73 + (rand() - 0.5) * 0.32;
      const len = baseLen * (0.86 + rand() * 0.28);
      const w = baseW * (0.88 + rand() * 0.26);
      const card = makeBoughCard(w, len, 0.32 + (1 - t) * 0.18);
      card.rotateX(0.36 + (1 - t) * 0.26 + (rand() - 0.5) * 0.12);
      card.rotateY(ang);
      card.translate(0, yBase + (rand() - 0.5) * 0.03, 0);

      const pos = card.attributes.position;
      const cols = [];
      for (let k = 0; k < pos.count; k++) {
        const px = pos.getX(k);
        const pz = pos.getZ(k);
        const dist = clamp(Math.hypot(px, pz) / max(0.08, len), 0, 1);
        tmpCol
          .copy(cDark)
          .lerp(cMid, clamp(t * 0.55 + dist * 0.55, 0, 1))
          .lerp(cTip, clamp(t * 0.5 + dist * 0.5, 0, 1) * 0.65);
        cols.push(tmpCol.r, tmpCol.g, tmpCol.b);
      }
      card.setAttribute('color', new T.Float32BufferAttribute(cols, 3));
      boughs.push(card);
    }
  }
  for (let a = 0; a < 3; a++) {
    const top = new T.PlaneGeometry(0.18, 0.28);
    top.translate(0, 0.96, 0);
    top.rotateY((a * PI) / 3);
    const cols = [];
    for (let k = 0; k < top.attributes.position.count; k++) cols.push(cTip.r, cTip.g, cTip.b);
    top.setAttribute('color', new T.Float32BufferAttribute(cols, 3));
    boughs.push(top);
  }

  const foliage = safeMerge(boughs);
  // Classic foliage normal smoothing: blend 70% toward world +Y so undersides never crush to black.
  const fn = foliage.attributes.normal;
  for (let i = 0; i < fn.count; i++) {
    const nx = fn.getX(i) * 0.3;
    const ny = fn.getY(i) * 0.3 + 0.7;
    const nz = fn.getZ(i) * 0.3;
    const inv = 1 / (Math.hypot(nx, ny, nz) || 1);
    fn.setXYZ(i, nx * inv, ny * inv, nz * inv);
  }

  seed = oldSeed;
  return { trunk, foliage };
}

{
  const barkMat = stdMat(0x5a4130, 0.0, 0.95);
  const foliageMat = new T.MeshLambertMaterial({
    map: pineNeedleTex,
    alphaTest: 0.3,
    side: T.DoubleSide,
    vertexColors: true,
  });
  foliageMat.onBeforeCompile = sh => {
    sh.fragmentShader = sh.fragmentShader.replace(
      '#include <normal_fragment_begin>',
      '#include <normal_fragment_begin>\nnormal *= faceDirection;'
    );
  };
  const pineA = makePineGeos(111);
  const pineB = makePineGeos(379);
  const listA = [];
  const listB = [];
  TREES.forEach((tr, i) => ((i & 1) === 0 ? listA : listB).push(tr));
  const dummy = new T.Object3D();
  for (const [pine, list] of [
    [pineA, listA],
    [pineB, listB],
  ]) {
    const trunks = new T.InstancedMesh(pine.trunk, barkMat, list.length);
    const needles = new T.InstancedMesh(pine.foliage, foliageMat, list.length);
    list.forEach((tr, i) => {
      const hScale = tr.h * 1.12;
      const wScale = tr.h * (0.98 + (i % 4) * 0.07);
      dummy.position.set(tr.wx, tr.y - 0.38, tr.wz);
      dummy.rotation.set(tr.tilt, tr.rot, tr.tilt * 0.55);
      dummy.scale.set(wScale, hScale, wScale);
      dummy.updateMatrix();
      trunks.setMatrixAt(i, dummy.matrix);
      needles.setMatrixAt(i, dummy.matrix);
    });
    trunks.castShadow = true;
    trunks.receiveShadow = true;
    needles.castShadow = false;
    needles.receiveShadow = true;
    scene.add(trunks, needles);
  }
}

// ---------- Sculpted Mossy Granite Boulders (3 Variants, Multi-Freq Ridged Displacement) ----------
function makeBoulderGeo(variantSeed) {
  const g = new T.IcosahedronGeometry(1, 2);
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i);
    let y = p.getY(i);
    let z = p.getZ(i);
    const n1 = sin(x * 2.1 + variantSeed) * cos(y * 1.9 - z * 1.6);
    const n2 = sin(z * 4.3 + y * 3.7 + variantSeed * 0.5) * 0.5;
    const n3 = cos(x * 6.5 - y * 5.2 + variantSeed) * 0.25;
    const disp = 0.86 + 0.19 * n1 + 0.08 * n2 + 0.04 * n3;
    x *= disp * 1.08;
    y *= disp * (y < 0 ? 0.56 : 0.84);
    z *= disp * 0.94;
    p.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  const norm = g.attributes.normal;
  const cols = [];
  const cDark = C(0x5c5f5c);
  const cLight = C(0xa29d91);
  const cMoss = C(0x5f713b);
  for (let i = 0; i < p.count; i++) {
    const ny = norm.getY(i);
    const py = p.getY(i);
    const t = clamp(0.45 + 0.35 * py + 0.2 * ny, 0, 1);
    tmpCol.copy(cDark).lerp(cLight, t);
    if (ny > 0.55) {
      tmpCol.lerp(cMoss, sm((ny - 0.55) / 0.35) * 0.52);
    }
    cols.push(tmpCol.r, tmpCol.g, tmpCol.b);
  }
  g.setAttribute('color', new T.Float32BufferAttribute(cols, 3));
  return g;
}

{
  const rockMat = new T.MeshStandardMaterial({
    vertexColors: true,
    bumpMap: gritTex,
    bumpScale: 0.08,
    roughness: 0.92,
    metalness: 0.0,
  });
  const variants = [makeBoulderGeo(17), makeBoulderGeo(43), makeBoulderGeo(89)];
  const allRocks = [...BOULDERS, ...SCENIC_ROCKS];
  const buckets = [[], [], []];
  allRocks.forEach((rk, i) => buckets[i % 3].push(rk));
  const dummy = new T.Object3D();
  for (let v = 0; v < 3; v++) {
    const list = buckets[v];
    if (!list.length) continue;
    const inst = new T.InstancedMesh(variants[v], rockMat, list.length);
    list.forEach((rk, i) => {
      dummy.position.set(rk.wx, rk.y + rk.h * 0.28 - 0.14, rk.wz);
      dummy.rotation.set(rand() * 0.25, rk.rot, rand() * 0.25);
      dummy.scale.set(rk.r * 1.05, rk.h * 0.95, rk.r * 0.95);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    });
    inst.castShadow = true;
    inst.receiveShadow = true;
    scene.add(inst);
  }
}

// ---------- Ultra-Detailed 60-Tread Spoked PBR MTB + Articulated Steering/Suspension + Rider ----------
const blackMat = stdMat(0x14191d, 0.15, 0.65);
const metalMat = stdMat(0x7c8a91, 0.78, 0.28);
const rubberMat = stdMat(0x19181a, 0.02, 0.94);
const goldMat = stdMat(0xef9f31, 0.6, 0.26);
const darkMat = stdMat(0x282f35, 0.12, 0.72);
const pantsMat = stdMat(0x212932, 0.02, 0.85);
const shoeMat = stdMat(0x352f2b, 0.02, 0.86);
const sockMat = stdMat(0xeeeeea, 0.02, 0.82);
const whiteMat = stdMat(0xf8f8f4, 0.05, 0.68);
const visorMat = stdMat(0x18232d, 0.55, 0.2);

function makeWheel(parent, zPos) {
  const w = grp(parent);
  w.position.set(0, 0.365, zPos);
  for (const [radius, r, m] of [
    [0.33, 0.039, rubberMat],
    [0.293, 0.017, blackMat],
    [0.095, 0.008, metalMat],
    [0.072, 0.006, metalMat],
  ]) {
    const o = addMesh(w, new T.TorusGeometry(radius, r, 10, 48), m, [radius < 0.1 ? -0.055 : 0, 0, 0]);
    o.rotation.y = PI / 2;
  }
  tube(w, metalMat, [-0.09, 0, 0], [0.09, 0, 0], 0.03);
  for (let i = 0; i < 60; i++) {
    const a = (i * TAU) / 60;
    // 60 knobby rubber tread lugs
    box(w, blackMat, [0, 0.365 * cos(a), 0.365 * sin(a)], [0.069, 0.013, 0.024]).rotation.x = a;
    // 30 metallic spokes
    if (i % 2 === 0) {
      tube(w, metalMat, [i % 4 ? -0.03 : 0.03, 0, 0], [0, 0.294 * cos(a), 0.294 * sin(a)], 0.0022, 0.0022, 4, false);
    }
    // 6-spider vented disc brake rotor arms
    if (i % 10 === 0) {
      tube(w, metalMat, [-0.055, 0, 0], [-0.055, 0.096 * cos(a), 0.096 * sin(a)], 0.007, 0.007, 6, false);
    }
    // Gold rim decal accents
    if (i % 30 < 5) {
      for (const side of [-1, 1]) {
        box(w, goldMat, [side * 0.018, 0.294 * cos(a), 0.294 * sin(a)], [0.004, 0.015, 0.03], false).rotation.x = a;
      }
    }
  }
  batchGroup(w);
  return w;
}

function makeBars(parent, origin = [0, 0, 0]) {
  const g = grp(parent);
  g.position.set(origin[0], origin[1], origin[2]);
  for (const s of [-1, 1]) {
    tube(g, blackMat, [0, 0.11, -0.03], [0.21 * s, 0.15, 0.0], 0.019);
    tube(g, blackMat, [0.21 * s, 0.15, 0.0], [0.434 * s, 0.155, 0.02], 0.015);
    tube(g, rubberMat, [0.278 * s, 0.15, 0.0], [0.433 * s, 0.155, 0.02], 0.022);
    tube(g, goldMat, [0.26 * s, 0.15, 0.0], [0.28 * s, 0.15, 0.0], 0.025);
    tube(g, metalMat, [0.25 * s, 0.15, 0.0], [0.26 * s, 0.135, -0.061], 0.012);
    tube(g, blackMat, [0.26 * s, 0.135, -0.061], [0.369 * s, 0.13, -0.05], 0.008);
    // Curved hydraulic brake cables!
    wire(
      g,
      rubberMat,
      [
        [s * 0.25, 0.15, -0.02],
        [s * 0.19, 0.08, -0.27],
        [-s * 0.04, -0.06, -0.3],
        [-s * 0.07, -0.17, -0.14],
      ],
      0.005
    );
  }
  box(g, blackMat, [0, 0.11, 0.0], [0.085, 0.047, 0.125]);
  tube(g, metalMat, [0, 0.11, 0.035], [0, 0.143, 0.035], 0.024);
  return g;
}

function createBikeModel(jerseyHex, frameHex, num) {
  const root = grp();
  const rearWheel = makeWheel(root, 0.595);
  const chassis = grp(root);

  const paintMat = stdMat(frameHex, 0.38, 0.28);
  const jerseyMat = stdMat(jerseyHex, 0.04, 0.72);
  const plateMat = makeSignMat(num, '#f3eee3', '#161924', 340, 512, 512);

  // Full-suspension frame
  tube(chassis, paintMat, [0, 0.36, 0.12], [0, 0.8, -0.4], 0.046, 0.055);
  tube(chassis, paintMat, [0, 0.76, 0.24], [0, 0.85, -0.39], 0.038, 0.03);
  tube(chassis, blackMat, [0, 0.36, 0.12], [0, 0.93, 0.29], 0.032, 0.019);
  tube(chassis, blackMat, [0, 0.51, 0.19], [0, 0.765, -0.12], 0.029);
  tube(chassis, goldMat, [0, 0.51, 0.19], [0, 0.66, 0.016], 0.032);
  tube(chassis, blackMat, [0, 0.78, -0.424], [0, 1.0, -0.34], 0.052, 0.033);
  ball(chassis, rubberMat, [0, 0.93, 0.285], [0.092, 0.037, 0.156]);
  for (const s of [-1, 1]) {
    tube(chassis, blackMat, [0.079 * s, 0.36, 0.595], [0.037 * s, 0.36, 0.12], 0.022);
    tube(chassis, paintMat, [0.079 * s, 0.36, 0.595], [0.028 * s, 0.67, 0.163], 0.018);
    tube(chassis, metalMat, [0.088, 0.36 + 0.06 * s, 0.595], [0.088, 0.36 + 0.087 * s, 0.12], 0.006, 0.006, 6, false);
  }
  tube(chassis, blackMat, [-0.056, 0.36, 0.12], [0.073, 0.36, 0.12], 0.085);

  // Articulated steerable fork pivot at headtube (handlebars + cables + stanchions + compressing lowers + wheel)
  const forkPivot = grp(chassis);
  forkPivot.position.set(0, 0.89, -0.38);
  makeBars(forkPivot, [0, 0, -0.01]);
  for (const s of [-1, 1]) {
    tube(forkPivot, goldMat, [0.085 * s, -0.21, -0.095], [0.085 * s, -0.01, 0.0], 0.022);
    tube(forkPivot, blackMat, [0.085 * s, -0.01, 0.0], [0, -0.01, 0.0], 0.026);
  }
  batchGroup(forkPivot);

  const forkLower = grp(forkPivot);
  for (const s of [-1, 1]) {
    tube(forkLower, darkMat, [0.085 * s, -0.525, -0.215], [0.085 * s, -0.21, -0.095], 0.032);
    tube(forkLower, paintMat, [0.085 * s, -0.488, -0.2], [0.085 * s, -0.37, -0.155], 0.033);
  }
  batchGroup(forkLower);
  const frontWheel = makeWheel(forkLower, -0.215);
  frontWheel.position.set(0, -0.525, -0.215);

  // Full-detail rider body
  const body = grp(chassis);
  ball(body, pantsMat, [0, 1.055, 0.2], [0.186, 0.146, 0.165]);
  const chest = grp(body);
  chest.position.set(0, 1.095, 0.184);
  chest.rotation.x = -0.794;
  const jersey = tube(chest, jerseyMat, [0, 0, 0], [0, 0.545, 0], 0.194, 0.248, 24);
  jersey.scale.z = 0.67;
  ball(chest, jerseyMat, [0, 0.524, 0], [0.253, 0.127, 0.151]);
  tube(chest, blackMat, [0, -0.02, 0], [0, 0.055, 0], 0.214, 0.216).scale.z = 0.72;
  tube(chest, jerseyMat, [0, 0.075, 0], [0, 0.123, 0], 0.209, 0.201).scale.z = 0.69;
  // Sleek low-profile MTB hydration pack with shoulder straps & clean centered race plate.
  box(chest, darkMat, [0, 0.34, 0.155], [0.23, 0.24, 0.075]);
  for (const s of [-1, 1]) {
    box(chest, blackMat, [s * 0.095, 0.44, 0.115], [0.036, 0.2, 0.088], false);
  }
  addMesh(chest, new T.PlaneGeometry(0.18, 0.172), plateMat, [0, 0.34, 0.196], false, false);
  tube(chest, blackMat, [0, 0.58, 0], [0, 0.704, 0], 0.109);

  for (const s of [-1, 1]) {
    const sh = [0.22 * s, 1.46, -0.19];
    const el = [0.389 * s, 1.27, 0.01];
    const hand = [0.357 * s, 1.05, -0.376];
    ball(body, jerseyMat, sh, [0.107, 0.108, 0.119]);
    tube(body, jerseyMat, sh, el, 0.111, 0.075);
    tube(body, whiteMat, [0.318 * s, 1.35, -0.075], [0.341 * s, 1.325, -0.05], 0.095, 0.094);
    ball(body, blackMat, el, [0.078, 0.082, 0.079]);
    tube(body, blackMat, el, hand, 0.075, 0.047);
    ball(body, blackMat, hand, [0.077, 0.054, 0.062]);
    tube(body, jerseyMat, [0.363 * s, 1.1, -0.29], [0.36 * s, 1.076, -0.33], 0.056, 0.056);
  }

  // Full-face downhill helmet with aero stripes, visor, ear vents, and white goggles
  const head = grp(body);
  head.position.set(0, 1.695, -0.345);
  head.rotation.x = -0.15;
  ball(head, visorMat, [0, 0, 0], [0.163, 0.186, 0.199]);
  ball(head, rubberMat, [0, -0.06, -0.092], [0.15, 0.12, 0.159]);
  ball(head, jerseyMat, [0, 0.105, -0.176], [0.17, 0.024, 0.163]);
  for (const s of [-1, 1]) {
    wire(
      head,
      jerseyMat,
      [
        [s * 0.095, -0.018, 0.157],
        [s * 0.078, 0.12, 0.12],
        [s * 0.07, 0.179, 0],
        [s * 0.089, 0.134, -0.119],
      ],
      0.018
    );
    wire(
      head,
      blackMat,
      [
        [s * 0.028, 0.055, 0.183],
        [s * 0.021, 0.158, 0.109],
        [s * 0.022, 0.184, -0.035],
      ],
      0.014
    );
    tube(head, darkMat, [s * 0.144, -0.03, 0], [s * 0.164, -0.03, 0], 0.067);
  }
  box(head, whiteMat, [0, -0.018, 0.194], [0.089, 0.021, 0.009], false);
  batchGroup(head);
  batchGroup(body);
  batchGroup(chest);

  // Articulated 2-bone IK legs + shoes + socks + pedals
  const limbs = [];
  for (const s of [-1, 1]) {
    const thigh = tube(chassis, pantsMat, [0, 0, 0], [0, 1, 0], 0.119, 0.089);
    const calf = tube(chassis, blackMat, [0, 0, 0], [0, 1, 0], 0.081, 0.047);
    const knee = ball(chassis, rubberMat, [0, 0, 0], [0.088, 0.09, 0.097]);
    const crank = tube(chassis, metalMat, [0, 0, 0], [0, 1, 0], 0.019);
    const foot = grp(chassis);
    ball(foot, shoeMat, [0, 0.032, -0.028], [0.068, 0.059, 0.148]);
    ball(foot, blackMat, [0, -0.003, -0.028], [0.069, 0.031, 0.146]);
    tube(foot, sockMat, [0, 0.05, 0.016], [0, 0.177, 0.033], 0.052);
    box(foot, paintMat, [0, -0.028, 0], [0.127, 0.013, 0.115]);
    limbs.push({ thigh, calf, knee, foot, crank, s });
  }

  const tmpV = V();
  const tmpUp = V(0, 1, 0);
  function link(o, a, b) {
    tmpV.subVectors(b, a);
    o.position.lerpVectors(a, b, 0.5);
    o.scale.y = max(0.01, tmpV.length());
    o.quaternion.setFromUnitVectors(tmpUp, tmpV.normalize());
  }

  function animate(r, idleWave = 0) {
    forkPivot.rotation.y = r.steerAngle;
    const fComp = clamp(-r.suspFront, -0.08, 0.14);
    forkLower.position.set(0, fComp * 0.92, fComp * 0.35);
    chassis.position.y = clamp(r.suspRear * 0.85, -0.14, 0.08);
    frontWheel.rotation.x = -r.wheelAngle;
    rearWheel.rotation.x = -r.wheelAngle;

    const bend =
      clamp(-r.suspRear * 0.65 - (r.air > 0 ? 0.08 : 0), -0.14, 0.04) + idleWave;
    body.position.y = bend;
    body.position.z = r.wheelie * 0.24 + (r.braking ? -0.05 : 0);
    body.rotation.x = -bend * 0.47 - r.wheelie * 0.32;
    body.rotation.z = -r.roll * 0.24;

    for (const { thigh, calf, knee, foot, crank, s } of limbs) {
      const hip = V(s * 0.105, 1.06 + bend, 0.207 + body.position.z);
      const pedal = V(
        s * 0.147,
        0.405 + s * 0.16 * sin(r.pedalPhase),
        0.12 + s * 0.16 * cos(r.pedalPhase)
      );
      const v = pedal.clone().sub(hip);
      const mid = hip
        .clone()
        .lerp(pedal, 0.5)
        .addScaledVector(
          V(0.11 * s, -v.z, v.y).normalize(),
          sqrt(max(0.006, 0.456 * 0.456 - v.lengthSq() / 4))
        );
      link(thigh, hip, mid);
      link(calf, mid, pedal);
      knee.position.copy(mid);
      foot.position.copy(pedal);
      link(crank, V(s * 0.1, 0.36, 0.12), pedal);
    }
  }

  return { root, animate };
}

const bikes = [
  createBikeModel(0xf03a1e, 0xea4419, '07'),
  createBikeModel(0x167cff, 0x2088ff, '12'),
  createBikeModel(0xffad04, 0xf2a508, '31'),
  createBikeModel(0x21deaa, 0x1fc59a, '45'),
];

// Detailed First-Person GoPro Cockpit (4 wrapped fingers per glove, brake cables, Kashima stanchions, 60-tread wheel).
const cockpit = grp();
const cockpitSteer = grp(cockpit);
cockpitSteer.position.set(0, -1.28, -0.54);
cockpitSteer.rotation.x = 0.14;
makeBars(cockpitSteer, [0, 0.89, -0.025]);
const cockpitPaint = stdMat(0xea4419, 0.35, 0.3);
for (const s of [-1, 1]) {
  tube(cockpitSteer, goldMat, [s * 0.084, 0.85, -0.025], [s * 0.084, 0.366, -0.23], 0.025);
  tube(cockpitSteer, blackMat, [s * 0.36, 1.046, -0.015], [s * 0.55, 1.17, 0.375], 0.048, 0.079);
  tube(cockpitSteer, cockpitPaint, [s * 0.39, 1.065, 0.045], [s * 0.402, 1.076, 0.075], 0.058);
  ball(cockpitSteer, blackMat, [s * 0.36, 1.057, -0.015], [0.075, 0.055, 0.064]);
  for (let f = 0; f < 4; f++) {
    ball(cockpitSteer, darkMat, [s * (0.31 + 0.03 * f), 1.048, -0.047], [0.016, 0.037, 0.033]);
  }
}
batchGroup(cockpitSteer);
const cockpitWheel = makeWheel(cockpitSteer, -0.23);
cockpit.visible = false;

// ---------- Soft Volumetric Billboard Dust Sprites & Ground-Aligned Tire Skid Marks ----------
const MAX_DUST = 140;
const dustInst = new T.InstancedMesh(
  new T.PlaneGeometry(0.95, 0.95),
  new T.MeshLambertMaterial({
    map: dustTex,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
  }),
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
const dummyObj = new T.Object3D();
for (let i = 0; i < MAX_DUST; i++) {
  dummyObj.position.set(0, -999, 0);
  dummyObj.scale.set(0, 0, 0);
  dummyObj.updateMatrix();
  dustInst.setMatrixAt(i, dummyObj.matrix);
}
dustInst.instanceMatrix.needsUpdate = true;

function spawnDust(x, y, z, vx, vy, vz, size = 1, life = 0.72) {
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
const skidGeo = new T.PlaneGeometry(0.24, 0.9);
skidGeo.rotateX(-PI / 2);
const skidInst = new T.InstancedMesh(
  skidGeo,
  new T.MeshBasicMaterial({
    map: skidTex,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
  }),
  MAX_SKIDS
);
skidInst.frustumCulled = false;
scene.add(skidInst);
let skidCursor = 0;
let skidDistAcc = 0;
for (let i = 0; i < MAX_SKIDS; i++) {
  dummyObj.position.set(0, -999, 0);
  dummyObj.scale.set(0, 0, 0);
  dummyObj.updateMatrix();
  skidInst.setMatrixAt(i, dummyObj.matrix);
}
skidInst.instanceMatrix.needsUpdate = true;

const skidUp = V(0, 1, 0);
const skidNorm = V();
const skidFwd = V();
const skidRight = V();
const skidMat4 = new T.Matrix4();

function spawnSkid(x, y, z, yaw) {
  const surf = sampleSurface(x, z);
  skidNorm.set(surf.nx, surf.ny, surf.nz).normalize();
  skidFwd.set(-sin(yaw), 0, -cos(yaw));
  skidRight.crossVectors(skidFwd, skidNorm).normalize();
  skidFwd.crossVectors(skidNorm, skidRight).normalize();
  skidMat4.makeBasis(skidRight, skidNorm, skidFwd);
  dummyObj.position.set(x, surf.y + 0.035, z);
  dummyObj.quaternion.setFromRotationMatrix(skidMat4);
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
    d.vy -= 1.05 * dt;
    const t = d.age / d.life;
    const sc = d.size * (0.55 + t * 1.65) * (1 - t * t);
    dummyObj.position.set(d.x, d.y, d.z);
    dummyObj.quaternion.copy(cam.quaternion);
    dummyObj.scale.set(sc, sc, sc);
    dummyObj.updateMatrix();
    dustInst.setMatrixAt(i, dummyObj.matrix);
  }
  if (dirty) dustInst.instanceMatrix.needsUpdate = true;
}

// ---------- Game State, Modes, Controls & Auto-Fading Hint ----------
const sound = new SoundEngine();
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let mode = 'home';
let gameKind = 'solo';
let pack = [];
let keys = {};
let jumpQueued = [false, false];
let camMode = CAP_CAM;
let elapsed = 0;
let count = 0;
let clock = 0;
let bestTime = 0;
const learnedSet = new Set();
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
  const dpr = CAP_MODE ? 1 : min(window.devicePixelRatio || 1, 1.5);
  renderer.setPixelRatio(dpr);
  renderer.setSize(w, h);
  postTarget.setSize(
    max(1, floor(renderer.domElement.width / (split ? 2 : 1))),
    max(1, renderer.domElement.height)
  );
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
    'Full manual control — the bike starts stopped at the summit.<br><br>' +
    '<strong>W / ↑</strong> Pedal &nbsp;·&nbsp; <strong>S / ↓</strong> Brake (steer to drift)<br>' +
    '<strong>A / D</strong> or <strong>← / →</strong> Steer &nbsp;·&nbsp; <strong>Space</strong> Jump (hold mid-air to flip)<br>' +
    '<strong>Shift</strong> Manual / Wheelie &nbsp;·&nbsp; <strong>C</strong> Camera &nbsp;·&nbsp; <strong>R</strong> Respawn'
  );
}

function placeRiderAt(p, sPos, latPos = 0) {
  const { wx, wz } = trailToWorld(sPos, latPos);
  const surf = sampleSurface(wx, wz);
  p.wx = wx;
  p.wy = surf.y;
  p.wz = wz;
  p.s = surf.s;
  p.lat = surf.lat;
  p.yaw = trailYaw(sPos);
  p.pitch = 0;
  p.roll = 0;
  p.v = p.vx = p.vy = p.vz = 0;
  p.air = 0;
  p.surface = surf.surface;
  p.onBridge = surf.onBridge;
  const fx = -sin(p.yaw);
  const fz = -cos(p.yaw);
  if (p.slot < 2) {
    camPos[p.slot].set(p.wx - fx * 6.2, max(p.wy + 3.25, terrainYFromTrail(p.s - 5, p.lat) + 1.5), p.wz - fz * 6.2);
    camLook[p.slot].set(p.wx + fx * 12, p.wy + 1.0, p.wz + fz * 12);
  }
}

function startGame(kind = 'solo') {
  gameKind = kind;
  const total = kind === 'solo' ? 1 : kind === 'duo' ? 2 : 4;
  pack = Array.from({ length: total }, (_, i) => createRider(i, total, kind === 'race' && i > 0));
  if (CAP_MODE && CAP_S > 0 && kind === 'solo') placeRiderAt(pack[0], CAP_S, 0);
  elapsed = 0;
  count = kind === 'solo' ? 0 : 3;
  ridingTime = 0;
  learnedSet.clear();
  learnedDone = false;
  $('hint').classList.remove('learned');
  $('hint').hidden = kind === 'duo';

  for (const cf of checkpointFlags) {
    cf.mat.color.setHex(0xc4412d);
  }
  for (let i = 0; i < MAX_SKIDS; i++) {
    dummyObj.position.set(0, -999, 0);
    dummyObj.scale.set(0, 0, 0);
    dummyObj.updateMatrix();
    skidInst.setMatrixAt(i, dummyObj.matrix);
  }
  skidInst.instanceMatrix.needsUpdate = true;

  pack.forEach((p, i) => {
    const fx = -sin(p.yaw);
    const fz = -cos(p.yaw);
    if (i < 2) {
      camPos[i].set(p.wx - fx * 6.3, p.wy + 3.15, p.wz - fz * 6.3);
      camLook[i].set(p.wx + fx * 12, p.wy + 1.0, p.wz + fz * 12);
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
      if (ev.hit > 2.4) {
        const count = min(12, floor(ev.hit * 1.15));
        for (let k = 0; k < count; k++) {
          spawnDust(
            p.wx + (rand() - 0.5) * 0.75,
            p.wy + 0.18,
            p.wz + (rand() - 0.5) * 0.75,
            (rand() - 0.5) * 2.8,
            0.7 + rand() * 1.8,
            (rand() - 0.5) * 2.8,
            0.95 + rand() * 0.65,
            0.6 + rand() * 0.35
          );
        }
      }
    } else if (ev.type === 'bump' && isPrimary) sound.bump();
    else if (ev.type === 'crash') {
      if (isPrimary) sound.crash();
      for (let k = 0; k < 20; k++) {
        spawnDust(
          p.wx + (rand() - 0.5) * 1.1,
          p.wy + 0.35,
          p.wz + (rand() - 0.5) * 1.1,
          (rand() - 0.5) * 5.2,
          1.2 + rand() * 3.0,
          (rand() - 0.5) * 5.2,
          1.25 + rand() * 0.9,
          0.9 + rand() * 0.45
        );
      }
    } else if (ev.type === 'trick' && isPrimary) sound.trick();
    else if (ev.type === 'checkpoint') {
      if (isPrimary) sound.checkpoint();
      const gate = checkpointFlags.find(cf => cf.index === ev.index - 1);
      if (gate) gate.mat.color.setHex(0xd2a83c);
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

    if (p.air <= 0 && !p.crashed && p.v > 2.5) {
      const fx = -sin(p.yaw);
      const fz = -cos(p.yaw);
      const backX = p.wx - fx * 0.6;
      const backZ = p.wz - fz * 0.6;
      if (p.drifting || (p.braking && p.v > 7.2)) {
        skidDistAcc += p.v * dt;
        if (skidDistAcc > 0.42) {
          skidDistAcc = 0;
          spawnSkid(backX, p.wy, backZ, p.yaw);
        }
        if (rand() < 0.78) {
          spawnDust(
            backX + (rand() - 0.5) * 0.3,
            p.wy + 0.16,
            backZ + (rand() - 0.5) * 0.3,
            -p.vx * 0.16 + (rand() - 0.5) * 1.3,
            0.5 + rand() * 1.1,
            -p.vz * 0.16 + (rand() - 0.5) * 1.3,
            0.85 + rand() * 0.55,
            0.6 + rand() * 0.3
          );
        }
      } else if (p.surface === 'dirt' && p.v > 13 && rand() < 0.28) {
        spawnDust(
          backX + (rand() - 0.5) * 0.24,
          p.wy + 0.12,
          backZ + (rand() - 0.5) * 0.24,
          -p.vx * 0.1 + (rand() - 0.5) * 0.8,
          0.35 + rand() * 0.65,
          -p.vz * 0.1 + (rand() - 0.5) * 0.8,
          0.52 + rand() * 0.35,
          0.48 + rand() * 0.22
        );
      }
    }

    if (p.finished && winner < 0) winner = i;
  }

  // Soft lateral separation in multi-rider modes.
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

  cockpit.visible = usePOV;
  if (isMenu) {
    const drift = reducedMotion.matches ? 0 : sin(clock * 0.26);
    cam.fov = cam.aspect < 0.85 ? 62 : 50;
    cam.position.set(-2.75 + drift * 0.25, 2.22, 3.25);
    cam.lookAt(0.18, 0.96, -4.2);
  } else if (usePOV) {
    cam.fov = 72 + clamp(r.v * 0.34, 0, 12);
    const fx = -sin(r.yaw);
    const fz = -cos(r.yaw);
    const rx = cos(r.yaw);
    const rz = -sin(r.yaw);
    const eyeY = r.wy + 1.56 + r.suspRear * 0.65;
    cam.position.set(r.wx - fx * 0.05, eyeY, r.wz - fz * 0.05);
    cam.lookAt(
      r.wx + fx * 12 + rx * r.steerAngle * 2.2,
      eyeY + Math.tan(r.pitch) * 12 - 1.38,
      r.wz + fz * 12 + rz * r.steerAngle * 2.2
    );
    if (!reducedMotion.matches) cam.rotation.z += r.roll * 0.3;
    cockpit.position.copy(cam.position);
    cockpit.quaternion.copy(cam.quaternion);
    cockpitSteer.rotation.y = r.steerAngle * 0.72;
    cockpitSteer.position.y = -1.28 + r.suspFront * 0.45;
    cockpitWheel.rotation.x = -r.wheelAngle;
  } else {
    const low = camMode === 2 && !split;
    const fx = -sin(r.yaw);
    const fz = -cos(r.yaw);
    const backDist = (low ? 4.35 : 6.0) + sm((r.v - 10) / 22) * 1.35 + sm(r.air * 0.3) * 0.8;
    const height = (low ? 2.1 : 3.2) + sm(r.air * 0.25) * 0.5;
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
      desiredPos.set(
        r.wx - fx * 6.8 + cos(clock) * 1.2,
        r.wy + 3.6,
        r.wz - fz * 6.8 + sin(clock) * 1.2
      );
      desiredLook.set(r.wx, r.wy + 0.6, r.wz);
    }
    const follow = 1 - exp(-dt * 9.5);
    const lookFollow = 1 - exp(-dt * 12);
    camPos[viewIdx].lerp(desiredPos, follow);
    camLook[viewIdx].lerp(desiredLook, lookFollow);
    cam.fov = (split ? 64 : low ? 66 : 60) + clamp(r.v * 0.4, 0, 18);
    cam.position.copy(camPos[viewIdx]);
    cam.lookAt(camLook[viewIdx]);
    if (!reducedMotion.matches && !r.crashed) {
      cam.rotation.z += r.roll * 0.14;
    }
  }
  cam.updateProjectionMatrix();

  sky.position.copy(cam.position);
  sky.rotation.y = -0.105 + 0.00017 * r.s;
  sun.target.position.set(r.wx, r.wy, r.wz);
  sun.position.copy(sun.target.position).add(V(-28, 26, -14));

  breeze.value = clock;
  for (const ch of terrainChunks) {
    ch.mesh.visible = ch.midS > r.s - 95 && ch.midS < r.s + 380;
  }
  for (const gp of grassPatches) {
    gp.mesh.visible = gp.midS > r.s - 28 && gp.midS < r.s + 72;
  }

  const rush = isMenu || reducedMotion.matches ? 0 : sm((r.v - 11) / 24) * 0.72 + abs(r.driftSlip) * 0.42;
  const w = window.innerWidth;
  const h = window.innerHeight;
  if (split) {
    renderer.setViewport(viewIdx * (w / 2), 0, w / 2, h);
    renderer.setScissor(viewIdx * (w / 2), 0, w / 2, h);
    renderer.setScissorTest(true);
    renderer.render(scene, cam);
  } else {
    renderer.setScissorTest(false);
    renderer.setViewport(0, 0, w, h);
    if (rush < 0.01 && abs(r.driftSlip) < 0.02) {
      renderer.render(scene, cam);
    } else {
      fxUniforms.rush.value = rush;
      fxUniforms.slide.value = r.driftSlip;
      fxUniforms.bars.value = usePOV ? 1 : 0;
      renderer.setRenderTarget(postTarget);
      renderer.render(scene, cam);
      renderer.setRenderTarget(null);
      renderer.autoClear = false;
      renderer.render(postScene, orthoCam);
      renderer.autoClear = true;
    }
  }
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
  if (k === 'f' && !$('fullscreen').hidden) {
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

// Optional inspection helper ONLY active when ?cap=1 is passed.
if (CAP_MODE) {
  window.__skybreakTest = {
    teleport(s, lat = 0) {
      if (!pack[0]) return;
      placeRiderAt(pack[0], s, lat);
    },
    setCam(m) {
      camMode = clamp(m, 0, 2);
    },
    getState() {
      const p = pack[0];
      return { mode, camMode, s: p?.s ?? 0, v: p?.v ?? 0, surface: p?.surface ?? '' };
    },
  };
}

// ---------- Main Loop ----------
showState('home');
let lastTime = performance.now();
function scheduleNext() {
  if (CAP_MODE) setTimeout(() => requestAnimationFrame(loop), 160);
  else requestAnimationFrame(loop);
}
function loop(now) {
  const dt = min(0.05, max(0.001, (now - lastTime) * 0.001));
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
  scheduleNext();
}
scheduleNext();
