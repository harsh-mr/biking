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

  // 1. Zero auto-run: rider on summit start crest with NO input stays strictly at 0 m/s.
  {
    const p = physics.createRider(0, false, 0);
    assert.equal(p.v, 0, 'Initial speed must be 0');
    runSteps(p, {}, 10);
    assert.equal(p.v, 0, 'Rider must remain stopped with no input');
    assert(Math.abs(p.s) < 0.01, `Rider crept forward: s=${p.s}`);
    console.log(`PASS 1: No auto-run (v=0, s=${p.s.toFixed(4)})`);
  }

  // 2. Manual pedal acceleration.
  {
    const p = physics.createRider(0, false, 0);
    runSteps(p, { pedal: true }, 4);
    assert(p.v > 12, `Expected speed > 12 m/s after 4s pedaling, got ${p.v.toFixed(2)}`);
    console.log(`PASS 2: Manual pedal accelerates to ${p.v.toFixed(2)} m/s`);
  }

  // 3. True full-stop braking even on steep downhill.
  {
    const p = physics.createRider(0, false, 0);
    runSteps(p, r => ({ ...physics.aiControl(r, DT), pedal: true, brake: false }), 4.5);
    const peak = p.v;
    assert(peak > 16, `Expected peak > 16 m/s before braking, got ${peak.toFixed(2)}`);
    runSteps(p, { brake: true }, 3.2);
    assert(p.v < 0.2, `Expected full stop < 0.2 m/s after braking, got ${p.v.toFixed(2)}`);
    console.log(`PASS 3: Full-stop brake (${peak.toFixed(1)} -> ${p.v.toFixed(2)} m/s)`);
  }

  // 4. Free steering (not locked on rails): riding straight leaves the narrow dirt path.
  {
    const p = physics.createRider(0, false, 0);
    let leftPath = false;
    runSteps(p, r => {
      if (Math.abs(r.lat - course.pathOffset(r.s)) > course.pathHalfWidth(r.s)) leftPath = true;
      return { pedal: true };
    }, 6);
    assert(leftPath, 'Rider stayed magnetically locked on the dirt path without steering!');
    console.log('PASS 4: Free steering confirmed (rider leaves singletrack with no steering)');
  }

  // 5. Explicit jump, clean backflip boost, and half-flip bad-landing crash + clean respawn.
  {
    const q = physics.createRider(0, false, 20);
    q.wy = course.surfaceY(q.wx, q.wz, q.s) + 0.1;
    q.air = 0.1;
    q.vy = 11.5;
    q.v = 16;
    q.vx = -Math.sin(q.yaw) * 16;
    q.vz = -Math.cos(q.yaw) * 16;
    let landedFlip = false;
    runSteps(q, r => {
      if (r.flips >= 1 && r.boostTimer > 0) landedFlip = true;
      return { jumpHeld: r.air > 0 && r.flipAngle < Math.PI * 1.9 };
    }, 2.2);
    assert(landedFlip, `Expected clean backflip boost (flips=${q.flips}, crashed=${q.crashed})`);

    const c = physics.createRider(0, false, 25);
    c.wy = course.surfaceY(c.wx, c.wz, c.s) + 0.2;
    c.air = 0.2;
    c.vy = 9.0;
    c.v = 14;
    c.vx = -Math.sin(c.yaw) * 14;
    c.vz = -Math.cos(c.yaw) * 14;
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
    }, 3.8);
    assert(sawCrash, 'Expected BAD LANDING crash from half-flip');
    assert(sawRespawnAtZero && !c.crashed, 'Expected clean respawn back on ridge at v=0');
    console.log('PASS 5: Backflip boost, bad-landing crash & clean respawn verified');
  }

  // 6. Cliff wipeout & instant respawn.
  {
    const p = physics.createRider(0, false, 150);
    const out = course.trailToWorld(150, course.ridgeHalfWidth(150) + 5.0);
    p.wx = out.wx;
    p.wz = out.wz;
    p.wy = course.baseY(150) - 11.0;
    p.s = 150;
    p.lat = course.ridgeHalfWidth(150) + 5.0;
    physics.stepRider(p, {}, DT);
    assert(p.crashed && p.crashReason === 'OFF THE RIDGE', `Expected OFF THE RIDGE, got ${p.crashReason}`);
    console.log('PASS 6: Cliff fall wipeout (OFF THE RIDGE) verified');
  }

  // 7. Full 1850m curved ridge AI descent.
  {
    const r = physics.createRider(1, true, 16);
    let t = 0;
    while (t < 150 && !r.finished) {
      physics.stepRider(r, physics.aiControl(r, DT), DT);
      t += DT;
    }
    assert(Number.isFinite(r.wx) && Number.isFinite(r.wy) && Number.isFinite(r.wz), 'Non-finite coords');
    assert(r.finished, `AI rider did not finish (stopped at s=${r.s.toFixed(1)}, lat=${r.lat.toFixed(1)})`);
    console.log(`PASS 7: AI rival finished ${course.COURSE_LEN}m curved ridge cleanly in ${t.toFixed(2)}s`);
  }

  console.log('All 7 curved-ridge physics checks passed!');
})().catch(err => {
  console.error(err);
  process.exit(1);
});
