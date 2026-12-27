// Pure deterministic manual downhill mountain bike physics for the curved ridge amphitheater.
// Zero auto-run: player and rival spawn completely stopped at v = 0 until commanded.

import {
  COURSE_LEN,
  ROCKS,
  baseY,
  clamp,
  mix,
  pathOffset,
  pathYaw,
  sampleSurface,
  sm,
  surfaceY,
  trailToWorld,
  trailYaw,
} from './course.mjs';

export const GRAVITY = 20;
const TAU = Math.PI * 2;
const MAX_SPEED = 31;

export function createRider(slot = 0, isAI = false, startS = 0) {
  const lat = pathOffset(startS);
  const { wx, wz } = trailToWorld(startS, lat);
  const surf = sampleSurface(wx, wz, startS);
  return {
    slot,
    isAI,
    wx,
    wy: surf.y,
    wz,
    s: surf.s,
    lat: surf.lat,
    yaw: startS < 2 ? trailYaw(startS) : pathYaw(startS),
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
    air: 0,
    airtime: 0,
    flipping: false,
    flipAngle: 0,
    flipSpin: 0,
    flips: 0,
    whip: 0,
    settle: 0,
    boostTimer: 0,
    suspFront: 0,
    suspRear: 0,
    suspFrontV: 0,
    suspRearV: 0,
    surface: surf.surface,
    crashed: false,
    crashTimer: 0,
    crashReason: '',
    crashSpinX: 0,
    crashSpinZ: 0,
    crashes: 0,
    checkpointS: 0,
    finished: false,
    flash: 0,
    msg: '',
    events: [],
  };
}

function say(p, text, dur = 1.05) {
  p.msg = text;
  p.flash = dur;
}

export function triggerCrash(p, reason) {
  if (p.crashed) return;
  p.crashed = true;
  p.crashTimer = 1.45;
  p.crashReason = reason;
  p.crashes += 1;
  p.vy = Math.max(2.5, Math.abs(p.vy) * 0.35 + 3.0);
  p.vx *= 0.4;
  p.vz *= 0.4;
  p.v = Math.hypot(p.vx, p.vz);
  p.air = Math.max(p.air, 0.08);
  p.crashSpinX = (Math.random() < 0.5 ? -1 : 1) * 5.0;
  p.crashSpinZ = (Math.random() < 0.5 ? -1 : 1) * 4.4;
  p.flipping = false;
  p.flipSpin = 0;
  p.drifting = false;
  p.boostTimer = 0;
  p.wheelie = 0;
  say(p, reason, 1.45);
  p.events.push({ type: 'crash', reason });
}

export function respawnRider(p, targetS) {
  const safeS = clamp(
    Number.isFinite(targetS) ? targetS : Math.max(p.checkpointS, p.s - 12),
    0,
    COURSE_LEN - 15
  );
  const lat = pathOffset(safeS);
  const { wx, wz } = trailToWorld(safeS, lat);
  const surf = sampleSurface(wx, wz, safeS);
  p.wx = wx;
  p.wy = surf.y;
  p.wz = wz;
  p.s = surf.s;
  p.lat = surf.lat;
  p.yaw = safeS < 2 ? trailYaw(safeS) : pathYaw(safeS);
  p.pitch = 0;
  p.roll = 0;
  p.v = p.vx = p.vy = p.vz = 0;
  p.steerAngle = 0;
  p.driftSlip = 0;
  p.drifting = false;
  p.pedaling = false;
  p.braking = false;
  p.wheelie = 0;
  p.air = 0;
  p.airtime = 0;
  p.flipping = false;
  p.flipAngle = 0;
  p.flipSpin = 0;
  p.whip = 0;
  p.settle = 0.25;
  p.boostTimer = 0;
  p.suspFront = p.suspRear = p.suspFrontV = p.suspRearV = 0;
  p.surface = surf.surface;
  p.crashed = false;
  p.crashTimer = 0;
  p.crashReason = '';
  p.crashSpinX = p.crashSpinZ = 0;
  p.events.push({ type: 'respawn' });
}

function angleDiff(a, b) {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}

function updateSuspension(p, dt, surf) {
  const k = 138;
  const d = 15;
  const groundExcite =
    p.air <= 0 && p.v > 0.6
      ? (surf.surface === 'grass' ? 0.022 : 0.009) *
        Math.min(1.5, p.v / 14) *
        Math.sin(p.s * 3.8 + p.slot * 1.9)
      : 0;
  p.suspFrontV += (-k * (p.suspFront - groundExcite) - d * p.suspFrontV) * dt;
  p.suspRearV += (-k * (p.suspRear + groundExcite * 0.6) - d * p.suspRearV) * dt;
  p.suspFront = clamp(p.suspFront + p.suspFrontV * dt, -0.16, 0.1);
  p.suspRear = clamp(p.suspRear + p.suspRearV * dt, -0.14, 0.09);
}

function checkRocks(p) {
  if (p.crashed || p.isAI) return;
  const sMin = p.s - 2.5;
  const sMax = p.s + 2.5;
  let lo = 0;
  let hi = ROCKS.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (ROCKS[mid].s < sMin) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < ROCKS.length; i++) {
    const o = ROCKS[i];
    if (o.s > sMax) break;
    const dx = p.wx - o.wx;
    const dz = p.wz - o.wz;
    const minDist = o.r + 0.48;
    const d2 = dx * dx + dz * dz;
    if (d2 >= minDist * minDist || p.wy > o.wy + o.h + 0.2) continue;
    const dist = Math.sqrt(d2) || 0.001;
    // Small embedded stones jolt suspension and slightly deflect speed (never unfair walls).
    const push = minDist - dist + 0.04;
    p.wx += (dx / dist) * push;
    p.wz += (dz / dist) * push;
    p.v *= 0.84;
    p.vx *= 0.84;
    p.vz *= 0.84;
    p.suspFrontV -= 3.2;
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
    const surf = sampleSurface(p.wx, p.wz, p.s);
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

  const fx = -Math.sin(p.yaw);
  const fz = -Math.cos(p.yaw);
  const rx = Math.cos(p.yaw);
  const rz = -Math.sin(p.yaw);

  const surf = sampleSurface(p.wx, p.wz, p.s);
  p.surface = surf.surface;

  const hFwd = surfaceY(p.wx + fx * 0.7, p.wz + fz * 0.7, surf.s);
  const hBack = surfaceY(p.wx - fx * 0.7, p.wz - fz * 0.7, surf.s);
  const grade = (hFwd - hBack) / 1.4;
  const slopeAng = Math.atan(grade);
  const hRight = surfaceY(p.wx + rx * 0.6, p.wz + rz * 0.6, surf.s);
  const hLeft = surfaceY(p.wx - rx * 0.6, p.wz - rz * 0.6, surf.s);
  const crossSlope = (hRight - hLeft) / 1.2;

  if (p.air <= 0) {
    p.pedaling = pedal && p.v > 0.25;
    p.braking = brake;

    // Pure manual physics — zero auto-motor!
    const aGrav = -GRAVITY * Math.sin(slopeAng) * 0.92;
    const aPedal = pedal ? 13.5 * Math.exp(-p.v / 26) + 2.8 : 0;
    const aBoost = p.boostTimer > 0 ? 9.0 : 0;
    // Narrow worn dirt path rolls faster than meadow grass; outer safety grass scrubs excess speed near cliff rims.
    const edgeZone = sm((Math.abs(surf.lat) - (surf.ridgeHalfW - 4.0)) / 3.5);
    const rollRes =
      surf.surface === 'dirt'
        ? 0.55
        : surf.surface === 'cliff'
        ? 3.8
        : 1.5 + edgeZone * 3.2;
    const aero = (surf.surface === 'dirt' ? 0.0058 : 0.0095) * p.v * p.v;

    p.drifting = brake && Math.abs(steer) > 0.1 && p.v > 6.0 && p.wheelie < 0.18;
    const aBrake = brake ? (p.drifting ? 7.0 : 26.0) : 0;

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

    // Agile, crisp manual steering at all speeds (no rail-locking, no cliff-yanking!).
    const maxSteer = mix(0.74, 0.46, sm((p.v - 3) / 26));
    const steerInward = edgeZone > 0.05 && steer * surf.lat > 0 ? 1 + edgeZone * 0.45 : 1;
    p.steerAngle = mix(p.steerAngle, steer * maxSteer * steerInward, 1 - Math.exp(-dt * 15));
    let yawRate =
      p.steerAngle * Math.min(p.v, 22) * 0.172 * (p.drifting ? 1.5 : 1.0);
    // Keep cross-slope gentle and disable near cliff lips so slopes never yank the rider off the edge.
    const slopeMask = 1 - sm((Math.abs(surf.lat) - (surf.ridgeHalfW - 6.0)) / 2.5);
    yawRate += clamp(crossSlope, -0.5, 0.5) * Math.min(p.v, 16) * 0.004 * slopeMask;
    // Gentle verge-grass recovery nudge ONLY in the outer 3.2m safety margin when not deliberately steering outward.
    const verge = sm((Math.abs(surf.lat) - (surf.ridgeHalfW - 3.2)) / 2.6);
    const steeringOut = steer * surf.lat < -0.25;
    if (verge > 0.01 && !steeringOut && p.v > 2.5) {
      yawRate += Math.sign(surf.lat) * verge * Math.min(p.v, 18) * 0.055;
    }
    p.yaw += yawRate * dt;

    const nfx = -Math.sin(p.yaw);
    const nfz = -Math.cos(p.yaw);
    const grip = p.drifting ? 4.5 : surf.surface === 'grass' ? 12.5 : 16.5;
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
    const targetRoll = clamp(-yawRate * 0.38 - p.driftSlip * 0.32, -0.65, 0.65);
    p.roll = mix(p.roll, targetRoll, 1 - Math.exp(-dt * 10));
    p.pitch = mix(p.pitch, slopeAng, 1 - Math.exp(-dt * 14));

    const wantWheelie = wheelie && p.v > 2.5 && !brake;
    p.wheelie = mix(p.wheelie, wantWheelie ? 0.42 : 0, 1 - Math.exp(-dt * 8.5));

    if (pedal && p.v > 0.2) p.pedalPhase += dt * (4.4 + p.v * 0.42);
    p.wheelAngle += (p.v / 0.35) * dt;

    p.wx += p.vx * dt;
    p.wz += p.vz * dt;

    const nextSurf = sampleSurface(p.wx, p.wz, surf.s);
    p.s = nextSurf.s;
    p.lat = nextSurf.lat;
    p.surface = nextSurf.surface;

    // 1) Explicit jump (Space / Touch jump circle).
    if (jump && p.settle <= 0) {
      p.wy = nextSurf.y + 0.08;
      p.air = 0.08;
      p.vy = Math.max(0, grade * p.v) + 7.8 + Math.min(2.8, p.v * 0.09);
      p.airtime = 0;
      p.flipAngle = 0;
      p.flipSpin = 0;
      p.flipping = false;
      p.whip = 0;
      p.suspFrontV += 2.2;
      p.suspRearV += 2.2;
      p.events.push({ type: 'jump' });
    } else if (p.v > 14 && p.settle <= 0) {
      // 2) Natural launch off rolling alpine ridge crests!
      const aheadY = surfaceY(p.wx + nfx * 2.4, p.wz + nfz * 2.4, nextSurf.s);
      const backY = surfaceY(p.wx - nfx * 2.0, p.wz - nfz * 2.0, nextSurf.s);
      const unload = ((2 * nextSurf.y - aheadY - backY) * p.v * p.v) / 4.4;
      if (unload > 22 && aheadY < nextSurf.y + grade * 2.4 - 0.16) {
        p.wy = nextSurf.y + 0.08;
        p.air = 0.08;
        p.vy = grade * p.v + 1.1;
        p.airtime = 0;
        p.flipAngle = 0;
        p.flipSpin = 0;
        p.flipping = false;
        p.whip = 0;
        p.events.push({ type: 'jump' });
      } else {
        p.wy = nextSurf.y;
        p.vy = 0;
      }
    } else {
      p.wy = nextSurf.y;
      p.vy = 0;
    }
  } else {
    // Airborne physics with backflips & whips.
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

    if (jumpHeld && p.airtime > 0.15 && (p.air > 0.5 || p.flipping)) {
      p.flipping = true;
      p.flipSpin = mix(p.flipSpin, 6.7, 1 - Math.exp(-dt * 14));
    } else {
      p.flipSpin *= Math.exp(-dt * 11);
    }
    p.flipAngle += p.flipSpin * dt;
    p.whip = mix(p.whip, steer * 0.48, 1 - Math.exp(-dt * 8));

    const flightPitch = Math.atan2(p.vy, Math.max(4, p.v));
    p.pitch = mix(p.pitch, flightPitch, 1 - Math.exp(-dt * 6.5));
    p.roll = mix(p.roll, -steer * 0.25, 1 - Math.exp(-dt * 5));

    const nextSurf = sampleSurface(p.wx, p.wz, p.s);
    p.s = nextSurf.s;
    p.lat = nextSurf.lat;
    p.surface = nextSurf.surface;
    p.air = p.wy - nextSurf.y;

    if (p.air <= 0) {
      p.wy = nextSurf.y;
      p.air = 0;
      const err = Math.abs(Math.atan2(Math.sin(p.flipAngle), Math.cos(p.flipAngle)));
      const rotations = Math.round(p.flipAngle / TAU);
      if (p.flipping && p.flipAngle > 1.2 && err > 1.15) {
        triggerCrash(p, 'BAD LANDING');
        return;
      }
      const hit = Math.max(0, p.v * grade - p.vy);
      p.suspFrontV -= clamp(hit * 0.42, 0, 5.0);
      p.suspRearV -= clamp(hit * 0.52, 0, 5.6);
      p.events.push({ type: 'land', hit });
      if (rotations >= 1 && err <= 1.15) {
        p.flips += rotations;
        p.boostTimer = 1.65;
        p.v = Math.min(MAX_SPEED, p.v + 3.4 * rotations);
        say(p, rotations > 1 ? `${rotations}× BACKFLIP` : 'BACKFLIP BOOST', 1.2);
        p.events.push({ type: 'trick' });
      }
      p.vy = 0;
      p.airtime = 0;
      p.flipAngle = 0;
      p.flipSpin = 0;
      p.flipping = false;
      p.whip = 0;
      p.settle = 0.12;
    }
  }

  updateSuspension(p, dt, surf);
  checkRocks(p);

  // Rolling safe checkpoints every 150m for effortless instant cliff respawn.
  if (p.s > p.checkpointS + 150 && Math.abs(p.lat) <= surf.ridgeHalfW - 2.0) {
    p.checkpointS = Math.floor(p.s / 150) * 150;
  }

  // Dramatic cliff drop-off wipeout.
  if (
    !p.crashed &&
    Math.abs(p.lat) > surf.ridgeHalfW + 3.5 &&
    p.wy < baseY(p.s) - 9.0
  ) {
    if (p.isAI) respawnRider(p);
    else triggerCrash(p, 'OFF THE RIDGE');
    return;
  }

  if (p.s >= COURSE_LEN && !p.finished) {
    p.finished = true;
    p.events.push({ type: 'finish' });
  }
}

// Rival downhill rider AI: tracks the narrow meandering singletrack & paces dynamically ahead.
export function aiControl(p, dt, playerS = null) {
  const lookDist = clamp(10 + p.v * 0.42, 10, 20);
  const targetS = Math.min(COURSE_LEN + 25, p.s + lookDist);
  const target = trailToWorld(targetS, pathOffset(targetS));
  const desiredYaw = Math.atan2(-(target.wx - p.wx), -(target.wz - p.wz));
  const err = angleDiff(desiredYaw, p.yaw);

  const steer = clamp(err * 3.1, -1, 1);
  const sharpTurn = Math.abs(err) > 0.36;

  // Dynamic pacing so the red rival stays thrillingly in sight like photo-2–photo-5!
  let targetSpeed = 24.0;
  if (Number.isFinite(playerS)) {
    const gap = p.s - playerS;
    if (gap > 55) targetSpeed = 14.5;
    else if (gap > 30) targetSpeed = 19.5;
    else if (gap < 10) targetSpeed = 27.5;
  }
  const overSpeed = p.v > targetSpeed;
  return {
    steer,
    pedal: !sharpTurn && !overSpeed && p.air <= 0,
    brake: sharpTurn && p.v > 14,
    jump: false,
    jumpHeld: false,
    wheelie: false,
  };
}
