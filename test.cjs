const assert = require('node:assert/strict');

(async () => {
  const course = await import('./course.mjs');
  const physics = await import('./physics.mjs');

  const DT = 1 / 120;
  const runSteps = (rider, inputFn, seconds) => {
    const n = Math.round(seconds / DT);
    for (let i = 0; i < n; i++) {
      const inp = typeof inputFn === 'function' ? inputFn(rider, i * DT) : inputFn;
      physics.stepRider(rider, inp, DT);
    }
  };

  // 1. Zero auto-run: rider on summit start deck with NO input stays strictly at 0 m/s.
  {
    const p = physics.createRider(0, 1, false);
    assert.equal(p.v, 0, 'Initial speed must be 0');
    runSteps(p, {}, 10);
    assert.equal(p.v, 0, 'Rider must remain stopped with no input');
    assert(Math.abs(p.s) < 0.01, `Rider crept forward: s=${p.s}`);
    console.log('PASS 1: No auto-run (v=0, s=' + p.s.toFixed(4) + ')');
  }

  // 2. Manual pedal acceleration.
  {
    const p = physics.createRider(0, 1, false);
    runSteps(p, { pedal: true }, 4);
    assert(p.v > 12, `Expected speed > 12 m/s after 4s pedaling, got ${p.v.toFixed(2)}`);
    console.log('PASS 2: Manual pedal accelerates to ' + p.v.toFixed(2) + ' m/s');
  }

  // 3. True full-stop braking even on steep downhill.
  {
    const p = physics.createRider(0, 1, false);
    runSteps(p, r => ({ ...physics.aiControl(r, DT), pedal: true, brake: false }), 4.0);
    const peak = p.v;
    assert(peak > 16, `Expected peak > 16 m/s before braking, got ${peak.toFixed(2)}`);
    runSteps(p, { brake: true }, 3);
    assert(p.v < 0.2, `Expected full stop < 0.2 m/s after braking, got ${p.v.toFixed(2)}`);
    console.log(`PASS 3: Full-stop brake (${peak.toFixed(1)} -> ${p.v.toFixed(2)} m/s)`);
  }

  // 4. Free steering (not locked on rails): pedaling straight leaves the dirt trail at the first bend.
  {
    const p = physics.createRider(0, 1, false);
    let leftTrail = false;
    runSteps(p, r => {
      if (Math.abs(r.lat) > course.trailHalfWidth(r.s)) leftTrail = true;
      return { pedal: true };
    }, 10);
    assert(leftTrail, 'Rider stayed magnetically locked on the trail without steering!');
    console.log('PASS 4: Free steering confirmed (rider leaves trail with no steering input)');
  }

  // 5. Ramp launch, clean backflip boost, and bad-landing crash + clean respawn.
  {
    const ramp = course.RAMPS[0];
    const start = course.trailToWorld(ramp.s0 - 18, ramp.lat);
    const p = physics.createRider(0, 1, false);
    p.wx = start.wx;
    p.wz = start.wz;
    p.wy = course.surfaceY(p.wx, p.wz);
    p.s = ramp.s0 - 18;
    p.yaw = course.trailYaw(ramp.s0 - 18);
    p.v = 18;
    p.vx = -Math.sin(p.yaw) * p.v;
    p.vz = -Math.cos(p.yaw) * p.v;

    let maxAir = 0;
    runSteps(p, r => {
      maxAir = Math.max(maxAir, r.air);
      return { pedal: true };
    }, 3.0);
    assert(maxAir > 1.0, `Expected ramp launch air > 1.0m, got ${maxAir.toFixed(2)}`);

    // Clean full backflip off a tall jump
    const q = physics.createRider(0, 1, false);
    q.wx = 0;
    q.wz = -10;
    q.wy = course.surfaceY(0, -10) + 0.1;
    q.air = 0.1;
    q.vy = 11;
    q.v = 16;
    q.vz = -16;
    let landedFlip = false;
    runSteps(q, r => {
      if (r.flips >= 1 && r.boostTimer > 0) landedFlip = true;
      const shouldHold = r.air > 0 && r.flipAngle < Math.PI * 1.9;
      return { jumpHeld: shouldHold };
    }, 1.8);
    assert(landedFlip, `Expected clean backflip boost (flips=${q.flips}, crashed=${q.crashed})`);

    // Force half-flip bad landing -> crash -> respawn cleanly at v = 0
    const c = physics.createRider(0, 1, false);
    c.wx = 0;
    c.wz = -20;
    c.wy = course.surfaceY(0, -20) + 0.2;
    c.air = 0.2;
    c.vy = 8.5;
    c.v = 14;
    c.vz = -14;
    let sawCrash = false;
    let sawRespawnAtZero = false;
    runSteps(c, r => {
      if (r.crashed) {
        assert.equal(r.crashReason, 'BAD LANDING');
        sawCrash = true;
      }
      if (r.events.some(e => e.type === 'respawn')) {
        assert.equal(r.v, 0, 'Respawn must reset velocity to 0');
        sawRespawnAtZero = true;
      }
      return { jumpHeld: r.air > 0 && r.flipAngle < Math.PI * 0.95 };
    }, 3.5);
    assert(sawCrash, 'Expected BAD LANDING crash from half-flip');
    assert(sawRespawnAtZero && !c.crashed, 'Expected clean respawn back on trail at v=0');
    console.log(`PASS 5: Ramp launch (${maxAir.toFixed(2)}m), backflip boost, bad-landing crash & respawn`);
  }

  // 6. Cliff wipeout & boulder crash.
  {
    const p = physics.createRider(0, 1, false);
    const edge = course.trailToWorld(120, course.ridgeHalfWidth(120) + 4.5);
    p.wx = edge.wx;
    p.wz = edge.wz;
    p.wy = course.baseY(120) - 8;
    p.s = 120;
    p.lat = course.ridgeHalfWidth(120) + 4.5;
    physics.stepRider(p, {}, DT);
    assert(p.crashed && p.crashReason === 'OFF THE RIDGE', `Expected OFF THE RIDGE crash, got ${p.crashReason}`);

    const b = course.BOULDERS[0];
    const r = physics.createRider(0, 1, false);
    r.wx = b.wx;
    r.wz = b.wz + 0.1;
    r.wy = b.y;
    r.s = b.s;
    r.v = 15;
    r.vz = -15;
    physics.stepRider(r, {}, DT);
    assert(r.crashed && r.crashReason === 'ROCK IMPACT', `Expected ROCK IMPACT crash, got ${r.crashReason}`);
    console.log('PASS 6: Cliff fall (OFF THE RIDGE) & boulder collision (ROCK IMPACT)');
  }

  // 7. Full 1.6 km AI pack run (4 riders finish cleanly with finite coords).
  {
    const riders = [0, 1, 2, 3].map(i => physics.createRider(i, 4, true));
    let t = 0;
    while (t < 150 && riders.some(r => !r.finished)) {
      for (const r of riders) {
        if (r.finished) continue;
        const inp = physics.aiControl(r, DT);
        physics.stepRider(r, inp, DT);
      }
      t += DT;
    }
    for (const r of riders) {
      assert(Number.isFinite(r.wx) && Number.isFinite(r.wy) && Number.isFinite(r.wz), 'Non-finite coordinate');
      assert(r.finished, `AI rider ${r.slot} did not finish (stopped at s=${r.s.toFixed(1)})`);
    }
    console.log('PASS 7: All 4 AI riders finished 1600m cleanly in ' + t.toFixed(2) + 's');
  }

  console.log('All 7 Skybreak physics checks passed!');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
