(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else {
    root.HH = factory();
    root.HH.factorySource = '(' + factory.toString() + ')()';
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Hodgkin & Huxley 1952, modern sign convention.
  // Units: mV, ms, cm, uF, mS, uA.
  const K = {
    Cm: 1, gNa: 120, gK: 36, gL: 0.3,
    ENa: 50, EK: -77, EL: -54.387,
    Ri: 35.4, Vrest: -65,
    // Sheath constants per unit length at g-ratio 0.7 (frog-fibre scale values):
    // 16 pF/cm and 290 Mohm*mm. Stored as k so that c = kC / ln(D/d).
    sheathKC: 16e-6 * Math.log(1 / 0.7),
    sheathKG: (1 / (290e6 * 0.1)) * 1000 * Math.log(1 / 0.7),
    F: 96485.33
  };

  function vtrap(x, y) {
    const r = x / y;
    return Math.abs(r) < 1e-6 ? y * (1 - r / 2) : x / (Math.exp(r) - 1);
  }

  function rates(V) {
    return {
      am: 0.1 * vtrap(-(V + 40), 10),
      bm: 4 * Math.exp(-(V + 65) / 18),
      ah: 0.07 * Math.exp(-(V + 65) / 20),
      bh: 1 / (1 + Math.exp(-(V + 35) / 10)),
      an: 0.01 * vtrap(-(V + 55), 10),
      bn: 0.125 * Math.exp(-(V + 65) / 80)
    };
  }

  function steady(V) {
    const r = rates(V);
    return { m: r.am / (r.am + r.bm), h: r.ah / (r.ah + r.bh), n: r.an / (r.an + r.bn) };
  }

  function phiOf(tempC) { return Math.pow(3, (tempC - 6.3) / 10); }

  function restConductance() {
    const s = steady(K.Vrest);
    return K.gNa * s.m * s.m * s.m * s.h + K.gK * Math.pow(s.n, 4) + K.gL;
  }

  // Length constant (cm) of the bare axon with gates frozen at rest.
  function lambdaRest(radius) {
    return Math.sqrt(radius / (2 * K.Ri * restConductance() * 1e-3));
  }

  function defaultDt(tempC) {
    if (tempC <= 12) return 0.005;
    if (tempC <= 24) return 0.0025;
    return 0.00125;
  }

  const tableCache = new Map();
  function getTables(tempC, dt) {
    const key = tempC + '|' + dt;
    let t = tableCache.get(key);
    if (t) return t;
    const N = 15001, V0 = -150, dV = 0.02, phi = phiOf(tempC);
    t = {
      N, V0, inv: 1 / dV,
      minf: new Float64Array(N), mexp: new Float64Array(N),
      hinf: new Float64Array(N), hexp: new Float64Array(N),
      ninf: new Float64Array(N), nexp: new Float64Array(N)
    };
    for (let i = 0; i < N; i++) {
      const r = rates(V0 + i * dV);
      const sm = r.am + r.bm, sh = r.ah + r.bh, sn = r.an + r.bn;
      t.minf[i] = r.am / sm; t.mexp[i] = Math.exp(-dt * phi * sm);
      t.hinf[i] = r.ah / sh; t.hexp[i] = Math.exp(-dt * phi * sh);
      t.ninf[i] = r.an / sn; t.nexp[i] = Math.exp(-dt * phi * sn);
    }
    if (tableCache.size > 24) tableCache.clear();
    tableCache.set(key, t);
    return t;
  }

  class Cable {
    // opts: kind 'bare' | 'myelin', length, radius (cm), tempC, dt, dx (bare),
    //       gRatio, sheath (0..1 of full thickness), nodeDensity, nodeLen,
    //       internodeLen, internodeSegs, frozen (gates held at rest)
    constructor(opts) {
      const o = Object.assign({
        kind: 'bare', length: 1, radius: 5e-4, tempC: 6.3,
        gRatio: 0.7, sheath: 1, nodeDensity: 20, nodeLen: 1e-4, internodeSegs: 10, frozen: false
      }, opts);
      if (!o.dt) o.dt = defaultDt(o.tempC);
      this.o = o;
      this.kind = o.kind;
      this.dt = o.dt;
      this.radius = o.radius;
      this.tempC = o.tempC;
      this.frozen = o.frozen;
      this.tab = getTables(o.tempC, o.dt);
      this.t = 0;
      this.stims = [];
      this.audit = false;
      this.residual = 0;
      if (o.kind === 'bare') this.buildBare(); else this.buildMyelin();
      const n = this.n;
      this.V = new Float64Array(n); this.m = new Float64Array(n);
      this.h = new Float64Array(n); this.nn = new Float64Array(n);
      this.rhs = new Float64Array(n); this.diag = new Float64Array(n);
      this.cp = new Float64Array(n); this.Vh = new Float64Array(n);
      this.stimI = new Float64Array(n);
      this.reset();
    }

    alloc(n) {
      this.n = n;
      this.x = new Float64Array(n); this.len = new Float64Array(n);
      this.area = new Float64Array(n); this.C = new Float64Array(n);
      this.gNa = new Float64Array(n); this.gK = new Float64Array(n);
      this.gL = new Float64Array(n); this.gP = new Float64Array(n);
      this.G = new Float64Array(n); this.isNode = new Uint8Array(n);
    }

    buildBare() {
      const o = this.o, a = o.radius;
      const lam = lambdaRest(a);
      const dx = o.dx || lam / 25;
      const n = Math.max(8, Math.round(o.length / dx));
      this.alloc(n);
      const d = o.length / n;
      this.dx = d;
      for (let i = 0; i < n; i++) {
        this.x[i] = (i + 0.5) * d; this.len[i] = d;
        const A = 2 * Math.PI * a * d;
        this.area[i] = A; this.C[i] = K.Cm * A;
        this.gNa[i] = K.gNa * A; this.gK[i] = K.gK * A; this.gL[i] = K.gL * A;
        this.isNode[i] = 1;
      }
      this.finishGeometry();
      this.length = o.length;
      this.nodeIdx = null;
    }

    buildMyelin() {
      const o = this.o, a = o.radius, d = 2 * a;
      const D0 = d / o.gRatio;
      const Lint = o.internodeLen || 100 * D0;
      const D = d + Math.max(0, o.sheath) * (D0 - d);
      const cAx = 2 * Math.PI * a * K.Cm;
      const gAx = 2 * Math.PI * a * K.gL;
      let c = cAx, g = gAx;
      if (D / d > 1 + 1e-6) {
        const ln = Math.log(D / d);
        const cSh = K.sheathKC / ln, gSh = K.sheathKG / ln;
        c = cAx * cSh / (cAx + cSh);
        g = gAx * gSh / (gAx + gSh);
      }
      this.sheathC = c; this.sheathG = g;
      this.internodeLen = Lint; this.fibreD = D; this.fibreD0 = D0;
      const nInter = Math.max(2, Math.round(o.length / Lint));
      const M = o.internodeSegs;
      const n = nInter * (M + 1) + 1;
      this.alloc(n);
      const seg = (Lint - o.nodeLen) / M;
      const nodeIdx = [], nodeX = [];
      let i = 0, x = 0;
      for (let k = 0; k <= nInter; k++) {
        const A = 2 * Math.PI * a * o.nodeLen;
        this.x[i] = x + o.nodeLen / 2; this.len[i] = o.nodeLen; this.area[i] = A;
        this.C[i] = K.Cm * A;
        this.gNa[i] = K.gNa * o.nodeDensity * A;
        this.gK[i] = K.gK * o.nodeDensity * A;
        this.gL[i] = K.gL * o.nodeDensity * A;
        this.isNode[i] = 1;
        nodeIdx.push(i); nodeX.push(this.x[i]);
        i++; x += o.nodeLen;
        if (k === nInter) break;
        for (let s = 0; s < M; s++) {
          this.x[i] = x + seg / 2; this.len[i] = seg;
          this.area[i] = 2 * Math.PI * a * seg;
          this.C[i] = c * seg; this.gP[i] = g * seg;
          i++; x += seg;
        }
      }
      this.nodeIdx = nodeIdx; this.nodeX = nodeX;
      this.length = x;
      this.finishGeometry();
    }

    finishGeometry() {
      const n = this.n, a = this.o.radius;
      const ga = Math.PI * a * a / K.Ri * 1000;
      for (let i = 0; i < n - 1; i++) this.G[i] = ga / (0.5 * (this.len[i] + this.len[i + 1]));
      this.G[n - 1] = 0;
      const act = [];
      for (let i = 0; i < n; i++) if (this.gNa[i] > 0) act.push(i);
      this.active = Int32Array.from(act);
    }

    reset() {
      const s = steady(K.Vrest);
      this.V.fill(K.Vrest); this.m.fill(s.m); this.h.fill(s.h); this.nn.fill(s.n);
      this.t = 0; this.stims.length = 0;
    }

    snapshot() {
      return { V: this.V.slice(), m: this.m.slice(), h: this.h.slice(), n: this.nn.slice(), t: this.t };
    }

    restore(s) {
      this.V.set(s.V); this.m.set(s.m); this.h.set(s.h); this.nn.set(s.n);
      this.t = s.t; this.stims.length = 0;
    }

    indexAt(x) {
      if (this.kind === 'bare') {
        const i = Math.floor(x / this.dx);
        return i < 0 ? 0 : i >= this.n ? this.n - 1 : i;
      }
      let lo = 0, hi = this.n - 1;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (this.x[mid] + this.len[mid] / 2 < x) lo = mid + 1; else hi = mid;
      }
      return lo;
    }

    nearestNode(x) {
      if (!this.nodeIdx) return this.indexAt(x);
      const k = Math.max(0, Math.min(this.nodeIdx.length - 1, Math.round(x / this.internodeLen)));
      return this.nodeIdx[k];
    }

    // Total current I (uA) spread by length over [x0, x1], from t0 for dur.
    addStim(t0, dur, x0, x1, I) {
      let i0 = this.indexAt(x0), i1 = this.indexAt(x1);
      if (this.kind === 'myelin') { i0 = i1 = this.nearestNode(0.5 * (x0 + x1)); }
      let L = 0;
      for (let i = i0; i <= i1; i++) L += this.len[i];
      this.stims.push({ t0, dur, i0, i1, perLen: I / L });
    }

    step() {
      const n = this.n, V = this.V, m = this.m, h = this.h, nn = this.nn;
      const dt = this.dt, tab = this.tab, act = this.active;
      const rhs = this.rhs, diag = this.diag, cp = this.cp, Vh = this.Vh, G = this.G;
      const C = this.C, gNa = this.gNa, gK = this.gK, gL = this.gL, gP = this.gP;

      if (!this.frozen) {
        const V0 = tab.V0, inv = tab.inv, top = tab.N - 1.001;
        const minf = tab.minf, mexp = tab.mexp, hinf = tab.hinf, hexp = tab.hexp;
        const ninf = tab.ninf, nexp = tab.nexp;
        for (let k = 0; k < act.length; k++) {
          const i = act[k];
          let f = (V[i] - V0) * inv;
          if (f < 0) f = 0; else if (f > top) f = top;
          const j = f | 0, w = f - j;
          let xi = minf[j] + w * (minf[j + 1] - minf[j]);
          let xe = mexp[j] + w * (mexp[j + 1] - mexp[j]);
          m[i] = xi + (m[i] - xi) * xe;
          xi = hinf[j] + w * (hinf[j + 1] - hinf[j]);
          xe = hexp[j] + w * (hexp[j + 1] - hexp[j]);
          h[i] = xi + (h[i] - xi) * xe;
          xi = ninf[j] + w * (ninf[j + 1] - ninf[j]);
          xe = nexp[j] + w * (nexp[j + 1] - nexp[j]);
          nn[i] = xi + (nn[i] - xi) * xe;
        }
      }

      const stimI = this.stimI;
      let anyStim = false;
      const tm = this.t + 0.5 * dt;
      for (let s = this.stims.length - 1; s >= 0; s--) {
        const st = this.stims[s];
        if (tm >= st.t0 + st.dur) { this.stims.splice(s, 1); continue; }
        if (tm >= st.t0) {
          if (!anyStim) { stimI.fill(0); anyStim = true; }
          for (let i = st.i0; i <= st.i1; i++) stimI[i] += st.perLen * this.len[i];
        }
      }

      // Crank-Nicolson as a backward-Euler half step followed by extrapolation.
      const kh = 2 / dt;
      const ENa = K.ENa, EK = K.EK, EL = K.EL, Vr = K.Vrest;
      for (let i = 0; i < n; i++) {
        const mi = m[i], ni = nn[i], n2 = ni * ni;
        const gna = gNa[i] * mi * mi * mi * h[i];
        const gk = gK[i] * n2 * n2;
        const ch = C[i] * kh;
        let r = ch * V[i] + gna * ENa + gk * EK + gL[i] * EL + gP[i] * Vr;
        if (anyStim) r += stimI[i];
        rhs[i] = r;
        diag[i] = ch + gna + gk + gL[i] + gP[i] + G[i] + (i > 0 ? G[i - 1] : 0);
      }
      cp[0] = -G[0] / diag[0];
      Vh[0] = rhs[0] / diag[0];
      for (let i = 1; i < n; i++) {
        const a = -G[i - 1];
        const den = diag[i] - a * cp[i - 1];
        cp[i] = -G[i] / den;
        Vh[i] = (rhs[i] - a * Vh[i - 1]) / den;
      }
      for (let i = n - 2; i >= 0; i--) Vh[i] -= cp[i] * Vh[i + 1];

      if (this.audit) {
        // Sum over the cable of capacitive plus ionic membrane current (uA).
        let sum = 0, mag = 0;
        for (let i = 0; i < n; i++) {
          const mi = m[i], ni = nn[i], n2 = ni * ni;
          const gna = gNa[i] * mi * mi * mi * h[i], gk = gK[i] * n2 * n2;
          const ic = C[i] * (2 * Vh[i] - 2 * V[i]) / dt;
          const ii = gna * (Vh[i] - ENa) + gk * (Vh[i] - EK) + gL[i] * (Vh[i] - EL) + gP[i] * (Vh[i] - Vr);
          sum += ic + ii - (anyStim ? stimI[i] : 0);
          mag += Math.abs(ic) + Math.abs(gna * (Vh[i] - ENa)) + Math.abs(gk * (Vh[i] - EK));
        }
        this.residual = sum; this.residualScale = mag;
      }

      for (let i = 0; i < n; i++) V[i] = 2 * Vh[i] - V[i];
      this.t += dt;
    }

    run(tEnd) { while (this.t < tEnd - 1e-9) this.step(); }

    // Current densities at compartment i (uA/cm^2 of axolemma). Positive = outward.
    currents(i, out) {
      const V = this.V, A = this.area[i];
      const mi = this.m[i], ni = this.nn[i];
      const iNa = this.gNa[i] * mi * mi * mi * this.h[i] * (V[i] - K.ENa) / A;
      const iK = this.gK[i] * ni * ni * ni * ni * (V[i] - K.EK) / A;
      const iL = (this.gL[i] * (V[i] - K.EL) + this.gP[i] * (V[i] - K.Vrest)) / A;
      const left = i > 0 ? this.G[i - 1] * (V[i - 1] - V[i]) : 0;
      const right = i < this.n - 1 ? this.G[i] * (V[i] - V[i + 1]) : 0;
      out.iNa = iNa; out.iK = iK; out.iL = iL;
      out.iM = (left - right) / A;
      out.iCap = out.iM - iNa - iK - iL;
      out.iAx = 0.5 * (left + right);
      return out;
    }
  }

  // ---- experiments on a short probe cable -------------------------------

  // Probe geometry in units of the resting length constant, so that results
  // carry over between diameters.
  function probeSpec(p) {
    if (p.kind === 'myelin') {
      const D0 = 2 * p.radius / (p.gRatio || 0.7);
      const L = 100 * D0;
      return {
        cable: Object.assign({}, p, { length: 24 * L }),
        stimX0: 0, stimX1: 0, farX: 16 * L, nearX: 2 * L, win: 4
      };
    }
    const lam = lambdaRest(p.radius);
    return {
      cable: Object.assign({}, p, { length: 14 * lam, dx: lam / 20 }),
      stimX0: 0, stimX1: 0.3 * lam, farX: 9 * lam, nearX: 2 * lam, lam,
      win: 0
    };
  }

  const STIM_DUR = 0.2;

  // Count upward crossings of -20 mV at index i while running to tEnd.
  function runCount(cable, i, tEnd) {
    let count = 0, prev = cable.V[i];
    while (cable.t < tEnd) {
      cable.step();
      const v = cable.V[i];
      if (prev < -20 && v >= -20) count++;
      prev = v;
    }
    return count;
  }

  function travelWindow(p) {
    const phi = phiOf(p.tempC);
    return p.kind === 'myelin' ? 3 + 6 / phi : 4 + 14 / phi;
  }

  // Resting threshold: total current (uA) of a STIM_DUR pulse at the sealed end
  // (site 'end') or in the middle (site 'mid') that just launches an impulse.
  function findThreshold(p, site) {
    const sp = probeSpec(p);
    const cable = new Cable(sp.cable);
    let x0 = sp.stimX0, x1 = sp.stimX1, far = sp.farX;
    if (site === 'mid') {
      const c = cable.length / 2, w = (sp.stimX1 - sp.stimX0) / 2;
      x0 = c - w; x1 = c + w; far = cable.length * 0.9;
    }
    const iFar = cable.kind === 'myelin' ? cable.nearestNode(far) : cable.indexAt(far);
    const tEnd = STIM_DUR + travelWindow(p);
    const fires = (I) => {
      cable.reset();
      cable.addStim(0, STIM_DUR, x0, x1, I);
      return runCount(cable, iFar, tEnd) > 0;
    };
    let hi = 1e-6;
    let guard = 0;
    while (!fires(hi) && guard++ < 40) hi *= 2;
    if (guard >= 40) return Infinity;
    let lo = hi / 2;
    for (let k = 0; k < 14; k++) {
      const mid = 0.5 * (lo + hi);
      if (fires(mid)) hi = mid; else lo = mid;
    }
    return hi;
  }

  // Paired-pulse experiment at the sealed end. Returns an object that can test
  // whether a second pulse of strength s2 (x threshold) at interval T launches
  // a second propagating impulse.
  function pairLab(p, thr, s1) {
    const sp = probeSpec(p);
    const cable = new Cable(sp.cable);
    const iFar = cable.indexAt(sp.farX);
    const iNear = cable.indexAt(sp.nearX);
    const win = travelWindow(p);
    const snaps = new Map();
    function stateAt(T) {
      const key = T.toFixed(4);
      let s = snaps.get(key);
      if (s) return s;
      // Reuse the latest earlier snapshot.
      let best = null;
      for (const v of snaps.values()) if (v.t <= T && (!best || v.t > best.t)) best = v;
      let farCount = 0;
      if (best) { cable.restore(best); farCount = best.farCount; }
      else { cable.reset(); cable.addStim(0, STIM_DUR, sp.stimX0, sp.stimX1, s1 * thr); }
      farCount += runCount(cable, iFar, T);
      s = cable.snapshot(); s.farCount = farCount;
      if (snaps.size > 200) snaps.clear();
      snaps.set(key, s);
      return s;
    }
    function trial(T, s2) {
      const s = stateAt(T);
      cable.restore(s);
      cable.addStim(cable.t, STIM_DUR, sp.stimX0, sp.stimX1, s2 * thr);
      let peak0 = -1e9, peakNear = -1e9, count = s.farCount, prev = cable.V[iFar];
      const i0 = cable.indexAt(0.5 * (sp.stimX0 + sp.stimX1));
      const tEnd = cable.t + STIM_DUR + win;
      const tNearGate = cable.t + 0.05;
      while (cable.t < tEnd) {
        cable.step();
        const v = cable.V[iFar];
        if (prev < -20 && v >= -20) count++;
        prev = v;
        if (cable.V[i0] > peak0) peak0 = cable.V[i0];
        if (cable.t > tNearGate && cable.V[iNear] > peakNear) peakNear = cable.V[iNear];
      }
      return { fired: count >= 2, peak0, peakNear, h: s.h[i0], n: s.n[i0], m: s.m[i0] };
    }
    function criticalInterval(s2) {
      let lo = 0.3, hi = 60 / Math.sqrt(phiOf(p.tempC));
      if (!trial(hi, s2).fired) return Infinity;
      for (let k = 0; k < 12; k++) {
        const mid = 0.5 * (lo + hi);
        if (trial(mid, s2).fired) hi = mid; else lo = mid;
      }
      return hi;
    }
    function thresholdAt(T, sMax) {
      if (!trial(T, sMax).fired) return Infinity;
      let lo = 0.3, hi = sMax;
      if (trial(T, lo).fired) return lo;
      for (let k = 0; k < 9; k++) {
        const mid = Math.sqrt(lo * hi);
        if (trial(T, mid).fired) hi = mid; else lo = mid;
      }
      return hi;
    }
    return { trial, criticalInterval, thresholdAt, lam: sp.lam, cable };
  }

  // Conduction speed (cm/ms) between two positions, from -20 mV upward crossings.
  function measureSpeed(cable, xa, xb, tEnd) {
    const ia = cable.kind === 'myelin' ? cable.nearestNode(xa) : cable.indexAt(xa);
    const ib = cable.kind === 'myelin' ? cable.nearestNode(xb) : cable.indexAt(xb);
    let ta = NaN, tb = NaN, pa = cable.V[ia], pb = cable.V[ib], peak = -1e9;
    while (cable.t < tEnd && !(tb === tb)) {
      cable.step();
      const va = cable.V[ia], vb = cable.V[ib];
      if (!(ta === ta) && pa < -20 && va >= -20) ta = cable.t - cable.dt * (va + 20) / (va - pa);
      if (!(tb === tb) && pb < -20 && vb >= -20) tb = cable.t - cable.dt * (vb + 20) / (vb - pb);
      if (va > peak) peak = va;
      pa = va; pb = vb;
    }
    return { speed: (cable.x[ib] - cable.x[ia]) / (tb - ta), ta, tb, peak };
  }

  return {
    K, rates, steady, phiOf, lambdaRest, restConductance, defaultDt,
    Cable, findThreshold, pairLab, measureSpeed, probeSpec, STIM_DUR, travelWindow
  };
});
