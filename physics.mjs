// Pure deterministic downhill mountain bike physics, controls, stunts, crashes, and AI.
// Zero auto-run: riders spawn on the flat start deck at exactly 0 m/s and only move when commanded.

import {
  BRIDGE,
  CHECKPOINTS,
  COURSE_LEN,
  OBSTACLES,
  RAMPS,
  baseY,
  clamp,
  mix,
  sampleSurface,
  sm,
  surfaceY,
  trailHalfWidth,
  trailToWorld,
  trailYaw,
  worldToTrail,
} from './course.mjs';

export const GRAVITY = 20;
const TAU = Math.PI * 2;
const MAX_SPEED = 34;

export function createRider(slot = 0, total = 1, isAI = false) {
  let s = 0;
  let lat = 0;
  if (total === 2) {
    lat = slot === 0 ? -1.4 : 1.4;
  } else if (total > 2) {
    const lats = [-2.2, -0.75, 0.75, 2.2];
    lat = lats[slot % lats.length];
    s = slot >= 2 ? -2.2 : 0;
  }
  const { wx, wz } = trailToWorld(s, lat);
  const surf = sampleSurface(wx, wz);
  return {
    slot,
    isAI,
    wx,
    wy: surf.y,
    wz,
    s: surf.s,
    lat: surf.lat,
    yaw: trailYaw(s),
    pitch: 0,
    roll: 0,
    v: 0,
    vx: 0,
    vy: 0,
    vz: 0,
    steerAngle: 0,
    driftSlip: 0,
    drifting: false,
    pedaling: false,
    braking: false,
    pedalPhase: 0,
    wheelAngle: 0,
    wheelie: 0,
    wheelieTime: 0,
    air: 0,
    airtime: 0,
    flipping: false,
    flipAngle: 0,
    flipSpin: 0,
    flips: 0,
    whip: 0,
    maxWhip: 0,
    wasOnRamp: false,
    prevGrade: 0,
    settle: 0,
    boostTimer: 0,
    suspFront: 0,
    suspRear: 0,
    suspFrontV: 0,
    suspRearV: 0,
    surface: surf.surface,
    onBridge: surf.onBridge,
    crashed: false,
    crashTimer: 0,
    crashReason: '',
    crashSpinX: 0,
    crashSpinZ: 0,
    crashes: 0,
    cpIndex: 0,
    checkpointS: 0,
    score: 0,
    maxSpeed: 0,
    finished: false,
    flash: 0,
    msg: '',
    events: [],
    // AI memory
    aiTargetLat: lat,
    aiThink: 0,
    aiSpeedCap: [0, 22.8, 24.4, 21.6][slot % 4] || 22.5,
  };
}

function say(p, text, dur = 1.15) {
  p.msg = text;
  p.flash = dur;
}

export function triggerCrash(p, reason) {
  if (p.crashed) return;
  p.crashed = true;
  p.crashTimer = 1.55;
  p.crashReason = reason;
  p.crashes += 1;
  p.vy = Math.max(2.6, Math.abs(p.vy) * 0.35 + 3.2);
  p.vx *= 0.42;
  p.vz *= 0.42;
  p.v = Math.hypot(p.vx, p.vz);
  p.air = Math.max(p.air, 0.08);
  p.crashSpinX = (Math.random() < 0.5 ? -1 : 1) * 5.2;
  p.crashSpinZ = (Math.random() < 0.5 ? -1 : 1) * 4.5;
  p.flipping = false;
  p.flipSpin = 0;
  p.drifting = false;
  p.boostTimer = 0;
  p.wheelie = 0;
  say(p, reason, 1.55);
  p.events.push({ type: 'crash', reason });
}

function findSafeRespawnS(rawS) {
  let s = clamp(rawS, 0, COURSE_LEN - 10);
  for (const r of RAMPS) {
    if (s >= r.s0 - 2 && s <= r.s1 + 2) {
      s = Math.max(0, r.s0 - 4);
    }
  }
  return s;
}

export function respawnRider(p) {
  const safeS = findSafeRespawnS(Math.max(p.checkpointS, p.s - 14));
  const { wx, wz } = trailToWorld(safeS, 0);
  const surf = sampleSurface(wx, wz);
  p.wx = wx;
  p.wy = surf.y;
  p.wz = wz;
  p.s = surf.s;
  p.lat = surf.lat;
  p.yaw = trailYaw(safeS);
  p.pitch = 0;
  p.roll = 0;
  p.v = 0;
  p.vx = 0;
  p.vy = 0;
  p.vz = 0;
  p.steerAngle = 0;
  p.driftSlip = 0;
  p.drifting = false;
  p.pedaling = false;
  p.braking = false;
  p.wheelie = 0;
  p.wheelieTime = 0;
  p.air = 0;
  p.airtime = 0;
  p.flipping = false;
  p.flipAngle = 0;
  p.flipSpin = 0;
  p.whip = 0;
  p.maxWhip = 0;
  p.wasOnRamp = false;
  p.settle = 0.25;
  p.boostTimer = 0;
  p.suspFront = 0;
  p.suspRear = 0;
  p.suspFrontV = 0;
  p.suspRearV = 0;
  p.surface = surf.surface;
  p.onBridge = surf.onBridge;
  p.crashed = false;
  p.crashTimer = 0;
  p.crashReason = '';
  p.crashSpinX = 0;
  p.crashSpinZ = 0;
  p.events.push({ type: 'respawn' });
}

function angleDiff(a, b) {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

function updateSuspension(p, dt, surf) {
  const k = 135;
  const d = 14.5;
  const groundExcite =
    p.air <= 0 && p.v > 0.6
      ? (surf.surface === 'grass' ? 0.032 : surf.surface === 'cliff' ? 0.05 : 0.011) *
        Math.min(1.5, p.v / 14) *
        Math.sin(p.s * 3.7 + p.slot * 1.9)
      : 0;
  p.suspFrontV += (-k * (p.suspFront - groundExcite) - d * p.suspFrontV) * dt;
  p.suspRearV += (-k * (p.suspRear + groundExcite * 0.6) - d * p.suspRearV) * dt;
  p.suspFront = clamp(p.suspFront + p.suspFrontV * dt, -0.17, 0.1);
  p.suspRear = clamp(p.suspRear + p.suspRearV * dt, -0.15, 0.09);
}

function checkObstacles(p) {
  if (p.crashed) return;
  const sMin = p.s - 3;
  const sMax = p.s + 3;
  // Binary search start index in sorted OBSTACLES array.
  let lo = 0;
  let hi = OBSTACLES.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (OBSTACLES[mid].s < sMin) lo = mid + 1;
    else hi = mid;
  }
  const bikeR = 0.52;
  for (let i = lo; i < OBSTACLES.length; i++) {
    const o = OBSTACLES[i];
    if (o.s > sMax) break;
    const dx = p.wx - o.wx;
    const dz = p.wz - o.wz;
    const minDist = o.r + bikeR;
    const d2 = dx * dx + dz * dz;
    if (d2 >= minDist * minDist) continue;
    // Allow clearing low boulders while airborne.
    if (p.wy > o.y + o.h) continue;
    const dist = Math.sqrt(d2) || 0.001;
    if (p.v > 7.5 && !p.isAI) {
      triggerCrash(p, o.type === 'tree' ? 'TREE IMPACT' : 'ROCK IMPACT');
      return;
    }
    // Low-speed bump pushes rider outside obstacle radius cleanly.
    const push = minDist - dist + 0.05;
    p.wx += (dx / dist) * push;
    p.wz += (dz / dist) * push;
    p.v *= p.isAI ? 0.72 : 0.45;
    p.vx *= 0.45;
    p.vz *= 0.45;
    p.suspFrontV -= 2.2;
    p.events.push({ type: 'bump' });
  }
}

export function stepRider(p, rawInput, dt) {
  p.events.length = 0;
  p.flash = Math.max(0, p.flash - dt);
  p.settle = Math.max(0, p.settle - dt);
  p.boostTimer = Math.max(0, p.boostTimer - dt);

  const input = rawInput || {};
  const steer = clamp(input.steer || 0, -1, 1);
  const pedal = !!input.pedal;
  const brake = !!input.brake;
  const jump = !!input.jump;
  const jumpHeld = !!input.jumpHeld;
  const wheelie = !!input.wheelie;

  if (input.respawn && !p.finished) {
    respawnRider(p);
    return;
  }

  if (p.crashed) {
    p.crashTimer -= dt;
    p.wx += p.vx * dt;
    p.wz += p.vz * dt;
    p.wy += p.vy * dt - 0.5 * GRAVITY * dt * dt;
    p.vy -= GRAVITY * dt;
    const surf = sampleSurface(p.wx, p.wz);
    if (p.wy <= surf.y) {
      p.wy = surf.y;
      p.vy = p.vy < -1.5 ? -p.vy * 0.25 : 0;
      p.vx *= Math.exp(-dt * 6.5);
      p.vz *= Math.exp(-dt * 6.5);
      p.crashSpinX *= Math.exp(-dt * 7);
      p.crashSpinZ *= Math.exp(-dt * 7);
    }
    p.pitch += p.crashSpinX * dt;
    p.roll += p.crashSpinZ * dt;
    p.v = Math.hypot(p.vx, p.vz);
    p.s = surf.s;
    p.lat = surf.lat;
    if (p.crashTimer <= 0) respawnRider(p);
    return;
  }

  const prevS = p.s;
  const fx = -Math.sin(p.yaw);
  const fz = -Math.cos(p.yaw);
  const rx = Math.cos(p.yaw);
  const rz = -Math.sin(p.yaw);

  const surf = sampleSurface(p.wx, p.wz);
  p.surface = surf.surface;
  p.onBridge = surf.onBridge;

  // Forward grade and lateral cross-slope aligned to current bike heading.
  const hFwd = surfaceY(p.wx + fx * 0.7, p.wz + fz * 0.7);
  const hBack = surfaceY(p.wx - fx * 0.7, p.wz - fz * 0.7);
  const grade = (hFwd - hBack) / 1.4;
  const slopeAng = Math.atan(grade);
  const hRight = surfaceY(p.wx + rx * 0.6, p.wz + rz * 0.6);
  const hLeft = surfaceY(p.wx - rx * 0.6, p.wz - rz * 0.6);
  const crossSlope = (hRight - hLeft) / 1.2;

  if (p.air <= 0) {
    p.pedaling = pedal && p.v > 0.25;
    p.braking = brake;

    // Pure physics forces — zero auto-motor!
    const aGrav = -GRAVITY * Math.sin(slopeAng) * 0.78;
    const aPedal = pedal ? 13.0 * Math.exp(-p.v / 25) + 2.4 : 0;
    const aBoost = p.boostTimer > 0 ? 8.5 : 0;
    const rollRes =
      surf.surface === 'grass' ? 3.4 : surf.surface === 'cliff' ? 4.8 : 0.85;
    const aero = (surf.surface === 'grass' ? 0.015 : 0.0072) * p.v * p.v;

    p.drifting = brake && Math.abs(steer) > 0.1 && p.v > 6.5 && p.wheelie < 0.18;
    const aBrake = brake ? (p.drifting ? 7.2 : 25.0) : 0;

    if (
      p.v < 0.35 &&
      !pedal &&
      p.boostTimer <= 0 &&
      (brake || Math.abs(aGrav) <= rollRes + 0.15)
    ) {
      p.v = 0;
      p.vx = 0;
      p.vz = 0;
    } else {
      const accel = aGrav + aPedal + aBoost - aBrake - rollRes - aero;
      p.v = clamp(p.v + accel * dt, 0, MAX_SPEED);
    }

    // Free steering (no spline rail-lock) with speed-sensitive handlebar angle.
    const maxSteer = mix(0.62, 0.28, sm((p.v - 3) / 22));
    p.steerAngle = mix(p.steerAngle, steer * maxSteer, 1 - Math.exp(-dt * 11));
    let yawRate =
      p.steerAngle * Math.min(p.v, 20) * 0.145 * (p.drifting ? 1.52 : 1.0);
    // Banked berm assist: outer-high bank naturally curves the bike along the turn.
    yawRate += clamp(crossSlope, -0.6, 0.6) * Math.min(p.v, 18) * 0.032;
    p.yaw += yawRate * dt;

    const nfx = -Math.sin(p.yaw);
    const nfz = -Math.cos(p.yaw);
    const grip = p.drifting ? 3.4 : surf.surface === 'grass' ? 8.5 : 14.5;
    const blend = 1 - Math.exp(-grip * dt);
    p.vx = mix(p.vx, nfx * p.v, blend);
    p.vz = mix(p.vz, nfz * p.v, blend);
    const spd = Math.hypot(p.vx, p.vz);
    if (spd > 0.001 && p.v > 0.001) {
      const k = p.v / spd;
      p.vx *= k;
      p.vz *= k;
    } else if (p.v === 0) {
      p.vx = 0;
      p.vz = 0;
    }

    p.driftSlip =
      p.v > 1.2 ? angleDiff(Math.atan2(-p.vx, -p.vz), p.yaw) : 0;
    const targetRoll = clamp(-yawRate * 0.36 - p.driftSlip * 0.32, -0.62, 0.62);
    p.roll = mix(p.roll, targetRoll, 1 - Math.exp(-dt * 10));
    p.pitch = mix(p.pitch, slopeAng, 1 - Math.exp(-dt * 14));

    // Wheelie / manual balance.
    const wantWheelie = wheelie && p.v > 2.5 && !brake;
    p.wheelie = mix(p.wheelie, wantWheelie ? 0.44 : 0, 1 - Math.exp(-dt * 8.5));
    if (p.wheelie > 0.25) {
      p.wheelieTime += dt;
      p.score += 120 * dt;
      if (p.flash < 0.25) say(p, 'MANUAL', 0.4);
    } else {
      p.wheelieTime = 0;
    }

    // Cranks only turn when actively pedaling & moving!
    if (pedal && p.v > 0.2) {
      p.pedalPhase += dt * (4.2 + p.v * 0.42);
    }
    p.wheelAngle += (p.v / 0.35) * dt;

    // Move rider horizontally.
    p.wx += p.vx * dt;
    p.wz += p.vz * dt;

    // Keep rider safely inside bridge timber guardrails if already on the bridge.
    if (surf.onBridge && p.s >= BRIDGE.s0 && p.s <= BRIDGE.s1) {
      const post = worldToTrail(p.wx, p.wz);
      const rail = BRIDGE.halfW - 0.38;
      if (Math.abs(post.lat) > rail) {
        const clamped = trailToWorld(post.s, Math.sign(post.lat) * rail);
        p.wx = clamped.wx;
        p.wz = clamped.wz;
        p.v *= 0.94;
        p.vx *= 0.94;
        p.vz *= 0.94;
        p.events.push({ type: 'bump' });
      }
    }

    const nextSurf = sampleSurface(p.wx, p.wz);
    p.s = nextSurf.s;
    p.lat = nextSurf.lat;
    p.surface = nextSurf.surface;
    p.onBridge = nextSurf.onBridge;

    // 1) Explicit jump (Space / /).
    if (jump && p.settle <= 0) {
      p.wy = nextSurf.y + 0.06;
      p.air = 0.06;
      p.vy = Math.max(0, grade * p.v) + 7.2 + Math.min(2.6, p.v * 0.09);
      p.airtime = 0;
      p.flipAngle = 0;
      p.flipSpin = 0;
      p.flipping = false;
      p.whip = 0;
      p.maxWhip = 0;
      p.suspFrontV += 2.2;
      p.suspRearV += 2.2;
      p.events.push({ type: 'jump' });
    } else if (p.wasOnRamp && !nextSurf.onRamp && p.v > 5.5 && p.settle <= 0) {
      // 2) Clean automatic launch off wooden ramp lips.
      p.wy = nextSurf.y + 0.1;
      p.air = 0.1;
      p.vy = Math.max(2.0, p.prevGrade * p.v) + 2.4;
      p.airtime = 0;
      p.flipAngle = 0;
      p.flipSpin = 0;
      p.flipping = false;
      p.whip = 0;
      p.maxWhip = 0;
      p.events.push({ type: 'jump' });
    } else if (p.v > 14 && p.settle <= 0 && !nextSurf.onRamp) {
      // 3) High-speed crest unload when terrain drops rapidly ahead.
      const aheadY = surfaceY(p.wx + nfx * 2.4, p.wz + nfz * 2.4);
      const backY = surfaceY(p.wx - nfx * 2.0, p.wz - nfz * 2.0);
      const unload = ((2 * nextSurf.y - aheadY - backY) * p.v * p.v) / 4.4;
      if (unload > 24 && aheadY < nextSurf.y + grade * 2.4 - 0.18) {
        p.wy = nextSurf.y + 0.07;
        p.air = 0.07;
        p.vy = grade * p.v + 0.9;
        p.airtime = 0;
        p.flipAngle = 0;
        p.flipSpin = 0;
        p.flipping = false;
        p.whip = 0;
        p.maxWhip = 0;
      } else {
        p.wy = nextSurf.y;
        p.vy = 0;
      }
    } else {
      p.wy = nextSurf.y;
      p.vy = 0;
    }

    p.wasOnRamp = nextSurf.onRamp;
    p.prevGrade = grade;
  } else {
    // Airborne physics.
    p.pedaling = false;
    p.drifting = false;
    p.braking = false;
    p.airtime += dt;
    p.wx += p.vx * dt;
    p.wz += p.vz * dt;
    p.wy += p.vy * dt - 0.5 * GRAVITY * dt * dt;
    p.vy -= GRAVITY * dt;
    p.wheelAngle += (p.v / 0.35) * dt * 0.85;
    p.wheelie = mix(p.wheelie, 0, 1 - Math.exp(-dt * 6));
    p.steerAngle = mix(p.steerAngle, steer * 0.45, 1 - Math.exp(-dt * 6));

    // Backflip spin only engages after intentional mid-air hold with clearance.
    if (jumpHeld && p.airtime > 0.16 && (p.air > 0.55 || p.flipping)) {
      p.flipping = true;
      p.flipSpin = mix(p.flipSpin, 6.7, 1 - Math.exp(-dt * 14));
    } else {
      p.flipSpin *= Math.exp(-dt * 11);
    }
    p.flipAngle += p.flipSpin * dt;

    // Stylish tail whip while steering mid-air.
    p.whip = mix(p.whip, steer * 0.52, 1 - Math.exp(-dt * 8));
    p.maxWhip = Math.max(p.maxWhip, Math.abs(p.whip));

    const flightPitch = Math.atan2(p.vy, Math.max(4, p.v));
    p.pitch = mix(p.pitch, flightPitch, 1 - Math.exp(-dt * 6.5));
    p.roll = mix(p.roll, -steer * 0.25, 1 - Math.exp(-dt * 5));

    const nextSurf = sampleSurface(p.wx, p.wz);
    p.s = nextSurf.s;
    p.lat = nextSurf.lat;
    p.surface = nextSurf.surface;
    p.onBridge = nextSurf.onBridge;
    p.air = p.wy - nextSurf.y;

    if (p.air <= 0) {
      p.wy = nextSurf.y;
      p.air = 0;
      const err = Math.abs(Math.atan2(Math.sin(p.flipAngle), Math.cos(p.flipAngle)));
      const rotations = Math.round(p.flipAngle / TAU);
      if (p.flipping && p.flipAngle > 1.2 && err > 1.12) {
        triggerCrash(p, 'BAD LANDING');
        return;
      }
      const hit = Math.max(0, p.v * grade - p.vy);
      p.suspFrontV -= clamp(hit * 0.45, 0, 5.2);
      p.suspRearV -= clamp(hit * 0.55, 0, 5.8);
      p.events.push({ type: 'land', hit });

      if (rotations >= 1 && err <= 1.12) {
        p.flips += rotations;
        p.boostTimer = 1.6;
        p.v = Math.min(MAX_SPEED, p.v + 3.2 * rotations);
        p.score += rotations * 500;
        const label = rotations > 1 ? `${rotations}× BACKFLIP` : 'BACKFLIP BOOST';
        say(p, label, 1.3);
        p.events.push({ type: 'trick', label });
      } else if (p.maxWhip > 0.36 && p.airtime > 0.55) {
        p.score += 180;
        say(p, 'WHIP', 0.9);
        p.events.push({ type: 'trick', label: 'WHIP' });
      } else if (p.airtime > 0.95) {
        const pts = Math.round(p.airtime * 140);
        p.score += pts;
        say(p, `BIG AIR  ${p.airtime.toFixed(1)}S`, 1.0);
      }

      p.vy = 0;
      p.airtime = 0;
      p.flipAngle = 0;
      p.flipSpin = 0;
      p.flipping = false;
      p.whip = 0;
      p.maxWhip = 0;
      p.settle = 0.12;
      p.wasOnRamp = nextSurf.onRamp;
    }
  }

  p.maxSpeed = Math.max(p.maxSpeed, p.v);
  updateSuspension(p, dt, surf);
  checkObstacles(p);

  // Cliff fall wipeout.
  if (
    !p.crashed &&
    Math.abs(p.lat) > surf.ridgeHalfW + 3.0 &&
    p.wy < baseY(p.s) - 7.0
  ) {
    if (p.isAI) respawnRider(p);
    else triggerCrash(p, 'OFF THE RIDGE');
    return;
  }

  // If AI ever gets wedged off-trail against a tree trunk, reset it onto the trail.
  if (p.isAI && p.air <= 0 && Math.abs(p.lat) > surf.trailHalfW + 1.5 && p.v < 1.2) {
    p.aiStuck = (p.aiStuck || 0) + dt;
    if (p.aiStuck > 1.2) {
      p.aiStuck = 0;
      respawnRider(p);
      return;
    }
  } else if (p.isAI) {
    p.aiStuck = 0;
  }

  // Checkpoints & Finish.
  if (p.cpIndex < CHECKPOINTS.length && prevS < CHECKPOINTS[p.cpIndex] && p.s >= CHECKPOINTS[p.cpIndex]) {
    p.checkpointS = Math.min(CHECKPOINTS[p.cpIndex], COURSE_LEN - 20);
    p.cpIndex += 1;
    if (p.s >= COURSE_LEN && !p.finished) {
      p.finished = true;
      p.events.push({ type: 'finish' });
    } else {
      say(p, `CHECKPOINT ${p.cpIndex}`, 1.1);
      p.events.push({ type: 'checkpoint', index: p.cpIndex });
    }
  } else if (p.s >= COURSE_LEN && !p.finished) {
    p.finished = true;
    p.events.push({ type: 'finish' });
  }
}

// Trail-following AI controller for Race mode.
export function aiControl(p, dt) {
  p.aiThink -= dt;
  if (p.aiThink <= 0) {
    p.aiThink = 0.2;
    const lookS = Math.min(COURSE_LEN, p.s + 16);
    let targetLat = Math.sin(p.s * 0.017 + p.slot * 2.1) * 0.9;
    // Stay strictly centered across the bridge and ramps.
    if (p.s > 990 && p.s < 1080) targetLat = 0;
    for (const r of RAMPS) {
      if (p.s > r.s0 - 22 && p.s < r.s1 + 8) {
        targetLat = r.lat;
        break;
      }
    }
    // Gently steer away from nearby boulders on the trail.
    for (const o of OBSTACLES) {
      if (o.type !== 'rock') continue;
      if (o.s > p.s + 1 && o.s < lookS + 8 && Math.abs(o.lat - targetLat) < o.r + 1.65) {
        targetLat = o.lat >= 0 ? -Math.min(1.8, trailHalfWidth(o.s) - 1.5) : Math.min(1.8, trailHalfWidth(o.s) - 1.5);
        break;
      }
    }
    const maxLat = Math.max(0.5, trailHalfWidth(lookS) - 1.75);
    p.aiTargetLat = clamp(targetLat, -maxLat, maxLat);
  }

  const offTrail = Math.abs(p.lat) > trailHalfWidth(p.s) - 0.8;
  const lookDist = offTrail ? 9 : clamp(11 + p.v * 0.42, 11, 22);
  const target = trailToWorld(Math.min(COURSE_LEN + 20, p.s + lookDist), offTrail ? 0 : p.aiTargetLat);
  const desiredYaw = Math.atan2(-(target.wx - p.wx), -(target.wz - p.wz));
  const err = angleDiff(desiredYaw, p.yaw);

  const steer = clamp(err * 2.9, -1, 1);
  const sharpTurn = Math.abs(err) > 0.45;
  const overSpeed = p.v > p.aiSpeedCap + Math.sin(p.s * 0.02 + p.slot) * 1.4;
  return {
    steer,
    pedal: !sharpTurn && !overSpeed && p.air <= 0,
    brake: (sharpTurn && p.v > 12) || (offTrail && p.v > 11),
    jump: false,
    jumpHeld: false,
    wheelie: false,
  };
}
