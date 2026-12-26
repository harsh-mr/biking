// Procedural Web Audio sound engine for Skybreak.
// Tire rumble silences completely at 0 km/h and while airborne; freehub ticks while coasting fast.

export class SoundEngine {
  constructor() {
    this.enabled = true;
    this.ac = null;
    this.master = null;
    this.tireGain = null;
    this.tireFilter = null;
    this.windGain = null;
    this.windFilter = null;
    this.driftGain = null;
    this.driftFilter = null;
    this.ratchetTimer = 0;
  }

  unlock() {
    if (!this.enabled) return;
    if (this.ac) {
      if (this.ac.state === 'suspended') this.ac.resume().catch(() => {});
      return;
    }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ac = new AC();
    this.ac = ac;

    this.master = ac.createGain();
    this.master.gain.value = 0.85;
    this.master.connect(ac.destination);

    // Build a shared 2-second noise buffer (subtle brown-weighted spectrum).
    const len = ac.sampleRate * 2;
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    let last = 0;
    for (let i = 0; i < len; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.08 * white) / 1.08;
      data[i] = white * 0.55 + last * 1.6;
    }

    const mkLoop = (type, freq, Q) => {
      const src = ac.createBufferSource();
      src.buffer = buf;
      src.loop = true;
      const filter = ac.createBiquadFilter();
      filter.type = type;
      filter.frequency.value = freq;
      filter.Q.value = Q;
      const gain = ac.createGain();
      gain.gain.value = 0;
      src.connect(filter).connect(gain).connect(this.master);
      src.start();
      return { filter, gain };
    };

    const tire = mkLoop('bandpass', 180, 0.9);
    this.tireFilter = tire.filter;
    this.tireGain = tire.gain;

    const wind = mkLoop('bandpass', 420, 0.65);
    this.windFilter = wind.filter;
    this.windGain = wind.gain;

    const drift = mkLoop('bandpass', 1150, 2.2);
    this.driftFilter = drift.filter;
    this.driftGain = drift.gain;
  }

  toggle() {
    this.enabled = !this.enabled;
    if (this.enabled) this.unlock();
    else this.silence();
    return this.enabled;
  }

  silence() {
    if (!this.ac) return;
    const now = this.ac.currentTime;
    this.tireGain.gain.setTargetAtTime(0, now, 0.06);
    this.windGain.gain.setTargetAtTime(0, now, 0.06);
    this.driftGain.gain.setTargetAtTime(0, now, 0.06);
  }

  update(rider, active, dt) {
    if (!this.ac || !this.enabled || !active || !rider) {
      this.silence();
      return;
    }
    const now = this.ac.currentTime;
    const v = rider.v;
    const grounded = rider.air <= 0 && !rider.crashed;

    // Gravel / tire roll scales with speed and cuts out immediately when stopped or airborne.
    const tireTarget = grounded && v > 0.5 ? Math.min(0.2, 0.012 + v * 0.0052) : 0;
    const surfaceFreq = rider.surface === 'wood' ? 140 : rider.surface === 'grass' ? 210 : 280;
    this.tireGain.gain.setTargetAtTime(tireTarget, now, 0.06);
    this.tireFilter.frequency.setTargetAtTime(surfaceFreq + v * 11, now, 0.07);

    // Wind rush follows airspeed smoothly (stays active during jumps).
    const windTarget = v > 2.5 ? Math.min(0.14, (v - 2.5) * 0.0042) : 0;
    this.windGain.gain.setTargetAtTime(windTarget, now, 0.08);
    this.windFilter.frequency.setTargetAtTime(340 + v * 34 + Math.abs(rider.air) * 24, now, 0.08);

    // Drift skid hiss.
    const driftTarget = grounded && rider.drifting ? Math.min(0.16, 0.05 + Math.abs(rider.driftSlip) * 0.25) : 0;
    this.driftGain.gain.setTargetAtTime(driftTarget, now, 0.04);
    this.driftFilter.frequency.setTargetAtTime(980 + v * 18, now, 0.05);

    // Crisp freehub ratchet clicks when coasting fast without pedaling.
    if (grounded && v > 6.5 && !rider.pedaling && !rider.braking) {
      const rate = 0.038 + 0.14 / (v * 0.18 + 1);
      this.ratchetTimer -= dt;
      if (this.ratchetTimer <= 0) {
        this.ratchetTimer = rate;
        this.click(1750 + Math.random() * 140, 0.014, 0.011);
      }
    } else {
      this.ratchetTimer = 0.05;
    }
  }

  click(freq, vol, dur) {
    if (!this.ac || !this.enabled) return;
    const now = this.ac.currentTime;
    const osc = this.ac.createOscillator();
    const g = this.ac.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(freq, now);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.0005, now + dur);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + dur + 0.002);
  }

  tone(a, b, dur = 0.18, vol = 0.09, type = 'sine') {
    if (!this.ac || !this.enabled) return;
    const now = this.ac.currentTime;
    const osc = this.ac.createOscillator();
    const g = this.ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(a, now);
    osc.frequency.exponentialRampToValueAtTime(b, now + dur);
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + dur);
    osc.connect(g).connect(this.master);
    osc.start(now);
    osc.stop(now + dur + 0.01);
  }

  jump() {
    this.tone(155, 340, 0.14, 0.08, 'sine');
  }

  land(hit = 4) {
    const strength = Math.min(1, hit / 12);
    this.tone(110 + strength * 25, 36, 0.16, 0.07 + strength * 0.11, 'triangle');
  }

  bump() {
    this.tone(130, 58, 0.12, 0.09, 'sawtooth');
  }

  crash() {
    if (!this.ac || !this.enabled) return;
    this.tone(145, 38, 0.28, 0.16, 'sawtooth');
    const now = this.ac.currentTime;
    const len = Math.floor(this.ac.sampleRate * 0.28);
    const buf = this.ac.createBuffer(1, len, this.ac.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) {
      d[i] = (Math.random() * 2 - 1) * Math.exp(-i / (len * 0.28));
    }
    const src = this.ac.createBufferSource();
    src.buffer = buf;
    const f = this.ac.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = 1100;
    const g = this.ac.createGain();
    g.gain.value = 0.22;
    src.connect(f).connect(g).connect(this.master);
    src.start(now);
  }

  trick() {
    this.tone(520, 780, 0.18, 0.08, 'triangle');
    setTimeout(() => this.tone(780, 1040, 0.22, 0.07, 'sine'), 85);
  }

  checkpoint() {
    this.tone(440, 660, 0.14, 0.075, 'sine');
    setTimeout(() => this.tone(660, 880, 0.2, 0.07, 'sine'), 90);
  }

  countdown(go = false) {
    this.tone(go ? 880 : 480, go ? 1040 : 480, go ? 0.26 : 0.14, 0.09, 'triangle');
  }

  finish() {
    this.tone(523, 523, 0.14, 0.085, 'triangle');
    setTimeout(() => this.tone(659, 659, 0.14, 0.085, 'triangle'), 120);
    setTimeout(() => this.tone(784, 1046, 0.35, 0.1, 'sine'), 240);
  }
}
