// Synthesised engine and tyre sounds (Web Audio, no sample files needed).
export class EngineAudio {
  constructor() { this.ctx = null; }
  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const ctx = this.ctx = new (window.AudioContext || window.webkitAudioContext)();
    this.master = ctx.createGain(); this.master.gain.value = 0.35; this.master.connect(ctx.destination);
    // engine: two detuned saws + square sub through a low-pass, with a little distortion
    this.filter = ctx.createBiquadFilter(); this.filter.type = 'lowpass'; this.filter.Q.value = 4;
    const shaper = ctx.createWaveShaper(); const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) { const x = i / 512 - 1; curve[i] = Math.tanh(x * 2.2); }
    shaper.curve = curve;
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0.25;
    this.filter.connect(shaper); shaper.connect(this.engGain); this.engGain.connect(this.master);
    this.oscs = [['sawtooth', 1, 0.5], ['sawtooth', 1.007, 0.4], ['square', 0.5, 0.35], ['sine', 2, 0.15]].map(([type, mul, g]) => {
      const o = ctx.createOscillator(); o.type = type; const gn = ctx.createGain(); gn.gain.value = g;
      o.connect(gn); gn.connect(this.filter); o.start(); return { o, mul };
    });
    // tyre squeal: band-passed noise
    const buf = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate); const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource(); noise.buffer = buf; noise.loop = true;
    this.squealF = ctx.createBiquadFilter(); this.squealF.type = 'bandpass'; this.squealF.frequency.value = 1100; this.squealF.Q.value = 6;
    this.squealG = ctx.createGain(); this.squealG.gain.value = 0;
    noise.connect(this.squealF); this.squealF.connect(this.squealG); this.squealG.connect(this.master); noise.start();
    // wind
    const wind = ctx.createBufferSource(); wind.buffer = buf; wind.loop = true;
    const wf = ctx.createBiquadFilter(); wf.type = 'lowpass'; wf.frequency.value = 500;
    this.windG = ctx.createGain(); this.windG.gain.value = 0;
    wind.connect(wf); wf.connect(this.windG); this.windG.connect(this.master); wind.start();
  }
  update(rpm, throttle, slip, speed) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    const f = rpm / 60 * 3; // 6-cylinder firing frequency (3 pulses / rev)
    for (const { o, mul } of this.oscs) o.frequency.setTargetAtTime(f * mul * 0.5, t, 0.02);
    this.filter.frequency.setTargetAtTime(300 + rpm * 0.25 + throttle * 1800, t, 0.05);
    this.engGain.gain.setTargetAtTime(0.12 + throttle * 0.2, t, 0.05);
    this.squealG.gain.setTargetAtTime(Math.min(0.25, Math.max(0, slip - 0.12) * 1.2) * (speed > 3 ? 1 : 0), t, 0.05);
    this.squealF.frequency.setTargetAtTime(900 + slip * 800, t, 0.1);
    this.windG.gain.setTargetAtTime(Math.min(0.25, speed * speed / 40000), t, 0.2);
  }
  setMuted(m) { if (this.master) this.master.gain.value = m ? 0 : 0.35; }
}
