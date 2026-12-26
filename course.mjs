// Pure deterministic downhill mountain-edge course geometry & surface queries.
// No Three.js or DOM dependencies so physics tests import this directly in Node.

export const COURSE_LEN = 1600;
export const START_FLAT_END = 10;

export const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);
export const mix = (a, b, t) => a + (b - a) * t;
export const sm = t => {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
};

// Seeded PRNG (mulberry32-style linear congruential) for deterministic obstacles.
function makeRng(seed) {
  let state = seed | 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) | 0;
    return (state >>> 0) / 4294967296;
  };
}

// Trail centerline in world X as a function of forward distance s = -wz.
export function trailX(s) {
  const blend = sm((s - 12) / 55);
  return (
    blend *
    (24 * Math.sin(s * 0.0115) +
      13 * Math.sin(s * 0.0245 + 0.7) +
      5.5 * Math.sin(s * 0.044 - 0.9))
  );
}

export function trailDxDs(s) {
  return trailX(s + 0.5) - trailX(s - 0.5);
}

export function trailD2xDs2(s) {
  return trailX(s + 1) - 2 * trailX(s) + trailX(s - 1);
}

// Three.js Y-up yaw: yaw = 0 faces -Z; forward vector is (-sin(yaw), -cos(yaw)).
export function trailYaw(s) {
  return Math.atan2(-trailDxDs(s), 1);
}

// Convert world (wx, wz) to trail-relative (s, lat). lat > 0 is right of centerline.
export function worldToTrail(wx, wz) {
  const s = -wz;
  const dx = trailDxDs(s);
  const invLen = 1 / Math.hypot(1, dx);
  const lat = (wx - trailX(s)) * invLen;
  return { s, lat, dx, invLen };
}

// Convert trail-relative (s, lat) back to world (wx, wz).
export function trailToWorld(s, lat = 0) {
  const dx = trailDxDs(s);
  const invLen = 1 / Math.hypot(1, dx);
  return {
    wx: trailX(s) + lat / invLen,
    wz: -s,
  };
}

export function trailHalfWidth(s) {
  const base = 3.85 + 0.55 * Math.sin(s * 0.028);
  const startWide = (1 - sm((s - 12) / 14)) * 1.75;
  const finishWide = sm((s - 1545) / 30) * 1.9;
  const bridgeNarrow =
    s > 1008 && s < 1072
      ? Math.sin(Math.PI * clamp((s - 1008) / 64, 0, 1)) * 0.75
      : 0;
  return Math.max(2.9, base + startWide + finishWide - bridgeNarrow);
}

export function ridgeHalfWidth(s) {
  const normal = 16.2 + 2.1 * Math.sin(s * 0.017 + 0.4);
  // Dramatic narrow cliffside sky-ridge section overlooking the city.
  const skyIn = sm((s - 575) / 55);
  const skyOut = 1 - sm((s - 935) / 55);
  const skyRidge = skyIn * skyOut;
  const narrow = 11.4 + 1.1 * Math.sin(s * 0.041);
  const finishPad = sm((s - 1540) / 35) * 4.5;
  return mix(normal, narrow, skyRidge) + finishPad;
}

export function baseY(s) {
  if (s <= START_FLAT_END) return 0;
  const ds = s - START_FLAT_END;
  const startBlend = sm(ds / 34);
  const raw =
    -0.245 * ds -
    4.5 * Math.sin(ds * 0.026) -
    1.6 * Math.sin(ds * 0.068);
  let y = startBlend * raw;
  // Smooth run-out plateau past finish arch so riders can coast and stop cleanly.
  if (s > 1582) {
    const endDs = s - 1582;
    const slopeAtEnd = -0.245 - 4.5 * 0.026 * Math.cos((1582 - START_FLAT_END) * 0.026);
    const flatY =
      -0.245 * (1582 - START_FLAT_END) -
      4.5 * Math.sin((1582 - START_FLAT_END) * 0.026) -
      1.6 * Math.sin((1582 - START_FLAT_END) * 0.068);
    y = flatY + slopeAtEnd * endDs * (1 - sm(endDs / 28)) * 0.5;
  }
  return y;
}

export const BRIDGE = {
  s0: 1016,
  s1: 1064,
  halfW: 2.85,
  y0: baseY(1016) + 0.15,
  y1: baseY(1064) + 0.15,
};

export function bridgeDeckY(s) {
  const t = clamp((s - BRIDGE.s0) / (BRIDGE.s1 - BRIDGE.s0), 0, 1);
  return mix(BRIDGE.y0, BRIDGE.y1, t) + Math.sin(t * Math.PI) * 0.35;
}

export const CHECKPOINTS = [320, 640, 980, 1300, COURSE_LEN];

export function terrainYFromTrail(s, lat) {
  const thw = trailHalfWidth(s);
  const rhw = ridgeHalfWidth(s);
  const flatMask = sm((s - START_FLAT_END) / 14);
  let y = baseY(s);

  // Banked berms on curves lift the outer side of the dirt trail so corners cradle the bike.
  const curv = trailD2xDs2(s);
  const curvAmt = clamp(Math.abs(curv) / 0.024, 0, 1) * flatMask;
  if (curvAmt > 0.01 && Math.abs(lat) < thw + 4.5) {
    // curv > 0 bends right (+X), so outer bank is on the left (lat < 0).
    const outside = -lat * Math.sign(curv);
    if (outside > -0.6) {
      const bankT = sm((outside + 0.6) / (thw + 0.9));
      const fadeOut = 1 - sm((Math.abs(lat) - thw - 0.5) / 3.8);
      y += curvAmt * 2.15 * bankT * bankT * fadeOut;
    }
  }

  // Gentle trail rollers inside the dirt ribbon; muted near bridge and start/finish.
  const bridgeClear =
    s > 1002 && s < 1078
      ? 1 - Math.sin(Math.PI * clamp((s - 1002) / 76, 0, 1))
      : 1;
  const finishFlat = 1 - sm((s - 1555) / 28);
  const rollerMask = flatMask * bridgeClear * finishFlat;
  const inTrail = 1 - sm((Math.abs(lat) - (thw - 0.5)) / 2.2);
  y += rollerMask * inTrail * (0.48 * Math.sin(s * 0.082) + 0.22 * Math.sin(s * 0.145 + 0.6));

  // Rolling alpine meadow banks off-trail (subtle shoulders framing the singletrack).
  const offTrail = sm((Math.abs(lat) - thw) / 3.6);
  const meadowFade = 1 - sm((Math.abs(lat) - rhw + 1.0) / 3.0);
  if (offTrail > 0 && meadowFade > 0) {
    const mound =
      1.15 +
      1.05 * Math.sin(s * 0.052 + lat * 0.27) +
      0.55 * Math.cos(s * 0.091 - lat * 0.38);
    y += flatMask * offTrail * meadowFade * Math.max(-0.35, mound);
  }

  // Deep canyon gully carved directly beneath the timber bridge.
  if (s > 1010 && s < 1070) {
    const gt = (s - 1010) / 60;
    const dip = Math.sin(Math.PI * gt);
    y -= 11.2 * dip * dip;
  }

  // Steep cliff drop-offs beyond ridge edges.
  const drop = Math.max(0, Math.abs(lat) - rhw);
  if (drop > 0) {
    y -= 0.58 * drop * drop + 0.22 * drop * (0.6 + 0.4 * Math.sin(s * 0.19 + lat * 0.31));
  }

  return y;
}

export function terrainY(wx, wz) {
  const { s, lat } = worldToTrail(wx, wz);
  return terrainYFromTrail(s, lat);
}

// 9 hand-placed wooden jump ramps along clean sightlines.
const RAMP_SPECS = [
  { s0: 92, len: 10, halfW: 2.5, height: 1.5, lat: 0 },
  { s0: 225, len: 11, halfW: 2.4, height: 1.9, lat: -0.6 },
  { s0: 395, len: 12, halfW: 2.5, height: 2.1, lat: 0.4 },
  { s0: 535, len: 11, halfW: 2.35, height: 2.25, lat: 0 },
  { s0: 675, len: 12, halfW: 2.35, height: 2.4, lat: -0.35 },
  { s0: 810, len: 13, halfW: 2.45, height: 2.65, lat: 0.3 },
  { s0: 935, len: 11, halfW: 2.4, height: 2.2, lat: 0 },
  { s0: 1235, len: 13, halfW: 2.55, height: 2.7, lat: -0.4 },
  { s0: 1455, len: 15, halfW: 2.8, height: 3.45, lat: 0 },
];

export const RAMPS = RAMP_SPECS.map((spec, idx) => {
  const sMid = spec.s0 + spec.len * 0.5;
  const baseStart = terrainYFromTrail(spec.s0, spec.lat);
  const baseEnd = terrainYFromTrail(spec.s0 + spec.len, spec.lat);
  return {
    ...spec,
    idx,
    s1: spec.s0 + spec.len,
    sMid,
    baseStart,
    baseEnd,
    topY: baseEnd + spec.height,
  };
});

export function rampHeightAt(ramp, s) {
  const t = clamp((s - ramp.s0) / ramp.len, 0, 1);
  return terrainYFromTrail(s, ramp.lat) + ramp.height * Math.pow(t, 1.45);
}

// Unified physical surface height (terrain + timber bridge + wooden jump ramps).
export function surfaceY(wx, wz) {
  const { s, lat } = worldToTrail(wx, wz);
  let y = terrainYFromTrail(s, lat);

  if (s >= BRIDGE.s0 - 0.5 && s <= BRIDGE.s1 + 0.5 && Math.abs(lat) <= BRIDGE.halfW) {
    const by = bridgeDeckY(s);
    if (by > y) y = by;
  }

  for (let i = 0; i < RAMPS.length; i++) {
    const r = RAMPS[i];
    if (s >= r.s0 && s <= r.s1 && Math.abs(lat - r.lat) <= r.halfW) {
      const ry = rampHeightAt(r, s);
      if (ry > y) y = ry;
    }
  }
  return y;
}

export function sampleSurface(wx, wz) {
  const { s, lat } = worldToTrail(wx, wz);
  const thw = trailHalfWidth(s);
  const rhw = ridgeHalfWidth(s);

  let y = terrainYFromTrail(s, lat);
  let surface = 'grass';
  let onBridge = false;
  let onRamp = false;
  let rampIndex = -1;
  let rampT = 0;

  if (s <= START_FLAT_END && Math.abs(lat) <= 4.5) {
    surface = 'wood';
  } else if (Math.abs(lat) <= thw) {
    surface = 'dirt';
  } else if (Math.abs(lat) > rhw + 0.4) {
    surface = 'cliff';
  }

  if (s >= BRIDGE.s0 - 0.5 && s <= BRIDGE.s1 + 0.5 && Math.abs(lat) <= BRIDGE.halfW) {
    const by = bridgeDeckY(s);
    if (by >= y - 0.05) {
      y = by;
      surface = 'wood';
      onBridge = true;
    }
  }

  for (let i = 0; i < RAMPS.length; i++) {
    const r = RAMPS[i];
    if (s >= r.s0 && s <= r.s1 && Math.abs(lat - r.lat) <= r.halfW) {
      const ry = rampHeightAt(r, s);
      if (ry >= y - 0.05) {
        y = ry;
        surface = 'wood';
        onRamp = true;
        rampIndex = i;
        rampT = (s - r.s0) / r.len;
      }
      break;
    }
  }

  // Surface normal via central differences.
  const eps = 0.35;
  const hL = surfaceY(wx - eps, wz);
  const hR = surfaceY(wx + eps, wz);
  const hB = surfaceY(wx, wz - eps);
  const hF = surfaceY(wx, wz + eps);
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
    trailHalfW: thw,
    ridgeHalfW: rhw,
    surface,
    onRamp,
    rampIndex,
    rampT,
    onBridge,
    nx,
    ny,
    nz,
  };
}

function nearRamp(s, margin) {
  for (const r of RAMPS) {
    if (s >= r.s0 - margin && s <= r.s1 + margin) return true;
  }
  return false;
}

// Deterministic obstacles and corner chevron markers.
function buildCourseProps() {
  const rng = makeRng(42077);
  const boulders = [];
  const scenicRocks = [];
  const trees = [];
  const chevrons = [];

  // Hand-crafted rock garden slalom (s in [1100, 1210]) with generous alternating gaps.
  const gardenLat = [-2.4, 2.35, -2.25, 2.4, -2.3, 2.2];
  for (let i = 0; i < gardenLat.length; i++) {
    const s = 1106 + i * 19;
    const lat = gardenLat[i];
    const { wx, wz } = trailToWorld(s, lat);
    const r = 0.72 + (i % 2) * 0.16;
    boulders.push({
      wx,
      wz,
      s,
      lat,
      r,
      h: r * 1.15,
      y: terrainYFromTrail(s, lat),
      rot: rng() * Math.PI * 2,
      type: 'rock',
    });
  }

  // Trail-shoulder boulders (clear of start deck, ramps, bridge, and centerline).
  let sCur = 52;
  while (sCur < COURSE_LEN - 45) {
    sCur += 24 + rng() * 18;
    if (nearRamp(sCur, 15)) continue;
    if (sCur > 995 && sCur < 1085) continue;
    if (sCur > 1095 && sCur < 1220) continue;
    const thw = trailHalfWidth(sCur);
    const side = rng() < 0.5 ? -1 : 1;
    const lat = side * (2.35 + rng() * (thw + 1.9 - 2.35));
    const { wx, wz } = trailToWorld(sCur, lat);
    const r = 0.58 + rng() * 0.52;
    boulders.push({
      wx,
      wz,
      s: sCur,
      lat,
      r,
      h: r * (0.95 + rng() * 0.45),
      y: terrainYFromTrail(sCur, lat),
      rot: rng() * Math.PI * 2,
      type: 'rock',
    });
  }

  // Extra scenic boulders scattered on meadows and cliff lips (visual framing only).
  for (let i = 0; i < 88; i++) {
    const s = 16 + rng() * (COURSE_LEN - 20);
    if (s > 1005 && s < 1075) continue;
    const thw = trailHalfWidth(s);
    const rhw = ridgeHalfWidth(s);
    const side = rng() < 0.5 ? -1 : 1;
    const lat = side * (thw + 2.6 + rng() * Math.max(1.5, rhw - thw - 1.2));
    const { wx, wz } = trailToWorld(s, lat);
    const r = 0.65 + rng() * 1.45;
    scenicRocks.push({
      wx,
      wz,
      s,
      lat,
      r,
      h: r * (0.65 + rng() * 0.65),
      y: terrainYFromTrail(s, lat),
      rot: rng() * Math.PI * 2,
    });
  }

  // Pine trees strictly outside the dirt trail & bridge.
  for (let i = 0; i < 520; i++) {
    const s = -10 + rng() * (COURSE_LEN + 65);
    if (s > 1006 && s < 1074) continue;
    const thw = trailHalfWidth(s);
    const rhw = ridgeHalfWidth(s);
    const side = rng() < 0.5 ? -1 : 1;
    const minLat = thw + 2.8;
    const maxLat = Math.max(minLat + 1.5, rhw + 2.8);
    // Keep the exposed sky-ridge cliff side slightly more open for the city skyline view.
    if (s > 600 && s < 935 && side > 0 && rng() < 0.65) continue;
    const lat = side * (minLat + rng() * (maxLat - minLat));
    const { wx, wz } = trailToWorld(s, lat);
    const h = 4.6 + rng() * 6.8;
    trees.push({
      wx,
      wz,
      s,
      lat,
      r: 0.42,
      h,
      trunkH: h * 0.34,
      y: terrainYFromTrail(s, lat),
      rot: rng() * Math.PI * 2,
      tilt: (rng() - 0.5) * 0.09,
      type: 'tree',
    });
  }

  // Corner chevron signs at local curvature peaks on the outer edge of the dirt trail.
  let lastChevronS = -999;
  for (let s = 30; s < COURSE_LEN - 40; s += 6) {
    if (s > 1000 && s < 1080) continue;
    const c = Math.abs(trailD2xDs2(s));
    if (c > 0.0105 && s - lastChevronS > 16) {
      const signCurv = Math.sign(trailD2xDs2(s));
      const outSide = -signCurv; // curves right -> signs on left bank
      const thw = trailHalfWidth(s);
      for (const offset of [-8, 0, 8]) {
        const sc = s + offset;
        if (sc < 24 || sc > COURSE_LEN - 35 || (sc > 1002 && sc < 1078)) continue;
        const lat = outSide * (thw + 0.9);
        const { wx, wz } = trailToWorld(sc, lat);
        chevrons.push({
          wx,
          wz,
          s: sc,
          lat,
          y: terrainYFromTrail(sc, lat),
          dir: signCurv, // +1 right turn, -1 left turn
          yaw: trailYaw(sc),
        });
      }
      lastChevronS = s + 22;
    }
  }

  boulders.sort((a, b) => a.s - b.s);
  trees.sort((a, b) => a.s - b.s);
  const obstacles = [...boulders, ...trees].sort((a, b) => a.s - b.s);

  return { boulders, scenicRocks, trees, obstacles, chevrons };
}

const PROPS = buildCourseProps();
export const BOULDERS = PROPS.boulders;
export const SCENIC_ROCKS = PROPS.scenicRocks;
export const TREES = PROPS.trees;
export const OBSTACLES = PROPS.obstacles;
export const CHEVRONS = PROPS.chevrons;
