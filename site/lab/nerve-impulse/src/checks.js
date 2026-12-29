(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./hh.js'));
  else root.HHChecks = factory(root.HH);
})(typeof self !== 'undefined' ? self : this, function (HH) {
  'use strict';
  const { K, Cable } = HH;
  const f = (v, d) => (v === Infinity ? 'inf' : Number(v).toFixed(d === undefined ? 3 : d));

  function launch(cable, p, strength) {
    const thr = HH.findThreshold(p, 'end');
    const sp = HH.probeSpec(p);
    cable.addStim(0, HH.STIM_DUR, sp.stimX0, sp.stimX1, strength * thr);
    return thr;
  }

  function bareSpeed(p, dxDiv, dt) {
    const lam = HH.lambdaRest(p.radius);
    const cable = new Cable(Object.assign({}, p, { kind: 'bare', length: 22 * lam, dx: lam / dxDiv, dt }));
    launch(cable, Object.assign({ kind: 'bare' }, p), 2);
    return HH.measureSpeed(cable, 8 * lam, 16 * lam, 80);
  }

  function myelinSpeed(p, segs, dt) {
    const D0 = 2 * p.radius / 0.7, L = 100 * D0;
    const q = Object.assign({ kind: 'myelin' }, p);
    const cable = new Cable(Object.assign({}, q, { length: 40 * L, internodeSegs: segs || 10, dt }));
    launch(cable, q, 2);
    const r = HH.measureSpeed(cable, 12 * L, 28 * L, 60);
    r.L = L; r.cable = cable;
    return r;
  }

  function run() {
    const out = [];
    const add = (name, pass, detail) => out.push({ name, pass: !!pass, detail });
    const base = { radius: 5e-4, tempC: 6.3 };

    // 1. Rest
    {
      const c = new Cable({ kind: 'bare', length: 0.2, radius: 5e-4, tempC: 6.3 });
      c.run(60);
      let dv = 0;
      for (let i = 0; i < c.n; i++) dv = Math.max(dv, Math.abs(c.V[i] + 65));
      const i = c.n >> 1;
      const ok = dv < 0.1 && Math.abs(c.m[i] - 0.0529) < 1e-3 && Math.abs(c.h[i] - 0.5961) < 1e-3 &&
        Math.abs(c.nn[i] - 0.3177) < 1e-3;
      add('Rest', ok, `|V + 65| max ${f(dv, 4)} mV after 60 ms; m ${f(c.m[i], 4)}, h ${f(c.h[i], 4)}, n ${f(c.nn[i], 4)}`);
    }

    // 2. Passive cable
    {
      const a = 5e-4, lam = HH.lambdaRest(a);
      const mk = () => new Cable({ kind: 'bare', length: 14 * lam, radius: a, tempC: 6.3, frozen: true, dx: lam / 25 });
      const c = mk(), ref = mk();
      const I = 0.2 * 2 * Math.PI * a * lam;
      c.addStim(0, 1e9, 0, c.dx * 0.5, I);
      c.run(40); ref.run(40);
      const i1 = c.indexAt(lam), i2 = c.indexAt(5 * lam);
      const d1 = c.V[i1] - ref.V[i1], d2 = c.V[i2] - ref.V[i2];
      const fit = (c.x[i2] - c.x[i1]) / Math.log(d1 / d2);
      const err = Math.abs(fit / lam - 1);
      add('Passive cable', err < 0.02,
        `lambda fitted ${f(fit * 10, 4)} mm, formula ${f(lam * 10, 4)} mm, error ${f(err * 100, 2)} % (deflection ${f(d1, 3)} mV at one lambda)`);
    }

    // 3. Space-clamped impulse at 6.3 C
    {
      const c = new Cable({ kind: 'bare', length: 0.01, radius: 5e-4, tempC: 6.3, dx: 0.00125 });
      let A = 0;
      for (let i = 0; i < c.n; i++) A += c.area[i];
      c.addStim(0, 0.5, 0, c.length, 30 * A);
      let peak = -1e9, low = 1e9;
      while (c.t < 25) { c.step(); const v = c.V[0]; if (v > peak) peak = v; if (v < low) low = v; }
      add('Space-clamped impulse, 6.3 C', peak > 30 && peak < 50 && low > -78 && low < -72,
        `peak ${f(peak, 1)} mV, undershoot ${f(low, 1)} mV`);
    }

    // 4. Squid axon speed at 18.5 C
    {
      const p = { radius: 0.0238, tempC: 18.5 };
      const r = bareSpeed(p, 25);
      const v = r.speed * 10;
      const amp = r.peak + 65;
      add('Speed, squid axon at 18.5 C', Math.abs(v / 18.8 - 1) < 0.05 && amp > 85 && amp < 95,
        `${f(v, 2)} m/s (Hodgkin and Huxley computed 18.8), amplitude ${f(amp, 1)} mV above rest`);
    }

    // 5. Scaling
    {
      const v1 = bareSpeed({ radius: 5e-4, tempC: 6.3 }, 25).speed;
      const v4 = bareSpeed({ radius: 20e-4, tempC: 6.3 }, 50).speed;
      const rb = v4 / v1;
      const m1 = myelinSpeed({ radius: 5e-4, tempC: 6.3 });
      const m2 = myelinSpeed({ radius: 10e-4, tempC: 6.3 });
      const rm = m2.speed / m1.speed;
      add('Scaling', Math.abs(rb / 2 - 1) < 0.02 && Math.abs(rm / 2 - 1) < 0.05,
        `bare: radius x4 gives speed x${f(rb, 3)} (${f(v1 * 10, 2)} to ${f(v4 * 10, 2)} m/s); ` +
        `myelinated: diameter x2 gives speed x${f(rm, 3)} (${f(m1.speed * 10, 2)} to ${f(m2.speed * 10, 2)} m/s)`);
    }

    // 6. Convergence
    {
      const a = bareSpeed(base, 25, 0.005).speed, b = bareSpeed(base, 50, 0.0025).speed;
      const eb = Math.abs(a / b - 1);
      const c = myelinSpeed(base, 10, 0.005).speed, d = myelinSpeed(base, 20, 0.0025).speed;
      const em = Math.abs(c / d - 1);
      add('Convergence', eb < 0.02 && em < 0.02,
        `halving dx and dt changes speed by ${f(eb * 100, 3)} % (bare), ${f(em * 100, 3)} % (myelinated)`);
    }

    // 7. Charge
    {
      const lam = HH.lambdaRest(5e-4);
      const c = new Cable({ kind: 'bare', length: 14 * lam, radius: 5e-4, tempC: 6.3 });
      launch(c, Object.assign({ kind: 'bare' }, base), 2);
      c.run(0.5);
      c.audit = true;
      let worst = 0, scale = 0;
      while (c.t < 12) {
        c.step();
        const rel = Math.abs(c.residual) / c.residualScale;
        if (rel > worst) worst = rel;
        if (c.residualScale > scale) scale = c.residualScale;
      }
      add('Charge', worst < 1e-9,
        `sum of membrane current over the cable is ${worst.toExponential(1)} of the summed magnitudes, at every step of a travelling impulse`);
    }

    // 8. Refractory
    {
      const p = Object.assign({ kind: 'bare' }, base);
      const thr = HH.findThreshold(p, 'end');
      const lab = HH.pairLab(p, thr, 1.5);
      const Tc = lab.criticalInterval(1.5);
      const below = lab.trial(0.8 * Tc, 1.5);
      const late = lab.thresholdAt(100, 12);
      const ok = Tc < Infinity && !below.fired && below.peakNear < below.peak0 - 10 && Math.abs(late - 1) < 0.05;
      add('Refractory', ok,
        `shortest interval for a second impulse at 1.5 x threshold: ${f(Tc, 2)} ms. At ${f(0.8 * Tc, 2)} ms: ` +
        `peak ${f(below.peak0, 1)} mV at the site, ${f(below.peakNear, 1)} mV two length constants away, none at the far end ` +
        `(h ${f(below.h, 3)}, n ${f(below.n, 3)} at the site). Threshold at 100 ms: ${f(late, 3)} x rest`);
    }

    // 9. Myelin
    {
      const vb = bareSpeed(base, 25).speed;
      const my = myelinSpeed(base);
      const cable = my.cable;
      const delay = my.L / my.speed;
      // Count nodes above -40 mV while the impulse is mid-cable.
      const c2 = new Cable(Object.assign({}, cable.o));
      launch(c2, Object.assign({ kind: 'myelin' }, base), 2);
      const iMid = c2.nodeIdx[20];
      while (c2.t < 60 && c2.V[iMid] < 0) c2.step();
      let up = 0;
      for (const i of c2.nodeIdx) if (c2.V[i] > -40) up++;
      const conducts = (s) => {
        const q = Object.assign({ kind: 'myelin', sheath: s }, base);
        const thr = HH.findThreshold(q, 'end');
        return thr < Infinity;
      };
      let lo = 0, hi = 1;
      if (conducts(0)) hi = 0;
      else for (let k = 0; k < 8; k++) { const mid = 0.5 * (lo + hi); if (conducts(mid)) hi = mid; else lo = mid; }
      add('Myelin', my.speed > vb && up > 1,
        `bare ${f(vb * 10, 2)} m/s, myelinated ${f(my.speed * 10, 2)} m/s, ratio ${f(my.speed / vb, 1)}; ` +
        `${f(delay * 1000, 1)} us per node; ${up} nodes above -40 mV at one instant; ` +
        `conduction blocks below ${f(hi * 100, 0)} % of full sheath thickness`);
    }
    return out;
  }

  return { run };
});
