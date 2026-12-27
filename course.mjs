// Curved limestone amphitheater ridge overlooking a European valley city.
// Pure deterministic math (no Three.js or DOM dependencies) for Node physics tests.

export const COURSE_LEN = 1850;
export const START_FLAT_END = 4;
export const VALLEY_Y = -285;
export const ARC_R = 450;
export const THETA_0 = -2.1;

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const mix = (a, b, t) => a + (b - a) * t;
export const sm = t => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

function makeRng(seed) {
  let state = seed | 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return (state >>> 0) / 4294967296;
  };
}

// Grand curved ridge arc around origin (inner cliff basin on the RIGHT: lat > 0;
// open sprawling European valley on the LEFT: lat < 0).
export function ridgeTheta(s) {
  return THETA_0 + s / ARC_R;
}

export function ridgeRadius(s) {
  const blend = sm((s - 10) / 60);
  return (
    ARC_R +
    blend *
      (24 * Math.sin(s * 0.011) +
        10 * Math.sin(s * 0.023 + 0.6) +
        5 * Math.cos(s * 0.045) -
        5)
  );
}

export function trailPos(s) {
  const th = ridgeTheta(s);
  const r = ridgeRadius(s);
  return {
    wx: r * Math.cos(th),
    wz: r * Math.sin(th),
    th,
    r,
  };
}

function trailDeriv(s) {
  const a = trailPos(s - 0.5);
  const b = trailPos(s + 0.5);
  const dx = b.wx - a.wx;
  const dz = b.wz - a.wz;
  const len = Math.hypot(dx, dz) || 1;
  return { dx, dz, len, tx: dx / len, tz: dz / len };
}

export function trailTangent(s) {
  const d = trailDeriv(s);
  return { tx: d.tx, tz: d.tz };
}

// Right-hand perpendicular vector in Three.js Y-up: forward x up = (-tz, tx).
// Points inward toward the amphitheater basin (inner cliff wall on the right).
export function trailRight(s) {
  const d = trailDeriv(s);
  return { rx: -d.tz, rz: d.tx };
}

// Three.js Y-up yaw where forward is (-sin(yaw), -cos(yaw)).
export function trailYaw(s) {
  const d = trailDeriv(s);
  return Math.atan2(-d.tx, -d.tz);
}

export function trailCurvature(s) {
  const a = trailDeriv(s - 1.5);
  const b = trailDeriv(s + 1.5);
  const cross = a.tx * b.tz - a.tz * b.tx;
  return cross / 3.0;
}

// Fast O(1) projection from world (wx, wz) onto curved ridge (s, lat).
// lat > 0 is right (inner cliff basin); lat < 0 is left (outer lowland valley).
export function worldToTrail(wx, wz, hintS) {
  let s = Number.isFinite(hintS)
    ? hintS
    : (Math.atan2(wz, wx) - THETA_0) * ARC_R;
  s = clamp(s, -60, COURSE_LEN + 90);
  for (let i = 0; i < 4; i++) {
    const p = trailPos(s);
    const d = trailDeriv(s);
    const dot = (wx - p.wx) * d.dx + (wz - p.wz) * d.dz;
    s = clamp(s + dot / (d.len * d.len || 1), -60, COURSE_LEN + 90);
  }
  const p = trailPos(s);
  const d = trailDeriv(s);
  const rx = -d.tz;
  const rz = d.tx;
  const lat = (wx - p.wx) * rx + (wz - p.wz) * rz;
  return { s, lat, tx: d.tx, tz: d.tz, rx, rz };
}

export function trailToWorld(s, lat = 0) {
  const p = trailPos(s);
  const d = trailDeriv(s);
  const rx = -d.tz;
  const rz = d.tx;
  return {
    wx: p.wx + rx * lat,
    wz: p.wz + rz * lat,
  };
}

export function ridgeHalfWidth(s) {
  // Spacious, forgiving alpine ridge (29 m to 44 m wide) that keeps both cliff cities in full view.
  const base = 16.8 + 3.4 * Math.sin(s * 0.011 + 0.5) + 1.5 * Math.cos(s * 0.029);
  const startWide = (1 - sm((s - 4) / 24)) * 2.2;
  const finishWide = sm((s - (COURSE_LEN - 60)) / 40) * 5.0;
  return clamp(base + startWide + finishWide, 14.5, 22.0);
}

// Inviting meandering dirt trail staying comfortably inside both cliff edges.
export function pathOffset(s) {
  const blend = sm((s - 10) / 28);
  const raw =
    blend *
    (4.0 * Math.sin(s * 0.0155 + 0.25) +
      1.9 * Math.sin(s * 0.036 - 0.5) +
      0.8 * Math.cos(s * 0.062));
  const limit = ridgeHalfWidth(s) - 6.0;
  return clamp(raw, -limit, limit);
}

export function pathYaw(s) {
  const a = trailToWorld(s - 0.8, pathOffset(s - 0.8));
  const b = trailToWorld(s + 0.8, pathOffset(s + 0.8));
  return Math.atan2(-(b.wx - a.wx), -(b.wz - a.wz));
}

export function pathHalfWidth(s) {
  const curv =
    Math.abs(trailCurvature(s)) +
    0.26 * Math.abs(pathOffset(s + 2) - 2 * pathOffset(s) + pathOffset(s - 2));
  // Crisp ~2.1 m singletrack on straights, widening to ~3.7 m dusty carved corners.
  return 1.05 + 0.8 * sm((curv - 0.004) / 0.02);
}

function rawDropY(ds) {
  // Smooth exhilarating downhill flow with readable crests and sweeping views.
  const steep = -0.108 * ds + 4.4 * Math.sin(ds * 0.0145) * 0.35;
  const wave =
    -3.3 * Math.sin(ds * 0.023) -
    1.3 * Math.sin(ds * 0.052) -
    0.45 * (Math.cos(ds * 0.088) - 1);
  return sm(ds / 20) * (steep + wave);
}

export function baseY(s) {
  if (s <= START_FLAT_END) return 0;
  const ds = s - START_FLAT_END;
  let y = rawDropY(ds);
  if (s > COURSE_LEN - 28) {
    const endDs = s - (COURSE_LEN - 28);
    const k = 1 - sm(endDs / 32);
    const flatY = rawDropY(COURSE_LEN - 28 - START_FLAT_END);
    y = flatY + (y - flatY) * k;
  }
  return Math.max(VALLEY_Y + 78, y);
}

export function terrainYFromTrail(s, lat) {
  const rhw = ridgeHalfWidth(s);
  const pOff = pathOffset(s);
  const flatMask = sm((s - START_FLAT_END) / 18);
  let y = baseY(s);

  // Subtle visual roll-off toward the cliff edges so the European cities stay in full panoramic view
  // (cross-slope yaw pull is neutralized in physics.mjs so this never slides the player off!).
  const frac = Math.min(1, Math.abs(lat) / rhw);
  const crownDrop = -Math.pow(frac, 2.2) * 1.45;
  y += flatMask * crownDrop;

  // Gentle organic meadow undulations across the wide alpine ridge.
  const distFromPath = Math.abs(lat - pOff);
  const pathClear = sm((distFromPath - 1.4) / 3.0);
  const edgeFade = 1 - sm((Math.abs(lat) - (rhw - 2.0)) / 1.8);
  const swell =
    0.65 * Math.sin(s * 0.028 + lat * 0.08) +
    0.4 * Math.cos(s * 0.052 - lat * 0.12) +
    0.2 * Math.sin(lat * 0.22 + s * 0.018);
  y += flatMask * pathClear * edgeFade * swell;

  // Flowing downhill rollers along the crest for big-air flow.
  const roller = 0.58 * Math.sin(s * 0.068) * (0.6 + 0.4 * Math.cos(s * 0.019));
  y += flatMask * edgeFade * roller;

  // Supportive outer berm cradling curved corners along the path.
  const curv = trailCurvature(s);
  const dPath = lat - pOff;
  if (Math.abs(dPath) < 4.2 && Math.abs(curv) > 0.0018) {
    const out = -dPath * Math.sign(curv);
    if (out > 0) y += flatMask * sm(out / 3.0) * Math.min(0.8, Math.abs(curv) * 80);
  }

  // Subtle worn depression along the dirt trail.
  if (distFromPath < 1.2) {
    y -= flatMask * (1 - sm(distFromPath / 1.2)) * 0.06;
  }

  // Sheer near-vertical striated limestone cliff wall plunging smoothly down to VALLEY_Y.
  const drop = Math.max(0, Math.abs(lat) - rhw);
  if (drop > 0) {
    const strata = 1 + 0.08 * Math.sin(s * 0.11 + drop * 0.22);
    y = Math.max(VALLEY_Y, y - (1.75 * drop * drop + 8.8 * drop) * strata);
  }

  return y;
}

export function surfaceY(wx, wz, hintS) {
  const { s, lat } = worldToTrail(wx, wz, hintS);
  return terrainYFromTrail(s, lat);
}

export function sampleSurface(wx, wz, hintS) {
  const proj = worldToTrail(wx, wz, hintS);
  const { s, lat } = proj;
  const rhw = ridgeHalfWidth(s);
  const pOff = pathOffset(s);
  const phw = pathHalfWidth(s);
  const y = terrainYFromTrail(s, lat);

  let surface = 'grass';
  if (Math.abs(lat - pOff) <= phw) surface = 'dirt';
  else if (Math.abs(lat) > rhw + 0.35) surface = 'cliff';

  const eps = 0.35;
  const hL = surfaceY(wx - eps, wz, s);
  const hR = surfaceY(wx + eps, wz, s);
  const hB = surfaceY(wx, wz - eps, s);
  const hF = surfaceY(wx, wz + eps, s);
  let nx = hL - hR;
  let ny = 2 * eps;
  let nz = hB - hF;
  const invN = 1 / Math.hypot(nx, ny, nz);
  nx *= invN;
  ny *= invN;
  nz *= invN;

  return {
    y,
    s,
    lat,
    pathOff: pOff,
    pathHalfW: phw,
    ridgeHalfW: rhw,
    surface,
    nx,
    ny,
    nz,
  };
}

// Deterministic roadside cheering spectators, rounded bright-lime shrubs & hillside stones.
function buildRidgeProps() {
  const rng = makeRng(88421);
  const spectators = [];
  const shrubs = [];
  const rocks = [];

  const jacketPalette = [
    0x7c8791, // slate grey (photo-1 solo hiker)
    0xf2f0ea, // ivory
    0xd6392c, // crimson
    0x3366bb, // cobalt
    0xe6b52c, // amber
    0x2c8c64, // teal
  ];

  // Scenic overlook cheering spectators (matching photo-1 solo hiker + photo-2 cheering cluster).
  const specSpots = [
    { s: 14, side: 1, count: 1 },
    { s: 112, side: -1, count: 6 },
    { s: 250, side: 1, count: 4 },
    { s: 385, side: -1, count: 5 },
    { s: 520, side: 1, count: 2 },
    { s: 660, side: -1, count: 6 },
    { s: 810, side: 1, count: 3 },
    { s: 940, side: -1, count: 5 },
    { s: 1090, side: 1, count: 4 },
    { s: 1240, side: -1, count: 6 },
    { s: 1385, side: 1, count: 3 },
    { s: 1525, side: -1, count: 5 },
    { s: 1680, side: 1, count: 4 },
    { s: 1810, side: -1, count: 6 },
  ];

  for (const spot of specSpots) {
    const rhw = ridgeHalfWidth(spot.s);
    const pOff = pathOffset(spot.s);
    for (let k = 0; k < spot.count; k++) {
      const s = spot.s + (k - (spot.count - 1) * 0.5) * 1.15 + (rng() - 0.5) * 0.25;
      const distOut = spot.count === 1 ? 3.8 : 2.9 + rng() * 1.5;
      let lat = pOff + spot.side * distOut;
      if (Math.abs(lat) > rhw - 1.6) lat = Math.sign(lat) * (rhw - 1.6);
      if (Math.abs(lat - pOff) < 1.9) lat = pOff - spot.side * Math.min(3.2, rhw - 2.0);
      const { wx, wz } = trailToWorld(s, lat);
      const y = terrainYFromTrail(s, lat);
      const pW = trailToWorld(s, pOff);
      const faceYaw = Math.atan2(pW.wx - wx, pW.wz - wz);
      spectators.push({
        wx,
        wy: y,
        wz,
        s,
        yaw: faceYaw,
        color: spot.count === 1 ? 0x6f7b87 : jacketPalette[Math.floor(rng() * jacketPalette.length)],
        cheering: spot.count > 1,
        phase: rng() * Math.PI * 2,
      });
    }
  }

  // Small bright-lime rounded alpine shrubs seated safely inside cliff lips & crests (photo-1..3).
  for (let i = 0; i < 165; i++) {
    const s = 18 + rng() * (COURSE_LEN - 10);
    const rhw = ridgeHalfWidth(s);
    const pOff = pathOffset(s);
    const side = rng() < 0.5 ? -1 : 1;
    const lat =
      rng() < 0.55
        ? side * clamp(rhw - 1.45 - rng() * 2.2, 2.5, rhw - 1.35)
        : side * clamp(2.6 + rng() * Math.max(1, rhw - 4.1), 2.5, rhw - 1.35);
    if (Math.abs(lat - pOff) < 2.2) continue;
    const { wx, wz } = trailToWorld(s, lat);
    const y = terrainYFromTrail(s, lat);
    const r = 0.42 + rng() * 0.65;
    shrubs.push({
      wx,
      wy: y,
      wz,
      s,
      r,
      h: r * (0.64 + rng() * 0.3),
      rot: rng() * Math.PI * 2,
    });
  }

  // Embedded pale-grey boulders scattered outside the singletrack (photo-4).
  for (let i = 0; i < 90; i++) {
    const s = 26 + rng() * (COURSE_LEN - 30);
    const rhw = ridgeHalfWidth(s);
    const pOff = pathOffset(s);
    const side = rng() < 0.5 ? -1 : 1;
    const lat = clamp(
      pOff + side * (3.6 + rng() * Math.max(3.0, rhw - 6.0)),
      -(rhw - 2.2),
      rhw - 2.2
    );
    if (Math.abs(lat - pOff) < 3.2) continue;
    const { wx, wz } = trailToWorld(s, lat);
    const y = terrainYFromTrail(s, lat);
    const r = 0.28 + rng() * 0.46;
    rocks.push({
      wx,
      wy: y,
      wz,
      s,
      lat,
      r,
      h: r * (0.42 + rng() * 0.32),
      rot: rng() * Math.PI * 2,
    });
  }

  rocks.sort((a, b) => a.s - b.s);
  return { spectators, shrubs, rocks };
}

const PROPS = buildRidgeProps();
export const SPECTATORS = PROPS.spectators;
export const SHRUBS = PROPS.shrubs;
export const ROCKS = PROPS.rocks;
