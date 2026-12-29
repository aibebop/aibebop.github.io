(function () {
  'use strict';
  const BH = window.BH;

  // Sonification: three hot spots on circular orbits. Each one's pitch follows its orbital
  // frequency times its redshift factor g, its loudness follows g^4, its pan follows its side.
  const RADII = [6.6, 9.5, 14];
  const A = { ctx: null, on: false, master: null, voices: [], sub: null };

  function build() {
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    A.ctx = ctx;
    A.master = ctx.createGain();
    A.master.gain.value = 0;
    const comp = ctx.createDynamicsCompressor();
    A.master.connect(comp).connect(ctx.destination);
    for (const r of RADII) {
      const osc = ctx.createOscillator(), osc2 = ctx.createOscillator();
      osc.type = 'sine'; osc2.type = 'triangle';
      const gain = ctx.createGain(); gain.gain.value = 0;
      const mix2 = ctx.createGain(); mix2.gain.value = 0.25;
      const pan = ctx.createStereoPanner();
      osc.connect(gain); osc2.connect(mix2).connect(gain);
      gain.connect(pan).connect(A.master);
      osc.start(); osc2.start();
      A.voices.push({ r, osc, osc2, gain, pan });
    }
    const sub = ctx.createOscillator(); sub.type = 'sine'; sub.frequency.value = 41;
    const sg = ctx.createGain(); sg.gain.value = 0;
    sub.connect(sg).connect(A.master); sub.start();
    A.sub = sg;
  }

  BH.audio = {
    toggle() {
      if (!A.ctx) build();
      A.on = !A.on;
      if (A.on) A.ctx.resume();
      A.master.gain.setTargetAtTime(A.on ? 0.16 : 0, A.ctx.currentTime, 0.25);
      return A.on;
    },
    update(S, rate) {
      if (!A.ctx || !A.on) return;
      const now = A.ctx.currentTime, G = S.grav, si = Math.sin((S.inc * Math.PI) / 180);
      const t = S.clock * rate;
      for (const v of A.voices) {
        const phi = t * Math.pow(v.r, -1.5) - S.az;
        let g = 1;
        if (S.shift && G > 0) g = Math.sqrt(1 - (3 * G) / v.r) / (1 + Math.sqrt(G / v.r) * si * Math.sin(phi));
        const f = 98 * Math.pow(14 / v.r, 1.5) * g;
        v.osc.frequency.setTargetAtTime(f, now, 0.03);
        v.osc2.frequency.setTargetAtTime(f * 2.005, now, 0.03);
        v.gain.gain.setTargetAtTime(Math.min(0.5, 0.11 * Math.pow(g, 4)), now, 0.03);
        v.pan.pan.setTargetAtTime(0.85 * Math.sin(phi), now, 0.03);
      }
      A.sub.gain.setTargetAtTime(0.35 * G, now, 0.1);
    },
  };
})();
