// All sound is synthesized with WebAudio. Nothing plays until the user enables it.
(function () {
  'use strict';
  let ctx = null, master, droneF, droneG, noiseG, tensionO, tensionG, on = false;
  let lastQ = 0, lastAtom = 0, bellCool = 0;
  const SCALE = [0, 3, 5, 7, 10, 12, 15];

  function init() {
    ctx = new (window.AudioContext || window.webkitAudioContext)();
    master = ctx.createGain(); master.gain.value = 0; master.connect(ctx.destination);
    const comp = ctx.createDynamicsCompressor(); comp.connect(master);
    // drone
    droneF = ctx.createBiquadFilter(); droneF.type = 'lowpass'; droneF.frequency.value = 300; droneF.Q.value = 0.7;
    droneG = ctx.createGain(); droneG.gain.value = 0.05; droneF.connect(droneG); droneG.connect(comp);
    [55, 82.4, 110.3, 164.6].forEach((f, k) => {
      const o = ctx.createOscillator(); o.type = k % 2 ? 'sine' : 'triangle'; o.frequency.value = f; o.detune.value = (k - 1.5) * 4;
      const g = ctx.createGain(); g.gain.value = [0.5, 0.35, 0.25, 0.12][k]; o.connect(g); g.connect(droneF); o.start();
    });
    // thermal noise
    const len = ctx.sampleRate * 2, buf = ctx.createBuffer(1, len, ctx.sampleRate), d = buf.getChannelData(0);
    let b = 0; for (let i = 0; i < len; i++) { b = (b + 0.02 * (Math.random() * 2 - 1)) / 1.02; d[i] = b * 3.5; }
    const src = ctx.createBufferSource(); src.buffer = buf; src.loop = true;
    const nf = ctx.createBiquadFilter(); nf.type = 'bandpass'; nf.frequency.value = 900; nf.Q.value = 0.6;
    noiseG = ctx.createGain(); noiseG.gain.value = 0; src.connect(nf); nf.connect(noiseG); noiseG.connect(comp); src.start();
    // pulling tension
    tensionO = ctx.createOscillator(); tensionO.type = 'sine'; tensionO.frequency.value = 180;
    tensionG = ctx.createGain(); tensionG.gain.value = 0; tensionO.connect(tensionG); tensionG.connect(comp); tensionO.start();
  }
  function pluck(freq, gain, dur) {
    if (!on) return;
    const t = ctx.currentTime;
    const o = ctx.createOscillator(), o2 = ctx.createOscillator(), g = ctx.createGain();
    o.type = 'sine'; o.frequency.value = freq; o2.type = 'sine'; o2.frequency.value = freq * 2.76;
    const g2 = ctx.createGain(); g2.gain.value = 0.25;
    o.connect(g); o2.connect(g2); g2.connect(g); g.connect(master);
    g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(gain, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.start(t); o2.start(t); o.stop(t + dur + 0.05); o2.stop(t + dur + 0.05);
  }
  window.Sound = {
    toggle() {
      if (!ctx) init();
      on = !on;
      if (on) ctx.resume();
      master.gain.setTargetAtTime(on ? 0.9 : 0, ctx.currentTime, 0.15);
      return on;
    },
    tick(Q, T, tension, atom) {
      if (!on) { lastQ = Q; lastAtom = atom; return; }
      const t = ctx.currentTime;
      droneF.frequency.setTargetAtTime(160 + Q * 500 + Math.max(0, T - 0.7) * 900, t, 0.3);
      noiseG.gain.setTargetAtTime(Math.max(0, T - 0.8) * 0.08, t, 0.2);
      tensionG.gain.setTargetAtTime(Math.min(0.05, tension * 0.003), t, 0.05);
      tensionO.frequency.setTargetAtTime(150 + tension * 9, t, 0.05);
      bellCool--;
      const step = Math.floor(Q * 7), lstep = Math.floor(lastQ * 7);
      if (step > lstep && bellCool <= 0) { pluck(220 * Math.pow(2, SCALE[Math.min(6, step)] / 12), 0.08, 1.4); bellCool = 12; }
      if (atom > 0.5 && lastAtom <= 0.5) [0, 4, 7, 12].forEach((s, k) => setTimeout(() => pluck(440 * Math.pow(2, s / 12), 0.05, 2.6), k * 90));
      lastQ = Q; lastAtom = atom;
    },
    grab() { pluck(330, 0.05, 0.25); },
    release() { pluck(247, 0.04, 0.4); },
    stretch() { pluck(165, 0.07, 0.9); },
  };
})();
