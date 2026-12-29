(function () {
  'use strict';
  const BH = (window.BH = window.BH || {});
  const PI = Math.PI;

  BH.RIN = 6;
  BH.H0 = 0.08;
  BH.MAXSTEPS = 300;
  BH.FOV_HALF = (19 * PI) / 180;

  function rk4(u, w, h, M3) {
    const k1u = w, k1w = -u + M3 * u * u;
    const ua = u + 0.5 * h * k1u;
    const k2u = w + 0.5 * h * k1w, k2w = -ua + M3 * ua * ua;
    const ub = u + 0.5 * h * k2u;
    const k3u = w + 0.5 * h * k2w, k3w = -ub + M3 * ub * ub;
    const uc = u + h * k3u;
    const k4u = w + h * k3w, k4w = -uc + M3 * uc * uc;
    return [u + (h * (k1u + 2 * k2u + 2 * k3u + k4u)) / 6, w + (h * (k1w + 2 * k2w + 2 * k3w + k4w)) / 6];
  }

  // Mirror of the GLSL integrator: u'' + u = 3 G u^2 in the ray's orbital plane, RK4 in phi.
  // kind: 0 escaped, 1 disk hit, 2 captured, 3 step budget exhausted, 4 reached phiMax.
  BH.integrate = function (u, w, G, phiNode, phiMax, rout, h0, maxSteps) {
    const M3 = 3 * G;
    h0 = h0 || BH.H0;
    const R = { kind: 3, r: 0, phi: 0, order: 0, umin: u, umax: u, u: u };
    let phi = 0;
    const N = maxSteps || BH.MAXSTEPS;
    for (let i = 0; i < N; i++) {
      let t = Math.min(1, Math.abs(1 - M3 * u) / 0.5);
      t = t * t * (3 - 2 * t);
      let h = h0 * (0.4 + 0.6 * t);
      let atNode = false, atEnd = false;
      if (phi + h >= phiNode) { h = phiNode - phi; atNode = true; }
      if (phi + h >= phiMax) { h = phiMax - phi; atNode = false; atEnd = true; }
      const [un, wn] = rk4(u, w, h, M3);
      if (un <= 0) {
        const he = (h * u) / (u - un);
        const [ue, we] = rk4(u, w, he, M3);
        R.kind = 0; R.phi = phi + he - ue / Math.min(we, -1e-12);
        break;
      }
      phi += h; u = un; w = wn;
      if (u < R.umin) R.umin = u;
      if (u > R.umax) R.umax = u;
      R.u = u;
      if (u >= 0.5) { R.kind = 2; R.phi = phi; break; }
      if (atNode) {
        const r = 1 / u;
        if (r >= BH.RIN && r <= rout) { R.kind = 1; R.r = r; R.phi = phi; break; }
        phiNode += PI; R.order++;
      }
      if (atEnd) { R.kind = 4; R.phi = phi; break; }
    }
    return R;
  };

  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];

  BH.camBasis = function (inc, az) {
    const si = Math.sin(inc), ci = Math.cos(inc), sa = Math.sin(az), ca = Math.cos(az);
    const x = [si * ca, si * sa, ci];
    const up = [-ci * ca, -ci * sa, si];
    const fwd = [-x[0], -x[1], -x[2]];
    return { x, up, fwd, right: cross(fwd, up) };
  };

  BH.makeCam = function (incDeg, az, r0, zoom, grav, rout) {
    const b = BH.camBasis((incDeg * PI) / 180, az);
    return { r0, G: grav, rout, tanFov: Math.tan(BH.FOV_HALF) / zoom, x: b.x, right: b.right, up: b.up, fwd: b.fwd, inc: incDeg, az };
  };

  // Initial data for a ray leaving the static observer at angle alpha from the hole direction,
  // in the screen direction psi (0 = right, pi/2 = up).
  BH.rayInit = function (cam, alpha, psi) {
    const G = cam.G, sf0 = Math.sqrt(1 - (2 * G) / cam.r0);
    const cp = Math.cos(psi), sp = Math.sin(psi);
    const that = [cp * cam.right[0] + sp * cam.up[0], cp * cam.right[1] + sp * cam.up[1], cp * cam.right[2] + sp * cam.up[2]];
    const sa = Math.max(Math.sin(alpha), 1e-9);
    const u0 = 1 / cam.r0;
    const w0 = (u0 * Math.cos(alpha) * sf0) / sa;
    let phiNode = Math.atan2(-cam.x[2], that[2]);
    phiNode = ((phiNode % PI) + PI) % PI;
    if (phiNode < 1e-5) phiNode += PI;
    const b = (cam.r0 * sa) / sf0;
    const Lz = -b * cross(cam.x, that)[2];
    return { u0, w0, phiNode, b, Lz, that, sf0 };
  };

  BH.gFactor = function (r, Lz, r0, G) {
    return Math.sqrt(1 - (3 * G) / r) / (Math.sqrt(1 - (2 * G) / r0) * (1 - Math.sqrt(G / (r * r * r)) * Lz));
  };

  BH.traceAngles = function (cam, alpha, psi) {
    const q = BH.rayInit(cam, alpha, psi);
    const R = BH.integrate(q.u0, q.w0, cam.G, q.phiNode, Infinity, cam.rout);
    if (R.kind === 1) R.g = BH.gFactor(R.r, q.Lz, cam.r0, cam.G);
    R.b = q.b;
    return R;
  };

  // Radius at which the ray meets the equatorial plane for the n-th time (0 if captured first, Infinity if escaped first).
  function crossingRadius(cam, alpha, psi, order) {
    const q = BH.rayInit(cam, alpha, psi);
    const R = BH.integrate(q.u0, q.w0, cam.G, Infinity, q.phiNode + order * PI, 0);
    if (R.kind === 4) return 1 / R.u;
    return R.kind === 0 ? Infinity : 0;
  }

  // Screen angle alpha at which the order-n image of disk radius Rd appears along screen direction psi.
  BH.solveImage = function (cam, psi, Rd, order) {
    let lo = 1e-4, hi = 1.45;
    for (let i = 0; i < 20; i++) {
      const mid = 0.5 * (lo + hi);
      if (crossingRadius(cam, mid, psi, order) < Rd) lo = mid; else hi = mid;
    }
    const a = 0.5 * (lo + hi);
    const r = crossingRadius(cam, a, psi, order);
    if (!(Math.abs(r - Rd) < 0.05 * Rd)) return null;
    return a;
  };

  BH.project = function (cam, alpha, psi, W, H) {
    const k = (Math.tan(alpha) / cam.tanFov) * (H / 2);
    return [W / 2 + k * Math.cos(psi), H / 2 - k * Math.sin(psi)];
  };

  // Apparent angular radius of the dark region for a static observer at r0 with mass G (sphere of radius 2 held fixed).
  BH.shadowAlpha = function (r0, G) {
    const f0 = 1 - (2 * G) / r0;
    const b = G >= 2 / 3 ? 3 * Math.sqrt(3) * G : 2 / Math.sqrt(1 - G);
    return Math.asin(Math.min(1, (b * Math.sqrt(f0)) / r0));
  };

  // Page-Thorne flux for a = 0, up to a constant: zero at the ISCO, tends to r^-3 far out.
  BH.ptFlux = function (r) {
    const x = Math.sqrt(r), s3 = Math.sqrt(3), s6 = Math.sqrt(6);
    const br = x - s6 + 0.5 * s3 * Math.log(((x + s3) * (s6 - s3)) / ((x - s3) * (s6 + s3)));
    return Math.max(br, 0) / (x * x * x * x * x * (x * x - 3));
  };
  BH.ptPeak = (function () {
    let best = 0, rb = 6;
    for (let r = 6; r < 20; r += 0.0005) { const f = BH.ptFlux(r); if (f > best) { best = f; rb = r; } }
    return { r: rb, f: best };
  })();

  // Blackbody chromaticity in linear sRGB at unit luminance, log-spaced in temperature.
  // Planck's law integrated against an analytic multi-lobe Gaussian fit of the CIE 1931 observer,
  // then balanced so that a blackbody at BB_WHITE renders neutral (the camera's white point).
  BH.BB_TMIN = 800; BH.BB_TMAX = 50000; BH.BB_N = 64; BH.BB_WHITE = 1900;
  function planckXYZ(T) {
    const g = (x, m, s1, s2) => { const t = (x - m) / (x < m ? s1 : s2); return Math.exp(-0.5 * t * t); };
    let X = 0, Y = 0, Z = 0;
    for (let l = 380; l <= 780; l += 4) {
      const B = 1e15 / (Math.pow(l, 5) * (Math.exp(1.438777e7 / (l * T)) - 1));
      X += B * (1.056 * g(l, 599.8, 37.9, 31.0) + 0.362 * g(l, 442.0, 16.0, 26.7) - 0.065 * g(l, 501.1, 20.4, 26.2));
      Y += B * (0.821 * g(l, 568.8, 46.9, 40.5) + 0.286 * g(l, 530.9, 16.3, 31.1));
      Z += B * (1.217 * g(l, 437.0, 11.8, 36.0) + 0.681 * g(l, 459.0, 26.0, 13.8));
    }
    return [X / Y, 1, Z / Y];
  }
  const mul = (m, v) => [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
  const BRADFORD = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
  const BRADFORD_INV = [0.9869929, -0.1470543, 0.1599627, 0.4323053, 0.5183603, 0.0492912, -0.0085287, 0.0400428, 0.9684867];
  const XYZ_TO_SRGB = [3.2406, -1.5372, -0.4986, -0.9689, 1.8758, 0.0415, 0.0557, -0.204, 1.057];
  BH.blackbodyTable = function () {
    const out = new Float32Array(BH.BB_N * 3);
    const src = mul(BRADFORD, planckXYZ(BH.BB_WHITE)), dst = mul(BRADFORD, [0.95047, 1, 1.08883]);
    for (let i = 0; i < BH.BB_N; i++) {
      const T = BH.BB_TMIN * Math.pow(BH.BB_TMAX / BH.BB_TMIN, i / (BH.BB_N - 1));
      const lms = mul(BRADFORD, planckXYZ(T));
      const c = mul(XYZ_TO_SRGB, mul(BRADFORD_INV, [(lms[0] * dst[0]) / src[0], (lms[1] * dst[1]) / src[1], (lms[2] * dst[2]) / src[2]]));
      const r = Math.max(c[0], 0), gg = Math.max(c[1], 0), b = Math.max(c[2], 0);
      const lum = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
      out[i * 3] = r / lum; out[i * 3 + 1] = gg / lum; out[i * 3 + 2] = b / lum;
    }
    return out;
  };

  const ss = (a, b, x) => { x = Math.min(1, Math.max(0, (x - a) / (b - a))); return x * x * x * (x * (x * 6 - 15) + 10); };
  BH.SEQ_LEN = 46;
  BH.sequence = function (t) {
    const L = BH.SEQ_LEN, s = ((t % L) + L) % L;
    const down = ss(9.5, 22, s) - ss(38.5, 45.5, s);
    return {
      grav: ss(3.6, 8.8, s) * (1 - ss(40.5, 45.2, s)),
      inc: 54 + (86.4 - 54) * down,
      r0: 60 - 21 * down,
      az: 0.55 + 0.085 * t,
      zoom: 1 + 0.32 * (ss(24, 34, s) - ss(36, 41, s)),
      labelEnv: ss(9.4, 10.4, s) * (1 - ss(15.6, 16.8, s)),
    };
  };
})();
