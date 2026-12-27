import * as T from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  ARC_R,
  COURSE_LEN,
  ROCKS,
  SHRUBS,
  SPECTATORS,
  THETA_0,
  VALLEY_Y,
  baseY,
  clamp,
  mix,
  pathHalfWidth,
  pathOffset,
  pathYaw,
  ridgeHalfWidth,
  ridgeRadius,
  sampleSurface,
  sm,
  terrainYFromTrail,
  trailPos,
  trailToWorld,
  trailYaw,
} from './course.mjs';
import { aiControl, createRider, respawnRider, stepRider } from './physics.mjs';
import { SoundEngine } from './audio.mjs';

const $ = id => document.getElementById(id);
const { sin, cos, abs, min, max, PI, exp, sqrt, floor, atan2 } = Math;
const TAU = PI * 2;
const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const C = hex => new T.Color(hex);

// Optional capture flags (inactive for normal players).
const urlParams = new URLSearchParams(location.search);
const CAP_MODE = urlParams.has('cap');
const CAP_S = CAP_MODE ? clamp(Number(urlParams.get('s')) || 0, 0, COURSE_LEN - 25) : 0;
const CAP_CAM = CAP_MODE && urlParams.has('cam') ? clamp(Number(urlParams.get('cam')) || 0, 0, 1) : 0;
const CAP_SPEED = CAP_MODE && urlParams.has('speed') ? clamp(Number(urlParams.get('speed')) || 0, 0, 35) : 0;
const FORCE_TOUCH = urlParams.has('touch');
if (FORCE_TOUCH) document.body.classList.add('force-touch');

let seed = 3141;
function rand() {
  seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
  return (seed >>> 0) / 4294967296;
}

// ---------- Renderer, Bright Sunny Sky Dome & Atmospheric Haze ----------
const canvas = $('world');
const renderer = new T.WebGLRenderer({
  canvas,
  antialias: true,
  alpha: false,
  powerPreference: 'high-performance',
});
renderer.toneMapping = T.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.outputColorSpace = T.SRGBColorSpace;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = T.PCFSoftShadowMap;

const scene = new T.Scene();
scene.background = C(0x90bcd9);
scene.fog = new T.FogExp2(0xb6d0e0, 0.00044);

const cam = new T.PerspectiveCamera(68, 1, 0.08, 6800);

// Warm afternoon directional sun casting long shadows across the exposed ridge.
const sun = new T.DirectionalLight(0xfff0d1, 2.45);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
Object.assign(sun.shadow.camera, {
  left: -24,
  right: 24,
  top: 24,
  bottom: -24,
  near: 1,
  far: 115,
});
sun.shadow.normalBias = 0.025;
sun.shadow.bias = -0.00025;

const hemi = new T.HemisphereLight(0xc2e5ff, 0x738544, 1.56);
scene.add(hemi, sun, sun.target);

// Procedural luminous sunny sky dome with soft horizon clouds (zero external skyscraper bitmap).
const sky = new T.Mesh(
  new T.SphereGeometry(5600, 32, 20),
  new T.ShaderMaterial({
    side: T.BackSide,
    depthWrite: false,
    fog: false,
    vertexShader:
      'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      varying vec3 vDir;
      float hash(vec2 p){ return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
      float noise(vec2 p){
        vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
        return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x),
                   mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
      }
      void main() {
        vec3 d = normalize(vDir);
        float h = clamp(d.y, 0.0, 1.0);
        vec3 zenith = vec3(0.24, 0.56, 0.85);
        vec3 midSky = vec3(0.49, 0.74, 0.91);
        vec3 horizon = vec3(0.71, 0.82, 0.88);
        vec3 col = mix(horizon, midSky, smoothstep(0.0, 0.22, h));
        col = mix(col, zenith, smoothstep(0.18, 0.78, h));
        // Soft sunlit cumulus clouds drifting along upper horizon band.
        if (d.y > 0.015) {
          vec2 cuv = d.xz / (d.y + 0.19) * 1.55;
          float c = noise(cuv) * 0.55 + noise(cuv * 2.4 + 4.1) * 0.3 + noise(cuv * 5.0) * 0.15;
          float puff = smoothstep(0.55, 0.79, c) * smoothstep(0.015, 0.16, d.y) * (1.0 - smoothstep(0.45, 0.88, d.y));
          col = mix(col, vec3(0.97, 0.97, 0.94), puff * 0.68);
        }
        // Subtle warm solar glow.
        float sunGlow = pow(max(0.0, dot(d, normalize(vec3(-0.65, 0.42, -0.55)))), 18.0);
        col += vec3(0.95, 0.84, 0.62) * sunGlow * 0.32;
        if (d.y < 0.0) {
          col = mix(horizon, vec3(0.68, 0.79, 0.85), smoothstep(0.0, -0.3, d.y));
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
  })
);
sky.renderOrder = -10;
scene.add(sky);

// 8-tap jittered radial speed-blur post-FX (keeps hands, bars, tire & center horizon razor sharp!).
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
          vec2 p = uv0 - vec2(0.5, 0.52);
          float dist = length(p);
          float edge = smoothstep(0.18, 0.65, dist);
          float cockpitMask = 1.0 - bars * (1.0 - smoothstep(0.15, 0.31, uv0.y));
          float strength = rush * edge * cockpitMask;
          vec2 flow = (p * vec2(0.145, 0.115) + vec2(0.048 * slide, 0.0)) * strength;
          vec3 col = texture2D(frame, uv0).rgb;
          if (strength > 0.006) {
            float offset = fract(dot(gl_FragCoord.xy, vec2(0.754877, 0.56984)));
            for (int i = 0; i < 8; i++) {
              col += texture2D(frame, uv0 + flow * ((float(i) + offset) * 0.125 - 0.5)).rgb;
            }
            col /= 9.0;
          }
          gl_FragColor = vec4(col, 1.0);
          #include <colorspace_fragment>
        }
      `,
    })
  )
);

// ---------- Shared Material & Geometry Helpers ----------
const stdMat = (color, metalness = 0, roughness = 0.78) =>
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
  o.scale.y = max(0.001, len);
  o.quaternion.setFromUnitVectors(V(0, 1, 0), dir.normalize());
  return o;
}

function wire(g, m, pts, r, cast = false) {
  return addMesh(
    g,
    new T.TubeGeometry(new T.CatmullRomCurve3(pts.map(p => V(p[0], p[1], p[2]))), 22, r, 7, false),
    m,
    [0, 0, 0],
    cast,
    true
  );
}

function safeMerge(geos) {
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

// Organic 7-octave turf/soil/limestone micro-detail texture with fine grass blade grain.
const gritTex = makeTexture(512, (ctx, n) => {
  const pix = ctx.createImageData(n, n);
  const fields = [4, 8, 16, 32, 64, 128, 256].map(k => [
    k,
    Float32Array.from({ length: k * k }, () => rand() - 0.5),
  ]);
  for (let i = 0; i < n * n; i++) {
    const x = i % n;
    const y = (i / n) | 0;
    let c = 216 + 64 * (rand() - 0.5);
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
      c += mix(mix(data[s0 + u], data[s0 + j], f), mix(data[s1 + u], data[s1 + j], f), l) * 32;
    }
    const v8 = clamp(Math.round(c), 0, 255);
    const idx = i * 4;
    pix.data[idx] = v8;
    pix.data[idx + 1] = v8;
    pix.data[idx + 2] = v8;
    pix.data[idx + 3] = 255;
  }
  ctx.putImageData(pix, 0, 0);
  // Subtle directional blade streaks so hills look velvety & lush past grass-blade fade.
  ctx.lineWidth = 1.2;
  for (let i = 0; i < 4200; i++) {
    const x = rand() * n;
    const y = rand() * n;
    const len = 3 + rand() * 8;
    ctx.strokeStyle = rand() < 0.45 ? 'rgba(32,38,24,0.22)' : 'rgba(255,255,235,0.26)';
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (rand() - 0.5) * 3.5, y - len);
    ctx.stroke();
  }
});

// Delicate painted European facade texture for instanced valley townhouses.
const facadeTex = makeTexture(
  128,
  (ctx, n) => {
    ctx.fillStyle = '#f3ecdf';
    ctx.fillRect(0, 0, n, n);
    for (let r = 0; r < 4; r++) {
      const y = 14 + r * 28;
      for (let c = 0; c < 4; c++) {
        const x = 12 + c * 29;
        ctx.fillStyle = rand() < 0.35 ? '#576068' : '#444d56';
        ctx.fillRect(x, y, 8, 11);
      }
    }
    ctx.fillStyle = 'rgba(138,124,102,0.14)';
    ctx.fillRect(0, n - 14, n, 14);
  },
  true
);

// Gothic limestone arch & lancet window texture for cathedrals & basilicas.
const cathedralTex = makeTexture(
  128,
  (ctx, n) => {
    ctx.fillStyle = '#e7dcc4';
    ctx.fillRect(0, 0, n, n);
    ctx.strokeStyle = 'rgba(110,98,78,0.28)';
    ctx.lineWidth = 2;
    for (let x = 0; x <= n; x += 16) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, n);
      ctx.stroke();
    }
    for (let r = 0; r < 3; r++) {
      const y = 18 + r * 36;
      for (let c = 0; c < 4; c++) {
        const x = 12 + c * 30;
        ctx.fillStyle = '#2d3740';
        ctx.fillRect(x, y + 8, 12, 20);
        ctx.beginPath();
        ctx.arc(x + 6, y + 8, 6, PI, 0);
        ctx.fill();
      }
    }
  },
  true
);

// Seamless repeating European meadow & farmland countryside tile (zero hard disk edges).
const valleyTex = makeTexture(
  512,
  (ctx, n) => {
    ctx.fillStyle = '#4c6b3b';
    ctx.fillRect(0, 0, n, n);
    const cols = ['#4c6b3b', '#5a7643', '#6c7c48', '#415c32', '#647442'];
    for (let i = 0; i < 95; i++) {
      const x = rand() * n;
      const y = rand() * n;
      const w = 44 + rand() * 110;
      const h = 38 + rand() * 96;
      const ang = (rand() - 0.5) * 0.45;
      const col = cols[floor(rand() * cols.length)];
      // Wrap across tile edges for seamless tiling.
      for (const ox of [-n, 0, n]) {
        for (const oy of [-n, 0, n]) {
          if (x + ox + w < 0 || x + ox - w > n || y + oy + h < 0 || y + oy - h > n) continue;
          ctx.save();
          ctx.translate(x + ox, y + oy);
          ctx.rotate(ang);
          ctx.fillStyle = col;
          ctx.fillRect(-w / 2, -h / 2, w, h);
          ctx.strokeStyle = 'rgba(42,60,30,0.28)';
          ctx.lineWidth = 2;
          ctx.strokeRect(-w / 2, -h / 2, w, h);
          ctx.restore();
        }
      }
    }
    ctx.strokeStyle = 'rgba(38,56,28,0.22)';
    ctx.lineWidth = 1.5;
    for (let i = 0; i < 160; i++) {
      const x = rand() * n;
      const y = rand() * n;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + (rand() - 0.5) * 34, y + (rand() - 0.5) * 28);
      ctx.stroke();
    }
  },
  true
);
valleyTex.wrapS = valleyTex.wrapT = T.RepeatWrapping;
valleyTex.repeat.set(10, 10);

// Alpha-feathered warm stone/cobble urban underlay beneath the 3D European houses.
const cityUnderlayTex = makeTexture(
  1024,
  (ctx, n) => {
    const half = n * 0.5;
    ctx.clearRect(0, 0, n, n);
    const baseGrad = ctx.createRadialGradient(half, half, n * 0.08, half, half, half);
    baseGrad.addColorStop(0.0, 'rgba(164,154,136,0.92)');
    baseGrad.addColorStop(0.48, 'rgba(164,154,136,0.82)');
    baseGrad.addColorStop(0.76, 'rgba(164,154,136,0.38)');
    baseGrad.addColorStop(1.0, 'rgba(164,154,136,0.0)');
    ctx.fillStyle = baseGrad;
    ctx.fillRect(0, 0, n, n);

    // Subtle cobbled courtyards & soft avenue lines with radial alpha falloff.
    for (let i = 0; i < 4200; i++) {
      const a = rand() * TAU;
      const f = Math.pow(rand(), 0.72);
      const rr = f * half * 0.92;
      const alpha = (1 - sm((f - 0.45) / 0.47)) * 0.34;
      if (alpha < 0.01) continue;
      const bx = half + cos(a) * rr;
      const by = half + sin(a) * rr;
      ctx.save();
      ctx.translate(bx, by);
      ctx.rotate(rand() * PI);
      ctx.fillStyle = rand() < 0.5 ? `rgba(128,118,102,${alpha.toFixed(3)})` : `rgba(210,200,182,${alpha.toFixed(3)})`;
      ctx.fillRect(-2.5, -1.8, 5 + rand() * 3, 3.5 + rand() * 2.5);
      ctx.restore();
    }
    ctx.lineWidth = 1.6;
    for (let k = 0; k < 22; k++) {
      const ang = (k * PI) / 22 + rand() * 0.14;
      const g = ctx.createLinearGradient(
        half - cos(ang) * half * 0.88,
        half - sin(ang) * half * 0.88,
        half + cos(ang) * half * 0.88,
        half + sin(ang) * half * 0.88
      );
      g.addColorStop(0.0, 'rgba(212,202,184,0.0)');
      g.addColorStop(0.28, 'rgba(212,202,184,0.3)');
      g.addColorStop(0.72, 'rgba(212,202,184,0.3)');
      g.addColorStop(1.0, 'rgba(212,202,184,0.0)');
      ctx.strokeStyle = g;
      ctx.beginPath();
      ctx.moveTo(half - cos(ang) * half * 0.88, half - sin(ang) * half * 0.88);
      ctx.lineTo(half + cos(ang) * half * 0.88, half + sin(ang) * half * 0.88);
      ctx.stroke();
    }
  },
  true
);
cityUnderlayTex.wrapS = cityUnderlayTex.wrapT = T.ClampToEdgeWrapping;

// Soft radial golden dust cloud sprite.
const dustTex = makeTexture(
  64,
  (ctx, n) => {
    const grad = ctx.createRadialGradient(n / 2, n / 2, 2, n / 2, n / 2, n / 2);
    grad.addColorStop(0, 'rgba(224, 198, 156, 0.88)');
    grad.addColorStop(0.5, 'rgba(202, 174, 132, 0.42)');
    grad.addColorStop(1, 'rgba(186, 158, 118, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, n, n);
  },
  true
);
dustTex.wrapS = dustTex.wrapT = T.ClampToEdgeWrapping;

// Feathered dirt tire skid track texture.
const skidTex = makeTexture(
  64,
  (ctx, n) => {
    ctx.clearRect(0, 0, n, n);
    const g = ctx.createLinearGradient(0, 0, 0, n);
    g.addColorStop(0, 'rgba(66,46,24,0)');
    g.addColorStop(0.2, 'rgba(66,46,24,0.62)');
    g.addColorStop(0.8, 'rgba(66,46,24,0.62)');
    g.addColorStop(1, 'rgba(66,46,24,0)');
    ctx.fillStyle = g;
    ctx.fillRect(16, 0, 32, n);
  },
  true
);
skidTex.wrapS = skidTex.wrapT = T.ClampToEdgeWrapping;

// ---------- Real 3D European Valley City (Seamless Floor + 11,000 Houses + 28 Slender Landmarks) ----------
{
  // Huge seamless circular countryside floor fading cleanly into sky horizon.
  const floorMesh = addMesh(
    scene,
    new T.CircleGeometry(6200, 64),
    new T.MeshLambertMaterial({ map: valleyTex }),
    [0, VALLEY_Y, 0],
    false,
    false
  );
  floorMesh.rotation.x = -PI / 2;

  // Alpha-feathered urban cobble/plaza underlay under the dense 3D houses.
  const cityFloor = addMesh(
    scene,
    new T.CircleGeometry(1450, 64),
    new T.MeshLambertMaterial({ map: cityUnderlayTex, transparent: true, depthWrite: false }),
    [0, VALLEY_Y + 0.35, 0],
    false,
    false
  );
  cityFloor.rotation.x = -PI / 2;

  // Exact inner/outer clearance radii along the curved ridge & far-side cliff wall.
  const thPlayStart = THETA_0 - 48 / ARC_R;
  const thPlaySpan = (COURSE_LEN + 138) / ARC_R;
  function cliffRadiiAt(ang) {
    const d = (((ang - thPlayStart) % TAU) + TAU) % TAU;
    if (d <= thPlaySpan) {
      const s = -48 + d * ARC_R;
      const rc = ridgeRadius(s);
      const hw = ridgeHalfWidth(s) + 18;
      return { innerMax: rc - hw, outerMin: rc + hw };
    }
    const rc = ARC_R - 10 + 24 * sin(ang * 5.0) + 14 * cos(ang * 11.0);
    return { innerMax: rc - 24, outerMin: rc + 225 };
  }

  // Compact pitched-roof European townhouses densely packed inside basin & across outer plain.
  const wallGeo = new T.BoxGeometry(1, 1, 1);
  wallGeo.translate(0, 0.5, 0);
  const roofGeo = new T.ConeGeometry(0.75, 0.58, 4);
  roofGeo.rotateY(PI / 4);
  roofGeo.scale(1.03, 1.0, 1.03);
  roofGeo.translate(0, 1.29, 0);

  const wallMat = new T.MeshLambertMaterial({ map: facadeTex });
  const roofMat = new T.MeshLambertMaterial({ color: 0xffffff });

  const HOUSE_COUNT = 11000;
  const wallsInst = new T.InstancedMesh(wallGeo, wallMat, HOUSE_COUNT);
  const roofsInst = new T.InstancedMesh(roofGeo, roofMat, HOUSE_COUNT);
  const dummy = new T.Object3D();
  const roofPalette = [
    C(0xb0503b), // terracotta
    C(0x9a4332), // brick red
    C(0xc16948), // sunlit clay
    C(0x4b5562), // dark slate
    C(0x636e78), // weathered slate
    C(0x8a5841), // umber tile
    C(0xb96c4f), // warm sienna
  ];
  const wallPalette = [C(0xf5eee0), C(0xece2ce), C(0xe3d6be), C(0xdcd4c6), C(0xf2ead6)];

  let placed = 0;
  for (let i = 0; i < 5200 && placed < HOUSE_COUNT; i++) {
    const ang = rand() * TAU;
    const lim = cliffRadiiAt(ang);
    const maxSpan = max(10, lim.innerMax - 22);
    const r = 14 + sqrt(rand()) * maxSpan;
    if (r > lim.innerMax - 8) continue;
    dummy.position.set(r * cos(ang), VALLEY_Y, r * sin(ang));
    dummy.rotation.set(0, rand() * PI, 0);
    dummy.scale.set(10 + rand() * 10, 10 + rand() * 17, 11 + rand() * 12);
    dummy.updateMatrix();
    wallsInst.setMatrixAt(placed, dummy.matrix);
    wallsInst.setColorAt(placed, wallPalette[floor(rand() * wallPalette.length)]);
    roofsInst.setMatrixAt(placed, dummy.matrix);
    roofsInst.setColorAt(placed, roofPalette[floor(rand() * roofPalette.length)]);
    placed++;
  }
  while (placed < HOUSE_COUNT) {
    const ang = THETA_0 - 0.55 + rand() * 5.2;
    const lim = cliffRadiiAt(ang);
    const r = lim.outerMin + 12 + Math.pow(rand(), 1.38) * 960;
    dummy.position.set(r * cos(ang), VALLEY_Y, r * sin(ang));
    dummy.rotation.set(0, rand() * PI, 0);
    dummy.scale.set(10 + rand() * 10, 10 + rand() * 17, 11 + rand() * 12);
    dummy.updateMatrix();
    wallsInst.setMatrixAt(placed, dummy.matrix);
    wallsInst.setColorAt(placed, wallPalette[floor(rand() * wallPalette.length)]);
    roofsInst.setMatrixAt(placed, dummy.matrix);
    roofsInst.setColorAt(placed, roofPalette[floor(rand() * roofPalette.length)]);
    placed++;
  }
  wallsInst.count = placed;
  roofsInst.count = placed;
  scene.add(wallsInst, roofsInst);

  // Monumental Gothic Spire Cathedrals (slender limestone + dark-slate needle spires).
  const makeCathedralGeo = () => {
    const stone = [];
    const slate = [];
    const addBox = (arr, x, y, z, sx, sy, sz) => {
      const b = new T.BoxGeometry(sx, sy, sz);
      b.translate(x, y, z);
      arr.push(b);
    };
    const addSpire = (arr, x, y, z, r, h) => {
      const c = new T.ConeGeometry(r, h, 8);
      c.translate(x, y + h / 2, z);
      arr.push(c);
    };
    addBox(stone, 0, 0.25, 0, 0.34, 0.5, 0.72);
    addBox(stone, 0, 0.22, -0.05, 0.58, 0.44, 0.22);
    for (const s of [-1, 1]) {
      addBox(stone, s * 0.14, 0.38, 0.28, 0.12, 0.76, 0.12);
      addSpire(slate, s * 0.14, 0.76, 0.28, 0.08, 0.36);
    }
    addSpire(slate, 0, 0.48, -0.05, 0.09, 0.64);
    const nRoof = new T.ConeGeometry(0.24, 0.16, 4);
    nRoof.rotateY(PI / 4);
    nRoof.scale(1.0, 1.0, 2.2);
    nRoof.translate(0, 0.57, 0);
    slate.push(nRoof);
    return { stone: safeMerge(stone), slate: safeMerge(slate) };
  };

  // Graceful Verdigris-Green Copper-Domed Basilicas.
  const makeBasilicaGeo = () => {
    const stone = [];
    const dome = [];
    const base = new T.BoxGeometry(0.62, 0.34, 0.62);
    base.translate(0, 0.17, 0);
    stone.push(base);
    const drum = new T.CylinderGeometry(0.23, 0.25, 0.26, 16);
    drum.translate(0, 0.47, 0);
    stone.push(drum);
    const cupola = new T.SphereGeometry(0.235, 16, 12, 0, TAU, 0, PI * 0.56);
    cupola.scale(1, 1.25, 1);
    cupola.translate(0, 0.58, 0);
    dome.push(cupola);
    const lantern = new T.CylinderGeometry(0.045, 0.055, 0.13, 8);
    lantern.translate(0, 0.9, 0);
    stone.push(lantern);
    const fin = new T.ConeGeometry(0.042, 0.16, 8);
    fin.translate(0, 1.04, 0);
    dome.push(fin);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const t = new T.CylinderGeometry(0.042, 0.052, 0.55, 8);
        t.translate(sx * 0.25, 0.275, sz * 0.25);
        stone.push(t);
        const cap = new T.ConeGeometry(0.055, 0.17, 8);
        cap.translate(sx * 0.25, 0.635, sz * 0.25);
        dome.push(cap);
      }
    }
    return { stone: safeMerge(stone), dome: safeMerge(dome) };
  };

  const cathedralGeo = makeCathedralGeo();
  const basilicaGeo = makeBasilicaGeo();
  const cathStoneMat = new T.MeshLambertMaterial({ map: cathedralTex, color: 0xf4ebd6 });
  const cathSlateMat = new T.MeshLambertMaterial({ color: 0x3b4852 });
  const domeVerdigrisMat = new T.MeshLambertMaterial({ color: 0x679483 });

  // 28 gracefully proportioned landmarks strictly spaced >= 115m apart & clear of cliff walls.
  const landmarks = [];
  const tryPlaceLandmark = (wx, wz, h, type) => {
    for (const other of landmarks) {
      if (Math.hypot(wx - other.wx, wz - other.wz) < 115) return false;
    }
    landmarks.push({ wx, wz, h, type });
    return true;
  };
  let insideLandmarks = 0;
  for (let attempt = 0; attempt < 900 && insideLandmarks < 10; attempt++) {
    const ang = rand() * TAU;
    const lim = cliffRadiiAt(ang);
    const maxR = lim.innerMax - 52;
    if (maxR < 55) continue;
    const r = 42 + sqrt(rand()) * (maxR - 42);
    const h = 98 + rand() * 34;
    if (tryPlaceLandmark(r * cos(ang), r * sin(ang), h, insideLandmarks % 3 === 0 ? 'basilica' : 'cathedral')) {
      insideLandmarks++;
    }
  }
  let outerLandmarks = 0;
  for (let attempt = 0; attempt < 1500 && outerLandmarks < 18; attempt++) {
    const ang = THETA_0 - 0.55 + rand() * 5.2;
    const lim = cliffRadiiAt(ang);
    const r = lim.outerMin + 60 + rand() * 660;
    const h = 104 + rand() * 42;
    if (tryPlaceLandmark(r * cos(ang), r * sin(ang), h, outerLandmarks % 3 === 0 ? 'basilica' : 'cathedral')) {
      outerLandmarks++;
    }
  }

  const caths = landmarks.filter(l => l.type === 'cathedral');
  const basis = landmarks.filter(l => l.type === 'basilica');

  const csInst = new T.InstancedMesh(cathedralGeo.stone, cathStoneMat, caths.length);
  const clInst = new T.InstancedMesh(cathedralGeo.slate, cathSlateMat, caths.length);
  caths.forEach((l, i) => {
    dummy.position.set(l.wx, VALLEY_Y, l.wz);
    dummy.rotation.set(0, rand() * TAU, 0);
    dummy.scale.set(l.h * 0.44, l.h, l.h * 0.44);
    dummy.updateMatrix();
    csInst.setMatrixAt(i, dummy.matrix);
    clInst.setMatrixAt(i, dummy.matrix);
  });
  scene.add(csInst, clInst);

  const bsInst = new T.InstancedMesh(basilicaGeo.stone, cathStoneMat, basis.length);
  const bdInst = new T.InstancedMesh(basilicaGeo.dome, domeVerdigrisMat, basis.length);
  basis.forEach((l, i) => {
    dummy.position.set(l.wx, VALLEY_Y, l.wz);
    dummy.rotation.set(0, rand() * TAU, 0);
    dummy.scale.set(l.h * 0.5, l.h * 0.94, l.h * 0.5);
    dummy.updateMatrix();
    bsInst.setMatrixAt(i, dummy.matrix);
    bdInst.setMatrixAt(i, dummy.matrix);
  });
  scene.add(bsInst, bdInst);
}

// ---------- High-Res Curved Grassy Ridge + Striated Limestone Cliff Amphitheater ----------
const terrainMat = new T.MeshStandardMaterial({
  map: gritTex,
  vertexColors: true,
  roughness: 0.96,
  metalness: 0.0,
  bumpMap: gritTex,
  bumpScale: 0.06,
  side: T.DoubleSide,
});

const CLIFF_D = [16.0, 10.5, 6.2, 3.2, 1.4, 0.35];
const RIDGE_U = [
  -1.0, -0.985, -0.94, -0.87, -0.78, -0.68, -0.58, -0.48, -0.38, -0.29, -0.21, -0.14, -0.08, -0.03,
  0, 0.03, 0.08, 0.14, 0.21, 0.29, 0.38, 0.48, 0.58, 0.68, 0.78, 0.87, 0.94, 0.985, 1.0,
];

const cGrassDeep = C(0x285610);
const cGrassMid = C(0x4e8619);
const cGrassSun = C(0x90ba2e);
const cGrassLip = C(0xb2cc42);
const cDirt = C(0xb28c53);
const cRut = C(0x7c5a2c);
const cDust = C(0xd2b47c);
const cCliffTan = C(0xdcd0b6);
const cCliffOchre = C(0xb9a88b);
const cCliffDark = C(0x7b7263);
const tmpCol = new T.Color();
const tmpCol2 = new T.Color();

// Single seamless continuous ridge + cliff amphitheater mesh (zero chunk seams, 1 draw call).
{
  const sStart = -48;
  const sEnd = COURSE_LEN + 90;
  const STEP_S = 2.0;
  const rows = Math.round((sEnd - sStart) / STEP_S);
  const cols = CLIFF_D.length * 2 + RIDGE_U.length;
  const pos = [];
  const col = [];
  const uvs = [];
  const idx = [];

  for (let i = 0; i <= rows; i++) {
    const s = sStart + (i / rows) * (sEnd - sStart);
    const rhw = ridgeHalfWidth(s);
    const pOff = pathOffset(s);
    const phw = pathHalfWidth(s);
    const tp = trailPos(s);

    const lats = [];
    for (let k = 0; k < CLIFF_D.length; k++) lats.push(-(rhw + CLIFF_D[k]));
    for (let k = 0; k < RIDGE_U.length; k++) lats.push(rhw * RIDGE_U[k]);
    for (let k = CLIFF_D.length - 1; k >= 0; k--) lats.push(rhw + CLIFF_D[k]);

    for (let j = 0; j < cols; j++) {
      const lat = lats[j];
      const w = trailToWorld(s, lat);
      let wx = w.wx;
      let wz = w.wz;
      const y = terrainYFromTrail(s, lat);
      const drop = max(0, abs(lat) - rhw);

      // Gentle radial limestone cliff ribs ONLY on the plunging vertical face (no upward spikes).
      if (drop > 0.8 && y > VALLEY_Y + 4 && abs(lat) > 0.5) {
        const crag =
          Math.sign(lat) *
          min(2.6, (drop - 0.8) * 0.22) *
          (0.6 * sin(s * 0.34 + y * 0.025) + 0.4 * cos(s * 0.82));
        const rx = (w.wx - tp.wx) / lat;
        const rz = (w.wz - tp.wz) / lat;
        wx += rx * crag;
        wz += rz * crag;
      }

      pos.push(wx, y, wz);
      uvs.push(lat * 0.28, s * 0.28);

      // Rich emerald-to-lime sunlit alpine meadow grass (deterministic, zero noise sparkles).
      const gNoise = clamp(
        0.5 +
          0.22 * sin(s * 0.14 + lat * 0.3) +
          0.2 * cos(lat * 0.58 - s * 0.09) +
          0.04 * sin(s * 1.7 + lat * 2.1),
        0,
        1
      );
      tmpCol.copy(cGrassDeep).lerp(cGrassMid, clamp(gNoise * 1.15, 0, 1));
      tmpCol.lerp(cGrassSun, sm((gNoise - 0.36) / 0.56) * 0.82);
      const lip = sm(1 - abs(abs(lat) - (rhw - 0.6)) / 1.4);
      tmpCol.lerp(cGrassLip, lip * 0.3);

      // Razor-narrow organic sandy-ochre dirt singletrack (wider on carved corners).
      const dPath = abs(lat - pOff);
      const edgeN = 0.14 * sin(s * 0.52 + lat * 1.6) + 0.08 * cos(s * 1.2);
      const dirtAmt = 1 - sm((dPath - (phw - 0.16 + edgeN * 0.24)) / 0.38);
      if (dirtAmt > 0.001) {
        const rut = Math.exp(-Math.pow((dPath - phw * 0.45) / 0.16, 2));
        const dustCrown = Math.exp(-Math.pow(dPath / 0.16, 2));
        tmpCol2
          .copy(cDirt)
          .lerp(cDust, dustCrown * 0.46)
          .lerp(cRut, rut * 0.42);
        tmpCol.lerp(tmpCol2, dirtAmt);
      }

      // Crisp grass lip at ±rhw transitioning immediately into 100% warm striated limestone!
      const cliffAmt = sm((abs(lat) - (rhw + 0.02)) / 0.28);
      if (cliffAmt > 0.001) {
        const vRib = clamp(
          0.5 + 0.24 * sin(s * 0.21) + 0.2 * sin(s * 0.61 + 1.3) + 0.16 * cos(s * 1.28 + y * 0.028),
          0,
          1
        );
        const hBand = 0.5 + 0.5 * sin(y * 0.14 + s * 0.045);
        tmpCol2
          .copy(cCliffDark)
          .lerp(cCliffOchre, clamp(hBand * 0.6 + 0.4 * vRib, 0, 1))
          .lerp(cCliffTan, clamp(vRib * 0.86 + 0.14 * hBand, 0, 1));
        tmpCol.lerp(tmpCol2, cliffAmt);
      }

      col.push(tmpCol.r, tmpCol.g, tmpCol.b);
      if (i > 0 && j > 0) {
        const k = i * cols + j;
        idx.push(k - cols - 1, k - cols, k, k - cols - 1, k, k - 1);
      }
    }
  }

  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  addMesh(scene, g, terrainMat, [0, 0, 0], false, true);
}

// Grand far-side curved limestone cliff amphitheater wall closing the ~360° basin seamlessly!
{
  const segs = 120;
  const thStart = THETA_0 + (COURSE_LEN + 90) / ARC_R;
  const thEnd = THETA_0 - 48 / ARC_R + TAU;
  const startY = baseY(-48);
  const endY = baseY(COURSE_LEN + 90);
  const pos = [];
  const col = [];
  const uvs = [];
  const idx = [];
  const rows = 5;
  for (let i = 0; i <= segs; i++) {
    const f = i / segs;
    const th = mix(thStart, thEnd, f);
    const rBase = ARC_R - 10 + 24 * sin(th * 5.0) + 14 * cos(th * 11.0);
    const topY = mix(endY, startY, f) + sin(f * PI) * (-18 + 20 * sin(th * 4.0) + 10 * cos(th * 9.0));
    const sEquiv = th * ARC_R;
    for (let j = 0; j < rows; j++) {
      const rr = [rBase - 12, rBase, rBase + 16, rBase + 85, rBase + 220][j];
      const yy = [VALLEY_Y, topY, topY + 10, topY + 5, VALLEY_Y][j];
      pos.push(rr * cos(th), yy, rr * sin(th));
      uvs.push(rr * 0.03, th * 24);
      if (j <= 1) {
        const vRib = clamp(
          0.5 +
            0.24 * sin(sEquiv * 0.21) +
            0.2 * sin(sEquiv * 0.61 + 1.3) +
            0.16 * cos(sEquiv * 1.28 + yy * 0.028),
          0,
          1
        );
        const hBand = 0.5 + 0.5 * sin(yy * 0.14 + sEquiv * 0.045);
        tmpCol
          .copy(cCliffDark)
          .lerp(cCliffOchre, clamp(hBand * 0.6 + 0.4 * vRib, 0, 1))
          .lerp(cCliffTan, clamp(vRib * 0.86 + 0.14 * hBand, 0, 1));
      } else {
        tmpCol.copy(cGrassDeep).lerp(cGrassMid, 0.68).lerp(cGrassSun, j === 2 ? 0.52 : 0.16);
      }
      col.push(tmpCol.r, tmpCol.g, tmpCol.b);
      if (i > 0 && j > 0) {
        const k = i * rows + j;
        idx.push(k - rows - 1, k - rows, k, k - rows - 1, k, k - 1);
      }
    }
  }
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new T.Float32BufferAttribute(col, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  addMesh(scene, g, terrainMat, [0, 0, 0], false, false);
}

// ---------- Dense Silky Waving Grass Blades (Excluding Narrow Dirt Singletrack & Cliff Lips!) ----------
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
      float gust = sin(breeze * 2.1 + root.x * 1.1 + root.z * 0.85) + 0.35 * sin(root.z * 2.7 - breeze * 2.9);
      transformed.x += position.y * position.y * 0.12 * gust;
      transformed.y *= 1.0 - smoothstep(52.0, 92.0, distance(cameraPosition, root));`
    );
  sh.fragmentShader = sh.fragmentShader.replace(
    '#include <normal_fragment_begin>',
    '#include <normal_fragment_begin>\nnormal *= faceDirection;'
  );
};

function makeGrassTuft(withSpeck) {
  const P = [];
  const K = [];
  const F = [];
  for (let i = 0; i < 18; i++) {
    const a = rand() * TAU;
    const b = rand() * TAU;
    const q = P.length / 3;
    const r = 0.28 * sqrt(rand());
    const h = 0.32 + 0.42 * rand();
    const w = 0.0065 + 0.0065 * rand();
    const shade = 0.7 + 0.42 * rand();
    for (const [t, k] of [
      [0, -1],
      [0, 1],
      [0.58, -0.62],
      [0.58, 0.62],
      [1, 0],
    ]) {
      const l = r + 0.11 * t * t;
      P.push(l * cos(a) + w * k * cos(b), h * t - 0.08, l * sin(a) + w * k * sin(b));
      const f = (0.3 + 0.98 * t) * shade;
      K.push(f * (0.74 + 0.34 * t), f * 1.12, f * (0.32 + 0.36 * t));
    }
    F.push(q, q + 1, q + 2, q + 1, q + 3, q + 2, q + 2, q + 3, q + 4);
  }
  if (withSpeck) {
    for (let n = 0; n < 2; n++) {
      const x = rand() * 0.32 - 0.16;
      const z = rand() * 0.32 - 0.16;
      const y = 0.56 + rand() * 0.28;
      const q = P.length / 3;
      P.push(x - 0.018, y, z, x + 0.018, y, z, x, y + 0.036, z);
      K.push(1.0, 0.99, 0.94, 1.0, 0.99, 0.94, 1.0, 0.98, 0.9);
      F.push(q, q + 1, q + 2);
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
  const gA = C(0x4b851b);
  const gB = C(0xb4d23c);
  const PATCH_LEN = 32;
  for (let s0 = -16; s0 < COURSE_LEN + 48; s0 += PATCH_LEN) {
    const plainInst = new T.InstancedMesh(grassTufts[0], grassMat, 3400);
    const speckInst = new T.InstancedMesh(grassTufts[1], grassMat, 340);
    plainInst.count = 0;
    speckInst.count = 0;
    plainInst.receiveShadow = true;
    speckInst.receiveShadow = true;
    plainInst.frustumCulled = false;
    speckInst.frustumCulled = false;

    for (let i = 0; i < 3400; i++) {
      const s = s0 + rand() * PATCH_LEN;
      const rhw = ridgeHalfWidth(s);
      const pOff = pathOffset(s);
      const phw = pathHalfWidth(s);
      // Stay safely inside cliff lip so zero blades ever float off edge.
      const lat = (rand() - 0.5) * 2 * (rhw - 0.9);
      if (abs(lat - pOff) < phw + 0.04) continue;
      const { wx, wz } = trailToWorld(s, lat);
      const y = terrainYFromTrail(s, lat);
      const h = (0.3 + 0.34 * rand()) * (0.86 + 0.22 * sin(lat * 1.4 + s * 0.55));
      const target = rand() < 0.09 && speckInst.count < 340 ? speckInst : plainInst;
      if (target.count >= target.instanceMatrix.count) continue;
      dummy.position.set(wx, y, wz);
      dummy.rotation.set(0, rand() * TAU, 0);
      dummy.scale.set(1.0 + rand() * 0.42, h, 1.0 + rand() * 0.42);
      dummy.updateMatrix();
      target.setMatrixAt(target.count, dummy.matrix);
      target.setColorAt(target.count, tmpCol.copy(gA).lerp(gB, clamp(0.24 + 0.4 * rand() + 0.24 * sin(s * 0.18), 0, 1)));
      target.count++;
    }
    scene.add(plainInst, speckInst);
    grassPatches.push({ midS: s0 + PATCH_LEN * 0.5, mesh: plainInst });
    grassPatches.push({ midS: s0 + PATCH_LEN * 0.5, mesh: speckInst });
  }
}

// ---------- Clustered Bright-Lime Shrubs, Embedded Limestone Rocks & Fixed Cheering Spectators ----------
{
  const parts = [];
  for (const [ox, oy, oz, rr] of [
    [0, 0.2, 0, 0.78],
    [-0.48, 0.08, 0.18, 0.58],
    [0.46, 0.1, -0.2, 0.62],
  ]) {
    const b = new T.IcosahedronGeometry(rr, 1);
    b.translate(ox, oy, oz);
    parts.push(b);
  }
  const bushGeo = safeMerge(parts);
  const shrubInst = new T.InstancedMesh(bushGeo, new T.MeshLambertMaterial({ color: 0xffffff }), SHRUBS.length);
  const dummy = new T.Object3D();
  const sPal = [C(0x52961d), C(0x6db322), C(0x82c629), C(0x43801a)];
  SHRUBS.forEach((sh, i) => {
    dummy.position.set(sh.wx, sh.wy + sh.h * 0.08 - 0.18, sh.wz);
    dummy.rotation.set(0, sh.rot, 0);
    dummy.scale.set(sh.r * 1.1, sh.h, sh.r * 1.0);
    dummy.updateMatrix();
    shrubInst.setMatrixAt(i, dummy.matrix);
    shrubInst.setColorAt(i, sPal[i % sPal.length]);
  });
  shrubInst.castShadow = true;
  shrubInst.receiveShadow = true;
  scene.add(shrubInst);
}

{
  const rockGeo = new T.DodecahedronGeometry(1, 0);
  const rockMat = new T.MeshLambertMaterial({ color: 0xb1b0a8 });
  const rockInst = new T.InstancedMesh(rockGeo, rockMat, ROCKS.length);
  const dummy = new T.Object3D();
  ROCKS.forEach((rk, i) => {
    dummy.position.set(rk.wx, rk.wy - rk.h * 0.12, rk.wz);
    dummy.rotation.set(rand() * 0.35, rk.rot, rand() * 0.35);
    dummy.scale.set(rk.r, rk.h, rk.r * 0.82);
    dummy.updateMatrix();
    rockInst.setMatrixAt(i, dummy.matrix);
  });
  rockInst.receiveShadow = true;
  scene.add(rockInst);
}

// Clean blocky cheering spectators matching photo-1 & photo-2 (arms cleanly outside torso!).
const specArmGroups = [];
{
  const skinMat = stdMat(0xdca984, 0, 0.82);
  const pantsMat = stdMat(0x232d3b, 0, 0.88);
  for (const sp of SPECTATORS) {
    const g = grp();
    g.position.set(sp.wx, sp.wy - 0.06, sp.wz);
    g.rotation.y = sp.yaw;
    const jacketMat = stdMat(sp.color, 0, 0.85);
    // Distinct legs
    box(g, pantsMat, [-0.095, 0.44, 0], [0.14, 0.88, 0.2]);
    box(g, pantsMat, [0.095, 0.44, 0], [0.14, 0.88, 0.2]);
    // Torso jacket + head
    box(g, jacketMat, [0, 1.15, 0], [0.44, 0.62, 0.25]);
    box(g, skinMat, [0, 1.66, 0], [0.27, 0.29, 0.25]);
    for (const s of [-1, 1]) {
      const arm = grp(g);
      arm.position.set(s * 0.305, 1.4, 0);
      if (sp.cheering) {
        arm.rotation.z = s * -0.45; // raise cleanly outward above shoulder!
        box(arm, jacketMat, [0, 0.26, 0], [0.12, 0.54, 0.12]);
        box(arm, skinMat, [0, 0.56, 0], [0.11, 0.11, 0.11]);
        specArmGroups.push({ arm, phase: sp.phase + s * 0.6, side: s });
      } else {
        box(arm, jacketMat, [0, -0.24, 0], [0.12, 0.5, 0.12]);
      }
    }
  }
}

// ---------- Iconic 3D Checkered Finish Line Arch, Ground Strip & Fluttering Flags ----------
const finishFlags = [];
{
  const fS = COURSE_LEN;
  const fLat = pathOffset(fS);
  const fPos = trailToWorld(fS, fLat);
  const fY = terrainYFromTrail(fS, fLat);
  const fYaw = pathYaw(fS);

  const finishStripTex = makeTexture(
    512,
    (ctx, n) => {
      const cols = 16;
      const rows = 2;
      const cw = n / cols;
      const ch = n / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          ctx.fillStyle = (r + c) % 2 === 0 ? '#f7f7f2' : '#181c22';
          ctx.fillRect(c * cw, r * ch, cw + 1, ch + 1);
        }
      }
    },
    true
  );
  finishStripTex.wrapS = finishStripTex.wrapT = T.ClampToEdgeWrapping;

  const bannerCv = document.createElement('canvas');
  bannerCv.width = 1024;
  bannerCv.height = 192;
  {
    const ctx = bannerCv.getContext('2d');
    const w = bannerCv.width;
    const h = bannerCv.height;
    ctx.fillStyle = '#142230';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = '#ffb82e';
    ctx.fillRect(0, 0, w, 16);
    ctx.fillRect(0, h - 16, w, 16);
    const sq = 32;
    for (let y = 16; y < h - 16; y += sq) {
      const row = Math.floor((y - 16) / sq);
      for (let c = 0; c < 4; c++) {
        const isW = (row + c) % 2 === 0;
        ctx.fillStyle = isW ? '#f7f7f2' : '#181c22';
        ctx.fillRect(c * sq, y, sq, sq);
        ctx.fillRect(w - (c + 1) * sq, y, sq, sq);
      }
    }
    ctx.fillStyle = '#ffffff';
    ctx.font = '900 116px Impact, Arial Black, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('FINISH', w * 0.5, h * 0.54);
  }
  const finishBannerTex = new T.CanvasTexture(bannerCv);
  finishBannerTex.colorSpace = T.SRGBColorSpace;
  finishBannerTex.anisotropy = min(8, renderer.capabilities.getMaxAnisotropy());
  finishBannerTex.wrapS = finishBannerTex.wrapT = T.ClampToEdgeWrapping;

  const finGrp = grp();
  finGrp.position.set(fPos.wx, fY, fPos.wz);
  finGrp.rotation.y = fYaw;

  const pillarMat = stdMat(0x232d37, 0.35, 0.52);
  const trimGold = stdMat(0xf5a623, 0.35, 0.36);
  const stripMat = new T.MeshLambertMaterial({
    map: finishStripTex,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
  const bannerMat = new T.MeshLambertMaterial({ map: finishBannerTex });

  // Ground checkered finish line strip conformed flush to the terrain across the trail.
  const stripGeo = new T.PlaneGeometry(11.6, 2.2, 16, 2);
  stripGeo.rotateX(-PI / 2);
  const spAttr = stripGeo.attributes.position;
  for (let i = 0; i < spAttr.count; i++) {
    const lx = spAttr.getX(i);
    const lz = spAttr.getZ(i);
    const wx = fPos.wx + lx * cos(fYaw) + lz * sin(fYaw);
    const wz = fPos.wz - lx * sin(fYaw) + lz * cos(fYaw);
    const gy = sampleSurface(wx, wz, fS).y;
    spAttr.setY(i, gy - fY + 0.09);
  }
  stripGeo.computeVertexNormals();
  addMesh(finGrp, stripGeo, stripMat, [0, 0, 0], false, true);

  // Twin tall steel finish gantry pillars straddling the trail with generous 11.4m opening.
  const halfSpan = 5.7;
  for (const s of [-1, 1]) {
    box(finGrp, pillarMat, [s * halfSpan, 3.6, 0], [0.58, 7.6, 0.58]);
    box(finGrp, trimGold, [s * halfSpan, 0.45, 0], [0.74, 0.5, 0.74]);
    box(finGrp, trimGold, [s * halfSpan, 6.7, 0], [0.74, 0.35, 0.74]);
  }
  // Top structural truss beam + overhead FINISH banner board (visible both ways!).
  box(finGrp, pillarMat, [0, 6.95, 0], [halfSpan * 2 + 0.65, 0.36, 0.54]);
  addMesh(
    finGrp,
    new T.BoxGeometry(halfSpan * 2 - 0.5, 1.85, 0.34),
    [pillarMat, pillarMat, pillarMat, pillarMat, bannerMat, bannerMat],
    [0, 5.8, 0],
    true,
    false
  );

  // Crisp 4x8 square checker texture for vertical finish-chute pennants.
  const flagCheckTex = makeTexture(
    128,
    (ctx, n) => {
      const cols = 4;
      const rows = 8;
      const cw = n / cols;
      const ch = n / rows;
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          ctx.fillStyle = (r + c) % 2 === 0 ? '#f7f7f2' : '#181c22';
          ctx.fillRect(c * cw, r * ch, cw + 1, ch + 1);
        }
      }
    },
    true
  );
  flagCheckTex.wrapS = flagCheckTex.wrapT = T.ClampToEdgeWrapping;

  // 6 fluttering finish-chute pennants leading into the finish gate.
  const flagClothA = new T.MeshLambertMaterial({ color: 0xffb82e, side: T.DoubleSide });
  const flagClothB = new T.MeshLambertMaterial({ map: flagCheckTex, side: T.DoubleSide });
  const poleMat = stdMat(0x2c3640, 0.5, 0.45);
  for (const ds of [26, 16, 7]) {
    const sPos = fS - ds;
    const pOff = pathOffset(sPos);
    const yaw = pathYaw(sPos);
    for (const side of [-1, 1]) {
      const lat = pOff + side * 6.0;
      const wp = trailToWorld(sPos, lat);
      const wy = terrainYFromTrail(sPos, lat);
      const fg = grp();
      fg.position.set(wp.wx, wy - 0.1, wp.wz);
      fg.rotation.y = yaw;
      tube(fg, poleMat, [0, 0, 0], [0, 4.1, 0], 0.055, 0.04, 8);
      const cloth = addMesh(
        fg,
        new T.PlaneGeometry(0.95, 2.35),
        ds === 16 ? flagClothB : flagClothA,
        [-side * 0.52, 2.75, 0],
        true,
        false
      );
      finishFlags.push({ mesh: cloth, phase: ds * 0.4 + side });
    }
  }
}

// ---------- Detailed Red/Black Downhill Rival Rider (Matches photo-2..photo-5) ----------
const blackMat = stdMat(0x14181c, 0.15, 0.62);
const rubberMat = stdMat(0x1a1a1c, 0.02, 0.94);
const metalMat = stdMat(0x7c8a91, 0.8, 0.28);
const goldMat = stdMat(0xef9f31, 0.55, 0.28);
const darkMat = stdMat(0x252c33, 0.12, 0.7);
const pantsMat = stdMat(0x222932, 0.02, 0.86);
const whiteMat = stdMat(0xf5f5ef, 0.05, 0.72);
const skinMat = new T.MeshStandardMaterial({ color: 0xd9a17e, roughness: 0.78, metalness: 0.01 });
const redJersey = stdMat(0xdc2620, 0.04, 0.72);
const paintRed = stdMat(0xe03224, 0.38, 0.3);

function makeWheel(parent, zPos, knobby = true) {
  const w = grp(parent);
  w.position.set(0, 0.365, zPos);
  const tire = addMesh(w, new T.TorusGeometry(0.325, 0.041, 10, 44), rubberMat, [0, 0, 0]);
  tire.rotation.y = PI / 2;
  const rim = addMesh(w, new T.TorusGeometry(0.286, 0.017, 6, 36), blackMat, [0, 0, 0]);
  rim.rotation.y = PI / 2;
  tube(w, metalMat, [-0.08, 0, 0], [0.08, 0, 0], 0.028);
  const knobCount = knobby ? 44 : 28;
  for (let i = 0; i < knobCount; i++) {
    const a = (i * TAU) / knobCount;
    if (knobby) {
      box(w, rubberMat, [0, 0.365 * cos(a), 0.365 * sin(a)], [0.072, 0.016, 0.028]).rotation.x = a;
    }
    if (i % 2 === 0) {
      tube(w, metalMat, [i % 4 ? -0.028 : 0.028, 0, 0], [0, 0.285 * cos(a), 0.285 * sin(a)], 0.0022, 0.0022, 4, false);
    }
  }
  return w;
}

function createRivalModel() {
  const root = grp();
  const rearWheel = makeWheel(root, 0.59, true);
  const frontWheel = makeWheel(root, -0.59, true);
  const chassis = grp(root);

  tube(chassis, paintRed, [0, 0.36, 0.12], [0, 0.8, -0.4], 0.046, 0.055);
  tube(chassis, paintRed, [0, 0.76, 0.24], [0, 0.85, -0.39], 0.038, 0.03);
  tube(chassis, blackMat, [0, 0.36, 0.12], [0, 0.93, 0.29], 0.032, 0.019);
  tube(chassis, blackMat, [0, 0.78, -0.42], [0, 1.0, -0.34], 0.05, 0.034);
  ball(chassis, rubberMat, [0, 0.93, 0.285], [0.09, 0.036, 0.15]);
  for (const s of [-1, 1]) {
    tube(chassis, blackMat, [0.078 * s, 0.36, 0.59], [0.036 * s, 0.36, 0.12], 0.022);
    tube(chassis, paintRed, [0.078 * s, 0.36, 0.59], [0.028 * s, 0.68, 0.16], 0.018);
    tube(chassis, darkMat, [0.085 * s, 0.365, -0.59], [0.085 * s, 0.88, -0.38], 0.03);
    tube(chassis, blackMat, [0, 1.0, -0.38], [0.42 * s, 1.04, -0.35], 0.016);
  }

  const body = grp(chassis);
  ball(body, pantsMat, [0, 1.055, 0.2], [0.185, 0.145, 0.165]);
  const chest = grp(body);
  chest.position.set(0, 1.095, 0.18);
  chest.rotation.x = -0.8;
  tube(chest, redJersey, [0, 0, 0], [0, 0.54, 0], 0.19, 0.245, 16).scale.z = 0.67;
  ball(chest, redJersey, [0, 0.52, 0], [0.25, 0.12, 0.15]);
  box(chest, darkMat, [0, 0.34, 0.15], [0.22, 0.23, 0.07]);
  box(chest, whiteMat, [0, 0.45, 0.19], [0.14, 0.04, 0.01], false);
  for (const s of [-1, 1]) {
    const sh = [0.22 * s, 1.46, -0.19];
    const el = [0.38 * s, 1.27, 0.01];
    const hd = [0.36 * s, 1.04, -0.36];
    ball(body, redJersey, sh, [0.1, 0.1, 0.11]);
    tube(body, redJersey, sh, el, 0.1, 0.072);
    tube(body, whiteMat, [0.32 * s, 1.35, -0.08], [0.34 * s, 1.32, -0.05], 0.09, 0.09);
    tube(body, blackMat, el, hd, 0.072, 0.046);
    ball(body, redJersey, hd, [0.068, 0.052, 0.06]);
  }
  const head = grp(body);
  head.position.set(0, 1.69, -0.34);
  ball(head, blackMat, [0, 0, 0], [0.16, 0.18, 0.19]);
  ball(head, redJersey, [0, 0.105, -0.17], [0.165, 0.024, 0.155]);
  wire(head, redJersey, [[-0.08, -0.01, 0.15], [-0.07, 0.16, 0.04], [-0.08, 0.12, -0.12]], 0.018);
  wire(head, redJersey, [[0.08, -0.01, 0.15], [0.07, 0.16, 0.04], [0.08, 0.12, -0.12]], 0.018);
  box(head, whiteMat, [0, -0.015, 0.19], [0.09, 0.024, 0.01], false);

  const limbs = [];
  for (const s of [-1, 1]) {
    const thigh = tube(chassis, pantsMat, [0, 0, 0], [0, 1, 0], 0.11, 0.082, 8);
    const calf = tube(chassis, blackMat, [0, 0, 0], [0, 1, 0], 0.075, 0.045, 8);
    const knee = ball(chassis, redJersey, [0, 0, 0], [0.08, 0.08, 0.085]);
    const foot = grp(chassis);
    ball(foot, redJersey, [0, 0.03, -0.02], [0.065, 0.05, 0.13]);
    limbs.push({ thigh, calf, knee, foot, s });
  }

  const tmpV = V();
  const tmpUp = V(0, 1, 0);
  function link(o, a, b) {
    tmpV.subVectors(b, a);
    o.position.lerpVectors(a, b, 0.5);
    o.scale.y = max(0.01, tmpV.length());
    o.quaternion.setFromUnitVectors(tmpUp, tmpV.normalize());
  }

  function animate(r) {
    rearWheel.rotation.x = -r.wheelAngle;
    frontWheel.rotation.x = -r.wheelAngle;
    const bend = clamp(-r.suspRear * 0.6, -0.14, 0.04);
    body.position.y = bend;
    body.rotation.x = -bend * 0.45 - r.wheelie * 0.3;
    for (const { thigh, calf, knee, foot, s } of limbs) {
      const hip = V(s * 0.105, 1.05 + bend, 0.2);
      const pedal = V(s * 0.145, 0.4 + s * 0.15 * sin(r.pedalPhase), 0.12 + s * 0.15 * cos(r.pedalPhase));
      const v = pedal.clone().sub(hip);
      const mid = hip
        .clone()
        .lerp(pedal, 0.5)
        .addScaledVector(V(0.1 * s, -v.z, v.y).normalize(), sqrt(max(0.008, 0.45 * 0.45 - v.lengthSq() / 4)));
      link(thigh, hip, mid);
      link(calf, mid, pedal);
      knee.position.copy(mid);
      foot.position.copy(pedal);
    }
  }

  return { root, animate };
}

const playerBikeModel = createRivalModel();
const rivalBikeModel = createRivalModel();

function taperedTube(parent, mat, pts, r0, r1, tSegs = 20, rSegs = 12) {
  const curve = new T.CatmullRomCurve3(pts.map(p => V(p[0], p[1], p[2])));
  const frames = curve.computeFrenetFrames(tSegs, false);
  const pos = [];
  const idx = [];
  const p = V();
  const stride = rSegs + 1;
  for (let i = 0; i <= tSegs; i++) {
    const t = i / tSegs;
    curve.getPointAt(t, p);
    const rad = mix(r0, r1, sm(t));
    const n = frames.normals[i];
    const b = frames.binormals[i];
    for (let j = 0; j <= rSegs; j++) {
      const th = (j / rSegs) * TAU;
      const cx = cos(th);
      const cy = sin(th);
      pos.push(
        p.x + rad * (cx * n.x + cy * b.x),
        p.y + rad * (cx * n.y + cy * b.y),
        p.z + rad * (cx * n.z + cy * b.z)
      );
    }
  }
  for (let i = 0; i < tSegs; i++) {
    for (let j = 0; j < rSegs; j++) {
      const a = i * stride + j;
      const b = a + 1;
      const c = a + stride;
      const d = c + 1;
      idx.push(a, b, c, b, d, c);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  return addMesh(parent, geo, mat, [0, 0, 0], false, true);
}

// ---------- Iconic First-Person Handlebar Cockpit (Matches photo-1..photo-5 closely!) ----------
const cockpit = grp();
const cockpitBars = grp(cockpit);
cockpitBars.position.set(0, -0.39, -0.60);

// Wide contoured matte-black riser handlebar.
for (const s of [-1, 1]) {
  wire(
    cockpitBars,
    blackMat,
    [
      [0, -0.02, 0.0],
      [s * 0.12, -0.014, 0.008],
      [s * 0.25, 0.02, 0.016],
      [s * 0.45, 0.022, 0.032],
    ],
    0.017
  );
  // Textured rubber grips.
  tube(cockpitBars, rubberMat, [s * 0.31, 0.021, 0.022], [s * 0.47, 0.022, 0.034], 0.023, 0.023, 12);
  // Sleek low-profile rectangular brake/shifter master cylinders & angled brake levers.
  box(cockpitBars, blackMat, [s * 0.248, 0.035, -0.006], [0.062, 0.024, 0.044]);
  box(cockpitBars, blackMat, [s * 0.285, 0.01, -0.04], [0.082, 0.009, 0.013]).rotation.y = s * -0.22;
  // Twin clean symmetrical arching black hydraulic brake cables curving gracefully over tire.
  wire(
    cockpitBars,
    blackMat,
    [
      [s * 0.23, 0.034, -0.02],
      [s * 0.14, 0.098, -0.095],
      [s * 0.032, 0.092, -0.145],
      [-s * 0.036, 0.022, -0.115],
      [-s * 0.052, -0.14, -0.08],
    ],
    0.0038
  );
  wire(
    cockpitBars,
    blackMat,
    [
      [s * 0.22, 0.02, -0.018],
      [s * 0.125, 0.056, -0.085],
      [s * 0.018, 0.032, -0.13],
      [-s * 0.038, -0.085, -0.11],
    ],
    0.0034
  );
}
// Center stem, faceplate & circular top cap.
box(cockpitBars, darkMat, [0, -0.02, 0.032], [0.056, 0.048, 0.11]);
tube(cockpitBars, metalMat, [0, 0.005, 0.055], [0, 0.02, 0.055], 0.022, 0.022, 16);
// Iconic round matte-black bike bell tucked left of stem (exact match to photo-1..5!).
ball(cockpitBars, blackMat, [-0.105, 0.034, 0.01], [0.027, 0.025, 0.027]);
box(cockpitBars, blackMat, [-0.105, 0.012, 0.01], [0.014, 0.026, 0.016]);
// Fork crown + stanchions tucked low below stem.
box(cockpitBars, blackMat, [0, -0.15, -0.05], [0.15, 0.03, 0.045]);
for (const s of [-1, 1]) {
  tube(cockpitBars, darkMat, [s * 0.065, -0.15, -0.05], [s * 0.065, -0.45, -0.22], 0.02);
}

// Seamless sculpted bare tanned hands, curved wrists & tapered forearms (zero cylinder seam!).
for (const s of [-1, 1]) {
  const hand = grp(cockpitBars);
  hand.position.set(s * 0.365, 0.026, 0.044);
  hand.rotation.y = s * -0.14;
  // Single continuous smoothly tapered forearm-to-wrist tube blending straight into palm.
  taperedTube(
    hand,
    skinMat,
    [
      [s * 0.27, -0.195, 0.54],
      [s * 0.11, -0.072, 0.23],
      [s * 0.028, -0.014, 0.075],
      [0.0, 0.005, 0.018],
    ],
    0.058,
    0.036,
    20,
    14
  );
  // Sculpted flattened palm & rounded knuckles.
  ball(hand, skinMat, [0, 0.006, 0.018], [0.054, 0.032, 0.056], false);
  // 4 organic curled fingers wrapping cleanly over grip & brake lever.
  for (let f = 0; f < 4; f++) {
    const fx = s * (-0.025 + f * 0.021);
    const len = f === 0 ? 0.054 : f === 1 ? 0.06 : f === 2 ? 0.056 : 0.048;
    ball(hand, skinMat, [fx, 0.017, -0.014], [0.0135, 0.0135, 0.017], false);
    tube(hand, skinMat, [fx, 0.018, -0.012], [fx, -0.015, -0.012 - len * 0.65], 0.0125, 0.0108, 8, false);
    ball(hand, skinMat, [fx, -0.015, -0.012 - len * 0.65], [0.0108, 0.0108, 0.011], false);
    tube(
      hand,
      skinMat,
      [fx, -0.015, -0.012 - len * 0.65],
      [fx, -0.032, -0.012 - len * 0.28],
      0.0105,
      0.009,
      8,
      false
    );
  }
  // Opposable inward-pointing thumb tucked gracefully over top inner end of grip.
  ball(hand, skinMat, [-s * 0.038, 0.012, 0.012], [0.017, 0.014, 0.017], false);
  tube(hand, skinMat, [-s * 0.038, 0.012, 0.012], [-s * 0.066, 0.028, -0.014], 0.014, 0.0115, 8, false);
  ball(hand, skinMat, [-s * 0.066, 0.028, -0.014], [0.012, 0.0115, 0.013], false);
}

// Sleek knobby matte-black front MTB tire centered straight out between brake cables!
const cockpitWheel = grp(cockpitBars);
cockpitWheel.position.set(0, -0.255, -0.32);
const cTire = addMesh(cockpitWheel, new T.TorusGeometry(0.325, 0.031, 10, 48), rubberMat, [0, 0, 0], false, true);
cTire.rotation.y = PI / 2;
for (let i = 0; i < 48; i++) {
  const a = (i * TAU) / 48;
  const side = i % 2 === 0 ? 1 : -1;
  box(cockpitWheel, rubberMat, [0, 0.355 * cos(a), 0.355 * sin(a)], [0.026, 0.016, 0.026], false).rotation.x = a;
  box(cockpitWheel, blackMat, [side * 0.021, 0.352 * cos(a), 0.352 * sin(a)], [0.018, 0.017, 0.022], false).rotation.x = a;
}
cockpit.visible = false;

// ---------- Pooled Golden Dust Sprites & Feathered Skid Tracks ----------
const MAX_DUST = 160;
const dustInst = new T.InstancedMesh(
  new T.PlaneGeometry(1.1, 1.1),
  new T.MeshLambertMaterial({ map: dustTex, transparent: true, opacity: 0.72, depthWrite: false }),
  MAX_DUST
);
dustInst.frustumCulled = false;
scene.add(dustInst);
const dustPool = Array.from({ length: MAX_DUST }, () => ({
  active: false, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, age: 0, life: 1, size: 1,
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

function spawnDust(x, y, z, vx, vy, vz, size = 1, life = 0.75) {
  const d = dustPool[dustCursor];
  dustCursor = (dustCursor + 1) % MAX_DUST;
  d.active = true;
  d.x = x; d.y = y; d.z = z;
  d.vx = vx; d.vy = vy; d.vz = vz;
  d.age = 0; d.life = life; d.size = size;
}

const MAX_SKIDS = 120;
const skidGeo = new T.PlaneGeometry(0.22, 0.9);
skidGeo.rotateX(-PI / 2);
const skidInst = new T.InstancedMesh(
  skidGeo,
  new T.MeshBasicMaterial({ map: skidTex, transparent: true, opacity: 0.75, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 }),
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

const skNorm = V();
const skFwd = V();
const skRight = V();
const skMat4 = new T.Matrix4();
function spawnSkid(x, z, yaw) {
  const surf = sampleSurface(x, z);
  skNorm.set(surf.nx, surf.ny, surf.nz).normalize();
  skFwd.set(-sin(yaw), 0, -cos(yaw));
  skRight.crossVectors(skFwd, skNorm).normalize();
  skFwd.crossVectors(skNorm, skRight).normalize();
  skMat4.makeBasis(skRight, skNorm, skFwd);
  dummyObj.position.set(x, surf.y + 0.04, z);
  dummyObj.quaternion.setFromRotationMatrix(skMat4);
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
    d.x += d.vx * dt; d.y += d.vy * dt; d.z += d.vz * dt;
    d.vy -= 0.9 * dt;
    const t = d.age / d.life;
    const sc = d.size * (0.65 + t * 1.9) * (1 - t * t);
    dummyObj.position.set(d.x, d.y, d.z);
    dummyObj.quaternion.copy(cam.quaternion);
    dummyObj.scale.set(sc, sc, sc);
    dummyObj.updateMatrix();
    dustInst.setMatrixAt(i, dummyObj.matrix);
  }
  if (dirty) dustInst.instanceMatrix.needsUpdate = true;
}

// ---------- Game State, Controls, Virtual Thumbstick & Zero-Clutter Flow ----------
const sound = new SoundEngine();
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let mode = 'home'; // home | ride | pause | finish
let player = createRider(0, false, 0);
let rival = createRider(1, true, 18);
let playerStarted = false;
let camMode = CAP_CAM; // 0: First-Person POV (default!), 1: Chase Cam
let keys = {};
let touchSteer = 0;
let touchThrottle = 0; // +1 forward, -1 brake
let jumpQueued = false;
let jumpHeldTouch = false;
let clock = 0;
let elapsed = 0;
let ridingTime = 0;
const learnedSet = new Set();
let learnedDone = false;
const chasePos = V();
const chaseLook = V();

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
  renderer.setPixelRatio(CAP_MODE ? 1 : min(window.devicePixelRatio || 1, 1.5));
  renderer.setSize(w, h);
  postTarget.setSize(max(1, renderer.domElement.width), max(1, renderer.domElement.height));
}
resize();
window.addEventListener('resize', resize);

function setMode(m) {
  mode = m;
  keys = {};
  touchSteer = 0;
  touchThrottle = 0;
  jumpQueued = false;
  jumpHeldTouch = false;
  const isRide = m === 'ride';
  document.body.classList.toggle('playing', isRide);
  $('cover').hidden = m !== 'home';
  $('hud').hidden = !isRide;
  $('pauseBtn').hidden = !isRide;
  $('camBtn').hidden = !isRide;
  $('panel').hidden = m !== 'pause' && m !== 'finish';
  if (!isRide) sound.silence();
}

function snapCamera() {
  const fx = -sin(player.yaw);
  const fz = -cos(player.yaw);
  chasePos.set(player.wx - fx * 6.0, player.wy + 3.0, player.wz - fz * 6.0);
  chaseLook.set(player.wx + fx * 12, player.wy + 1.0, player.wz + fz * 12);
}

const distValEl = $('distVal');
const distFillEl = $('distFill');
let lastDistShown = -1;
function updateDistHud() {
  const rem = max(0, Math.round(COURSE_LEN - player.s));
  if (rem !== lastDistShown) {
    lastDistShown = rem;
    distValEl.textContent = `${rem.toLocaleString()} m`;
  }
  const pct = clamp((player.s / COURSE_LEN) * 100, 0, 100);
  distFillEl.style.width = `${pct.toFixed(1)}%`;
}

function startRide(startS = 0, rivalOffset = 18) {
  player = createRider(0, false, startS);
  rival = createRider(1, true, min(COURSE_LEN - 10, startS + rivalOffset));
  playerStarted = CAP_SPEED > 0;
  if (CAP_SPEED > 0) {
    player.v = CAP_SPEED;
    player.vx = -sin(player.yaw) * CAP_SPEED;
    player.vz = -cos(player.yaw) * CAP_SPEED;
    rival.v = CAP_SPEED * 0.96;
    rival.vx = -sin(rival.yaw) * rival.v;
    rival.vz = -cos(rival.yaw) * rival.v;
  }
  elapsed = 0;
  ridingTime = 0;
  lastDistShown = -1;
  updateDistHud();
  learnedSet.clear();
  learnedDone = false;
  $('hint').classList.remove('learned');
  snapCamera();
  for (let i = 0; i < MAX_SKIDS; i++) {
    dummyObj.position.set(0, -999, 0);
    dummyObj.scale.set(0, 0, 0);
    dummyObj.updateMatrix();
    skidInst.setMatrixAt(i, dummyObj.matrix);
  }
  skidInst.instanceMatrix.needsUpdate = true;
  sound.unlock();
  setMode('ride');
}

function openModal(sub, title, bodyHtml, goLabel, goFn, altLabel, altFn) {
  $('mSub').textContent = sub;
  $('mTitle').textContent = title;
  $('mBody').innerHTML = bodyHtml;
  $('mGo').textContent = goLabel;
  $('mGo').onclick = goFn;
  $('mAlt').textContent = altLabel;
  $('mAlt').onclick = altFn;
  setMode(sub === 'Paused' ? 'pause' : 'finish');
}

function togglePause() {
  if (mode === 'ride') {
    openModal(
      'Paused',
      'Skybreak',
      '<strong>W / ↑</strong> Faster &nbsp;·&nbsp; <strong>S / ↓</strong> Brake (steer to drift)<br>' +
        '<strong>A / D</strong> or <strong>← / →</strong> Steer &nbsp;·&nbsp; <strong>Space</strong> Jump / hold to flip<br>' +
        '<strong>C</strong> Camera &nbsp;·&nbsp; <strong>R</strong> Respawn &nbsp;·&nbsp; <strong>M</strong> Sound',
      'Resume',
      () => setMode('ride'),
      'Restart',
      () => startRide(0)
    );
  } else if (mode === 'pause') {
    setMode('ride');
  }
}

function readInput() {
  const kLeft = !!(keys.a || keys.arrowleft);
  const kRight = !!(keys.d || keys.arrowright);
  const kPedal = !!(keys.w || keys.arrowup);
  const kBrake = !!(keys.s || keys.arrowdown);
  const steer = clamp((kLeft ? 1 : 0) - (kRight ? 1 : 0) + touchSteer, -1, 1);
  const pedal = kPedal || touchThrottle > 0.22;
  const brake = kBrake || touchThrottle < -0.25;
  const jumpHeld = !!(keys[' '] || jumpHeldTouch);
  const jump = jumpQueued;
  jumpQueued = false;

  if (pedal || brake || abs(steer) > 0.1 || jump) playerStarted = true;
  if (!learnedDone) {
    if (pedal) learnedSet.add('p');
    if (abs(steer) > 0.1) learnedSet.add('s');
    if (brake || jumpHeld) learnedSet.add('a');
    if (learnedSet.size >= 3 || ridingTime > 9) {
      learnedDone = true;
      $('hint').classList.add('learned');
    }
  }
  return { steer, pedal, brake, jump, jumpHeld, wheelie: false };
}

function emitEvents(p, isPlayer) {
  for (const ev of p.events) {
    if (isPlayer) {
      if (ev.type === 'jump') sound.jump();
      else if (ev.type === 'land' && ev.hit > 2.2) sound.land(ev.hit);
      else if (ev.type === 'bump') sound.bump();
      else if (ev.type === 'crash') sound.crash();
      else if (ev.type === 'trick') sound.trick();
      else if (ev.type === 'finish') {
        sound.finish();
        updateDistHud();
        for (let k = 0; k < 20; k++) {
          spawnDust(
            p.wx + (rand() - 0.5) * 3.0,
            p.wy + 0.5 + rand() * 1.6,
            p.wz + (rand() - 0.5) * 3.0,
            (rand() - 0.5) * 5.0,
            1.4 + rand() * 2.8,
            (rand() - 0.5) * 5.0,
            1.1 + rand() * 0.7,
            1.0 + rand() * 0.5
          );
        }
        const mins = floor(elapsed / 60);
        const secs = (elapsed % 60).toFixed(2).padStart(5, '0');
        openModal(
          'Finish Line',
          `${mins}:${secs}`,
          `Course: <strong>${COURSE_LEN.toLocaleString()} m</strong> &nbsp;·&nbsp; Flips: <strong>${player.flips}</strong> &nbsp;·&nbsp; Crashes: <strong>${player.crashes}</strong>`,
          'Ride again',
          () => startRide(0),
          'Menu',
          () => setMode('home')
        );
      }
    }
    if (ev.type === 'crash' || (ev.type === 'land' && ev.hit > 2.8)) {
      const n = ev.type === 'crash' ? 16 : 8;
      for (let k = 0; k < n; k++) {
        spawnDust(
          p.wx + (rand() - 0.5) * 0.9,
          p.wy + 0.25,
          p.wz + (rand() - 0.5) * 0.9,
          (rand() - 0.5) * 4.2,
          0.9 + rand() * 2.2,
          (rand() - 0.5) * 4.2,
          0.95 + rand() * 0.65,
          0.7 + rand() * 0.35
        );
      }
    }
  }
}

function tickSim(dt) {
  elapsed += dt;
  const inp = readInput();
  stepRider(player, inp, dt);
  emitEvents(player, true);
  if (player.v > 1) ridingTime += dt;

  // Rival stays stopped on the summit trail until player starts riding!
  if (playerStarted && !rival.finished) {
    stepRider(rival, aiControl(rival, dt, player.s), dt);
    emitEvents(rival, false);
  }

  for (const r of [player, rival]) {
    if (r.air <= 0 && !r.crashed && r.v > 3.0) {
      const fx = -sin(r.yaw);
      const fz = -cos(r.yaw);
      const bx = r.wx - fx * 0.58;
      const bz = r.wz - fz * 0.58;
      if (r.drifting || (r.braking && r.v > 7.5)) {
        skidDistAcc += r.v * dt;
        if (skidDistAcc > 0.45) {
          skidDistAcc = 0;
          spawnSkid(bx, bz, r.yaw);
        }
        if (rand() < 0.85) {
          spawnDust(bx + (rand() - 0.5) * 0.3, r.wy + 0.18, bz + (rand() - 0.5) * 0.3, (rand() - 0.5) * 1.4, 0.5 + rand() * 1.1, (rand() - 0.5) * 1.4, 0.9 + rand() * 0.65, 0.72);
        }
      } else if (r.surface === 'dirt' && r.v > 10 && rand() < (r.isAI ? 0.55 : 0.25)) {
        spawnDust(bx + (rand() - 0.5) * 0.25, r.wy + 0.15, bz + (rand() - 0.5) * 0.25, (rand() - 0.5) * 1.0, 0.35 + rand() * 0.7, (rand() - 0.5) * 1.0, 0.75 + rand() * 0.45, 0.65);
      }
    }
  }

  updateDistHud();
  $('tip').textContent = player.flash > 0 ? player.msg : '';
  $('tip').classList.toggle('danger', player.crashed);
}

// ---------- Rendering ----------
function renderFrame(dt) {
  const isMenu = mode === 'home';
  const r = isMenu ? player : player;
  const usePOV = !isMenu && camMode === 0 && !r.flipping && !r.crashed;

  // Animate cheering spectator arms & fluttering finish-chute flags.
  for (const s of specArmGroups) {
    s.arm.rotation.z = -s.side * (0.36 + 0.2 * sin(clock * 6.5 + s.phase));
  }
  for (const fl of finishFlags) {
    fl.mesh.rotation.y = 0.22 * sin(clock * 4.8 + fl.phase);
  }

  // Place player & rival bike meshes.
  playerBikeModel.root.visible = !usePOV && !isMenu;
  if (playerBikeModel.root.visible) {
    playerBikeModel.root.position.set(player.wx, player.wy + 0.02, player.wz);
    playerBikeModel.root.rotation.order = 'YXZ';
    playerBikeModel.root.rotation.set(
      player.pitch + player.wheelie * 0.8 + (player.flipping ? player.flipAngle : 0),
      player.yaw + player.driftSlip * 0.24 + player.whip,
      player.roll,
      'YXZ'
    );
    playerBikeModel.animate(player);
  }
  rivalBikeModel.root.visible = abs(rival.s - r.s) < 320;
  if (rivalBikeModel.root.visible) {
    rivalBikeModel.root.position.set(rival.wx, rival.wy + 0.02, rival.wz);
    rivalBikeModel.root.rotation.order = 'YXZ';
    rivalBikeModel.root.rotation.set(rival.pitch, rival.yaw + rival.driftSlip * 0.25, rival.roll, 'YXZ');
    rivalBikeModel.animate(rival);
  }

  cockpit.visible = usePOV;
  if (isMenu) {
    const p0 = trailToWorld(2, pathOffset(2) - 2.0);
    const y0 = terrainYFromTrail(2, pathOffset(2) - 2.0);
    const pLook = trailToWorld(95, pathOffset(95) + 22);
    const yLook = terrainYFromTrail(95, pathOffset(95)) - 26;
    const sway = reducedMotion.matches ? 0 : sin(clock * 0.22);
    cam.fov = 66;
    cam.position.set(p0.wx + sway * 1.2, y0 + 11.8, p0.wz);
    cam.lookAt(pLook.wx, yLook, pLook.wz);
  } else if (usePOV) {
    cam.fov = 74 + clamp(r.v * 0.32, 0, 12);
    const fx = -sin(r.yaw);
    const fz = -cos(r.yaw);
    const rx = cos(r.yaw);
    const rz = -sin(r.yaw);
    const eyeY = r.wy + 1.72 + r.suspRear * 0.6;
    cam.position.set(r.wx - fx * 0.06, eyeY, r.wz - fz * 0.06);
    cam.lookAt(
      r.wx + fx * 14 + rx * r.steerAngle * 2.5,
      eyeY + Math.tan(r.pitch) * 14 - 2.95,
      r.wz + fz * 14 + rz * r.steerAngle * 2.5
    );
    if (!reducedMotion.matches) cam.rotation.z += r.roll * 0.38;
    cockpit.position.copy(cam.position);
    cockpit.quaternion.copy(cam.quaternion);
    cockpitBars.rotation.y = r.steerAngle * 0.55;
    cockpitBars.position.y = -0.39 + r.suspFront * 0.4;
    cockpitWheel.rotation.x = -r.wheelAngle;
  } else {
    const fx = -sin(r.yaw);
    const fz = -cos(r.yaw);
    const dist = 5.8 + sm((r.v - 10) / 24) * 1.2;
    const desiredPos = V(
      r.wx - fx * dist,
      max(r.wy + 3.15, sampleSurface(r.wx - fx * dist, r.wz - fz * dist, r.s).y + 1.5),
      r.wz - fz * dist
    );
    const desiredLook = V(r.wx + fx * 14, r.wy + 0.7 + Math.tan(r.pitch) * 4.5, r.wz + fz * 14);
    if (r.crashed) {
      desiredPos.set(r.wx - fx * 6.5 + cos(clock) * 1.5, r.wy + 3.4, r.wz - fz * 6.5 + sin(clock) * 1.5);
      desiredLook.set(r.wx, r.wy + 0.5, r.wz);
    }
    chasePos.lerp(desiredPos, 1 - exp(-dt * 10));
    chaseLook.lerp(desiredLook, 1 - exp(-dt * 12));
    cam.fov = 66 + clamp(r.v * 0.38, 0, 15);
    cam.position.copy(chasePos);
    cam.lookAt(chaseLook);
    if (!reducedMotion.matches && !r.crashed) cam.rotation.z += r.roll * 0.16;
  }
  cam.updateProjectionMatrix();

  sky.position.copy(cam.position);
  sun.target.position.set(r.wx, r.wy, r.wz);
  sun.position.copy(sun.target.position).add(V(-45, 34, -22));

  breeze.value = clock;
  for (const gp of grassPatches) {
    gp.mesh.visible = gp.midS > r.s - 34 && gp.midS < r.s + 96;
  }

  const rush = isMenu || reducedMotion.matches ? 0 : sm((r.v - 12) / 22) * 0.85 + abs(r.driftSlip) * 0.45;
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

// ---------- UI & Touch Input Wiring ----------
$('play').onclick = () => startRide(CAP_S);
$('pauseBtn').onclick = togglePause;
$('camBtn').onclick = () => {
  camMode = camMode === 0 ? 1 : 0;
};
$('fullBtn').hidden = !document.fullscreenEnabled;
$('fullBtn').onclick = () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else document.documentElement.requestFullscreen();
};

window.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  if (k === ' ' || k.startsWith('arrow')) e.preventDefault();
  if (e.repeat) return;
  if (k === 'enter') {
    if (mode === 'home') startRide(CAP_S);
    else if (mode === 'pause' || mode === 'finish') $('mGo').click();
    return;
  }
  if (k === 'escape' || k === 'p') {
    togglePause();
    return;
  }
  if (k === 'm') {
    sound.toggle();
    return;
  }
  if (k === 'f' && !$('fullBtn').hidden) {
    $('fullBtn').click();
    return;
  }
  if (mode === 'ride') {
    keys[k] = true;
    if (k === ' ') jumpQueued = true;
    if (k === 'c') camMode = camMode === 0 ? 1 : 0;
    if (k === 'r') respawnRider(player);
  }
});

window.addEventListener('keyup', e => {
  keys[e.key.toLowerCase()] = false;
});
window.addEventListener('blur', () => {
  if (mode === 'ride') togglePause();
});

// Virtual frosted-glass thumbstick (bottom-left) + Jump/Flip button (bottom-right).
const stick = $('stick');
const knob = $('knob');
let stickPid = null;
const updateStick = e => {
  const rect = stick.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const maxR = rect.width * 0.36;
  let dx = e.clientX - cx;
  let dy = e.clientY - cy;
  const d = Math.hypot(dx, dy);
  if (d > maxR) {
    dx = (dx / d) * maxR;
    dy = (dy / d) * maxR;
  }
  knob.style.transform = `translate(${dx}px, ${dy}px)`;
  const rawSteer = clamp(-dx / maxR, -1, 1);
  const absS = abs(rawSteer);
  touchSteer = absS < 0.08 ? 0 : Math.sign(rawSteer) * Math.pow((absS - 0.08) / 0.92, 1.35);
  touchThrottle = clamp(-dy / maxR, -1, 1);
};
stick.addEventListener('pointerdown', e => {
  stickPid = e.pointerId;
  stick.setPointerCapture(e.pointerId);
  sound.unlock();
  updateStick(e);
});
stick.addEventListener('pointermove', e => {
  if (e.pointerId === stickPid) updateStick(e);
});
const resetStick = () => {
  stickPid = null;
  knob.style.transform = '';
  touchSteer = 0;
  touchThrottle = 0;
};
stick.addEventListener('pointerup', resetStick);
stick.addEventListener('pointercancel', resetStick);
stick.addEventListener('lostpointercapture', resetStick);

const jumpBtn = $('jumpBtn');
jumpBtn.addEventListener('pointerdown', e => {
  jumpBtn.setPointerCapture(e.pointerId);
  jumpQueued = true;
  jumpHeldTouch = true;
  sound.unlock();
});
const endJump = () => {
  jumpHeldTouch = false;
};
jumpBtn.addEventListener('pointerup', endJump);
jumpBtn.addEventListener('pointercancel', endJump);
jumpBtn.addEventListener('lostpointercapture', endJump);

if (CAP_MODE) {
  window.__skybreakTest = {
    teleport(s, spd = 0, rivalAhead = 18) {
      player = createRider(0, false, s);
      rival = createRider(1, true, min(COURSE_LEN - 10, s + rivalAhead));
      if (spd > 0) {
        playerStarted = true;
        player.v = spd;
        player.vx = -sin(player.yaw) * spd;
        player.vz = -cos(player.yaw) * spd;
        rival.v = spd * 0.9;
        rival.vx = -sin(rival.yaw) * rival.v;
        rival.vz = -cos(rival.yaw) * rival.v;
      }
      snapCamera();
      updateDistHud();
    },
    spawnRivalDust(count = 14) {
      for (let i = 0; i < count; i++) {
        spawnDust(
          rival.wx + (rand() - 0.5) * 2.2,
          rival.wy + 0.3 + rand() * 0.6,
          rival.wz + (rand() - 0.5) * 2.2,
          (rand() - 0.5) * 1.0,
          0.3 + rand() * 0.5,
          (rand() - 0.5) * 1.0,
          1.3 + rand() * 0.9,
          4.0
        );
      }
    },
    setCam(m) {
      camMode = m ? 1 : 0;
    },
  };
}

// ---------- Main Loop ----------
setMode('home');
let lastTime = performance.now();
function scheduleNext() {
  if (CAP_MODE) setTimeout(() => requestAnimationFrame(loop), 150);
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
    sound.update(player, true, dt);
  }
  renderFrame(dt);
  scheduleNext();
}
scheduleNext();
