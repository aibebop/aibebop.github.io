// Structure-based (Go-type) C-alpha model of ubiquitin with Langevin dynamics.
// Reduced units: length in angstrom, energy in units of the contact depth eps, mass 1.
(function (global) {
  'use strict';

  function mulberry32(seed) {
    let a = seed >>> 0;
    return function () {
      a = (a + 0x6D2B79F5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeGauss(rand) {
    let spare = 0, has = false;
    return function () {
      if (has) { has = false; return spare; }
      let u, v, s;
      do { u = rand() * 2 - 1; v = rand() * 2 - 1; s = u * u + v * v; } while (s >= 1 || s === 0);
      const m = Math.sqrt(-2 * Math.log(s) / s);
      spare = v * m; has = true;
      return u * m;
    };
  }

  function dihedral(p, i, j, k, l) {
    const b1x = p[j*3]-p[i*3], b1y = p[j*3+1]-p[i*3+1], b1z = p[j*3+2]-p[i*3+2];
    const b2x = p[k*3]-p[j*3], b2y = p[k*3+1]-p[j*3+1], b2z = p[k*3+2]-p[j*3+2];
    const b3x = p[l*3]-p[k*3], b3y = p[l*3+1]-p[k*3+1], b3z = p[l*3+2]-p[k*3+2];
    const n1x = b1y*b2z-b1z*b2y, n1y = b1z*b2x-b1x*b2z, n1z = b1x*b2y-b1y*b2x;
    const n2x = b2y*b3z-b2z*b3y, n2y = b2z*b3x-b2x*b3z, n2z = b2x*b3y-b2y*b3x;
    const b2l = Math.sqrt(b2x*b2x+b2y*b2y+b2z*b2z);
    const m1x = n1y*b2z-n1z*b2y, m1y = n1z*b2x-n1x*b2z, m1z = n1x*b2y-n1y*b2x;
    const x = n1x*n2x+n1y*n2y+n1z*n2z;
    const y = (m1x*n2x+m1y*n2y+m1z*n2z) / b2l;
    return Math.atan2(y, x);
  }

  function angle(p, i, j, k) {
    const ax = p[i*3]-p[j*3], ay = p[i*3+1]-p[j*3+1], az = p[i*3+2]-p[j*3+2];
    const bx = p[k*3]-p[j*3], by = p[k*3+1]-p[j*3+1], bz = p[k*3+2]-p[j*3+2];
    const c = (ax*bx+ay*by+az*bz) / Math.sqrt((ax*ax+ay*ay+az*az)*(bx*bx+by*by+bz*bz));
    return Math.acos(Math.max(-1, Math.min(1, c)));
  }

  function Sim(data, opts) {
    opts = opts || {};
    const N = this.N = data.nres;
    this.data = data;
    const nat = this.nat = new Float64Array(data.ca);
    // centre native
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < N; i++) { cx += nat[i*3]; cy += nat[i*3+1]; cz += nat[i*3+2]; }
    cx /= N; cy /= N; cz /= N;
    for (let i = 0; i < N; i++) { nat[i*3] -= cx; nat[i*3+1] -= cy; nat[i*3+2] -= cz; }

    this.kb = 100; this.ka = 20; this.kd1 = 1.0; this.kd3 = 0.5;
    this.eps = 1.0; this.sigRep = 4.0;
    this.gamma = opts.gamma != null ? opts.gamma : 0.5;
    this.dt = opts.dt || 0.01;
    this.T = opts.T != null ? opts.T : 0.8;
    this.holdStill = opts.holdStill !== false;

    this.b0 = new Float64Array(N - 1);
    for (let i = 0; i < N - 1; i++) {
      const dx = nat[i*3+3]-nat[i*3], dy = nat[i*3+4]-nat[i*3+1], dz = nat[i*3+5]-nat[i*3+2];
      this.b0[i] = Math.sqrt(dx*dx+dy*dy+dz*dz);
    }
    this.a0 = new Float64Array(N - 2);
    for (let i = 0; i < N - 2; i++) this.a0[i] = angle(nat, i, i+1, i+2);
    this.d0 = new Float64Array(N - 3);
    for (let i = 0; i < N - 3; i++) this.d0[i] = dihedral(nat, i, i+1, i+2, i+3);

    const C = data.contacts;
    this.nc = C.length;
    this.ci = new Int32Array(C.length); this.cj = new Int32Array(C.length);
    this.cr0 = new Float64Array(C.length);
    this.isNative = new Uint8Array(N * N);
    for (let c = 0; c < C.length; c++) {
      const i = C[c][0], j = C[c][1];
      this.ci[c] = i; this.cj[c] = j;
      const dx = nat[i*3]-nat[j*3], dy = nat[i*3+1]-nat[j*3+1], dz = nat[i*3+2]-nat[j*3+2];
      this.cr0[c] = Math.sqrt(dx*dx+dy*dy+dz*dz);
      this.isNative[i*N+j] = 1; this.isNative[j*N+i] = 1;
    }
    // pairs |i-j|>=3 that are not native: repulsion only
    const rp = [];
    for (let i = 0; i < N; i++) for (let j = i + 3; j < N; j++) if (!this.isNative[i*N+j]) rp.push(i, j);
    this.rep = new Int32Array(rp);

    this.x = new Float64Array(N * 3);
    this.v = new Float64Array(N * 3);
    this.f = new Float64Array(N * 3);
    this.ext = new Float64Array(N * 3); // external forces (pulling)
    this.contactQ = new Float32Array(C.length); // smoothed per-contact formation 0..1
    this.time = 0;
    this.steps = 0;
    this.seed(opts.seed != null ? opts.seed : 1);
    this.setStretched();
  }

  Sim.prototype.seed = function (s) {
    this.rand = mulberry32(s * 2654435761 + 12345);
    this.gauss = makeGauss(this.rand);
  };

  // Fully extended zig-zag chain along x, using native bond lengths.
  Sim.prototype.setStretched = function () {
    const N = this.N, x = this.x;
    let px = 0;
    for (let i = 0; i < N; i++) {
      x[i*3] = px; x[i*3+1] = (i % 2) * 1.2; x[i*3+2] = 0;
      if (i < N - 1) px += Math.sqrt(this.b0[i] * this.b0[i] - 1.44);
    }
    let cx = px / 2;
    for (let i = 0; i < N; i++) x[i*3] -= cx;
    this.thermalize();
    this.computeForces();
  };

  Sim.prototype.setNative = function () {
    this.x.set(this.nat);
    this.thermalize();
    this.computeForces();
  };

  Sim.prototype.thermalize = function () {
    const s = Math.sqrt(this.T);
    for (let k = 0; k < this.v.length; k++) this.v[k] = s * this.gauss();
  };

  Sim.prototype.computeForces = function () {
    const N = this.N, x = this.x, f = this.f;
    f.set(this.ext);
    let E = 0;
    // bonds
    const kb = this.kb;
    for (let i = 0; i < N - 1; i++) {
      const j = i + 1;
      const dx = x[j*3]-x[i*3], dy = x[j*3+1]-x[i*3+1], dz = x[j*3+2]-x[i*3+2];
      const r = Math.sqrt(dx*dx+dy*dy+dz*dz);
      const dr = r - this.b0[i];
      E += kb * dr * dr;
      const g = -2 * kb * dr / r;
      f[j*3] += g*dx; f[j*3+1] += g*dy; f[j*3+2] += g*dz;
      f[i*3] -= g*dx; f[i*3+1] -= g*dy; f[i*3+2] -= g*dz;
    }
    // angles
    const ka = this.ka;
    for (let a = 0; a < N - 2; a++) {
      const i = a, j = a + 1, k = a + 2;
      const ax = x[i*3]-x[j*3], ay = x[i*3+1]-x[j*3+1], az = x[i*3+2]-x[j*3+2];
      const bx = x[k*3]-x[j*3], by = x[k*3+1]-x[j*3+1], bz = x[k*3+2]-x[j*3+2];
      const la = Math.sqrt(ax*ax+ay*ay+az*az), lb = Math.sqrt(bx*bx+by*by+bz*bz);
      let c = (ax*bx+ay*by+az*bz) / (la*lb);
      if (c > 0.99999) c = 0.99999; if (c < -0.99999) c = -0.99999;
      const th = Math.acos(c);
      const d = th - this.a0[a];
      E += ka * d * d;
      // dE/dth * dth/dc ; dth/dc = -1/sin
      const pre = 2 * ka * d / Math.sqrt(1 - c*c);
      // dc/dA = (B/(la lb) - c A/la^2)
      const fix = pre * (bx/(la*lb) - c*ax/(la*la)), fiy = pre * (by/(la*lb) - c*ay/(la*la)), fiz = pre * (bz/(la*lb) - c*az/(la*la));
      const fkx = pre * (ax/(la*lb) - c*bx/(lb*lb)), fky = pre * (ay/(la*lb) - c*by/(lb*lb)), fkz = pre * (az/(la*lb) - c*bz/(lb*lb));
      f[i*3] += fix; f[i*3+1] += fiy; f[i*3+2] += fiz;
      f[k*3] += fkx; f[k*3+1] += fky; f[k*3+2] += fkz;
      f[j*3] -= fix + fkx; f[j*3+1] -= fiy + fky; f[j*3+2] -= fiz + fkz;
    }
    // dihedrals
    const k1 = this.kd1, k3 = this.kd3;
    for (let d = 0; d < N - 3; d++) {
      const i = d, j = d + 1, k = d + 2, l = d + 3;
      const b1x = x[j*3]-x[i*3], b1y = x[j*3+1]-x[i*3+1], b1z = x[j*3+2]-x[i*3+2];
      const b2x = x[k*3]-x[j*3], b2y = x[k*3+1]-x[j*3+1], b2z = x[k*3+2]-x[j*3+2];
      const b3x = x[l*3]-x[k*3], b3y = x[l*3+1]-x[k*3+1], b3z = x[l*3+2]-x[k*3+2];
      const mx = b1y*b2z-b1z*b2y, my = b1z*b2x-b1x*b2z, mz = b1x*b2y-b1y*b2x;
      const nx = b2y*b3z-b2z*b3y, ny = b2z*b3x-b2x*b3z, nz = b2x*b3y-b2y*b3x;
      const m2 = mx*mx+my*my+mz*mz, n2 = nx*nx+ny*ny+nz*nz;
      if (m2 < 1e-8 || n2 < 1e-8) continue;
      const b2l = Math.sqrt(b2x*b2x+b2y*b2y+b2z*b2z);
      const px = my*b2z-mz*b2y, py = mz*b2x-mx*b2z, pz = mx*b2y-my*b2x;
      const phi = Math.atan2((px*nx+py*ny+pz*nz)/b2l, mx*nx+my*ny+mz*nz);
      const dphi = phi - this.d0[d];
      E += k1 * (1 - Math.cos(dphi)) + k3 * (1 - Math.cos(3 * dphi));
      const dEdphi = k1 * Math.sin(dphi) + 3 * k3 * Math.sin(3 * dphi);
      // Blondel-Karplus / Bekker forces
      const fi = -dEdphi * b2l / m2;
      const fl = dEdphi * b2l / n2;
      const Fix = fi*mx, Fiy = fi*my, Fiz = fi*mz;
      const Flx = fl*nx, Fly = fl*ny, Flz = fl*nz;
      const b22 = b2l * b2l;
      const s1 = (b1x*b2x+b1y*b2y+b1z*b2z) / b22;
      const s3 = (b3x*b2x+b3y*b2y+b3z*b2z) / b22;
      const Tx = s3*Flx - s1*Fix, Ty = s3*Fly - s1*Fiy, Tz = s3*Flz - s1*Fiz;
      f[i*3] += Fix; f[i*3+1] += Fiy; f[i*3+2] += Fiz;
      f[l*3] += Flx; f[l*3+1] += Fly; f[l*3+2] += Flz;
      f[j*3] += -Fix + Tx; f[j*3+1] += -Fiy + Ty; f[j*3+2] += -Fiz + Tz;
      f[k*3] += -Flx - Tx; f[k*3+1] += -Fly - Ty; f[k*3+2] += -Flz - Tz;
    }
    // native contacts, 12-10
    const eps = this.eps;
    for (let c = 0; c < this.nc; c++) {
      const i = this.ci[c], j = this.cj[c];
      const dx = x[j*3]-x[i*3], dy = x[j*3+1]-x[i*3+1], dz = x[j*3+2]-x[i*3+2];
      const r2 = dx*dx+dy*dy+dz*dz;
      const s2 = this.cr0[c] * this.cr0[c] / r2;
      const s10 = s2*s2*s2*s2*s2, s12 = s10 * s2;
      E += eps * (5 * s12 - 6 * s10);
      const g = eps * 60 * (s12 - s10) / r2; // -dE/dr / r
      f[j*3] += g*dx; f[j*3+1] += g*dy; f[j*3+2] += g*dz;
      f[i*3] -= g*dx; f[i*3+1] -= g*dy; f[i*3+2] -= g*dz;
    }
    // non-native repulsion
    const rep = this.rep, sr2 = this.sigRep * this.sigRep, cut2 = sr2 * 4;
    for (let p = 0; p < rep.length; p += 2) {
      const i = rep[p], j = rep[p+1];
      const dx = x[j*3]-x[i*3], dy = x[j*3+1]-x[i*3+1], dz = x[j*3+2]-x[i*3+2];
      const r2 = dx*dx+dy*dy+dz*dz;
      if (r2 > cut2) continue;
      const s2 = sr2 / r2, s6 = s2*s2*s2, s12 = s6*s6;
      E += eps * s12;
      const g = eps * 12 * s12 / r2;
      f[j*3] += g*dx; f[j*3+1] += g*dy; f[j*3+2] += g*dz;
      f[i*3] -= g*dx; f[i*3+1] -= g*dy; f[i*3+2] -= g*dz;
    }
    this.E = E;
  };

  // BAOAB Langevin step
  Sim.prototype.step = function (n) {
    const N3 = this.N * 3, x = this.x, v = this.v, f = this.f, dt = this.dt;
    for (let s = 0; s < n; s++) {
      const c1 = Math.exp(-this.gamma * dt), c2 = Math.sqrt((1 - c1 * c1) * Math.max(this.T, 0));
      for (let k = 0; k < N3; k++) { v[k] += 0.5 * dt * f[k]; x[k] += 0.5 * dt * v[k]; }
      for (let k = 0; k < N3; k++) v[k] = c1 * v[k] + c2 * this.gauss();
      for (let k = 0; k < N3; k++) x[k] += 0.5 * dt * v[k];
      this.computeForces();
      for (let k = 0; k < N3; k++) v[k] += 0.5 * dt * f[k];
      if (this.holdStill) this.removeRigidMotion();
      this.steps++;
    }
    this.time += n * dt;
  };

  // Remove net translation and rotation of the whole chain, so it stays put and does not tumble.
  Sim.prototype.removeRigidMotion = function () {
    const N = this.N, x = this.x, v = this.v;
    let cx = 0, cy = 0, cz = 0, vx = 0, vy = 0, vz = 0;
    for (let i = 0; i < N; i++) { cx += x[i*3]; cy += x[i*3+1]; cz += x[i*3+2]; vx += v[i*3]; vy += v[i*3+1]; vz += v[i*3+2]; }
    cx /= N; cy /= N; cz /= N; vx /= N; vy /= N; vz /= N;
    let Lx = 0, Ly = 0, Lz = 0, a = 0, b = 0, c = 0, d = 0, e = 0, f = 0;
    for (let i = 0; i < N; i++) {
      const rx = x[i*3] - cx, ry = x[i*3+1] - cy, rz = x[i*3+2] - cz;
      const ux = v[i*3] - vx, uy = v[i*3+1] - vy, uz = v[i*3+2] - vz;
      Lx += ry * uz - rz * uy; Ly += rz * ux - rx * uz; Lz += rx * uy - ry * ux;
      a += ry * ry + rz * rz; d += rx * rx + rz * rz; f += rx * rx + ry * ry;
      b -= rx * ry; c -= rx * rz; e -= ry * rz;
    }
    // inertia tensor [[a,b,c],[b,d,e],[c,e,f]]
    const A = d * f - e * e, B = c * e - b * f, C = b * e - c * d;
    const det = a * A + b * B + c * C;
    let wx = 0, wy = 0, wz = 0;
    const tr = a + d + f;
    if (det > 1e-9 * tr * tr * tr) {
      wx = (A * Lx + B * Ly + C * Lz) / det;
      wy = (B * Lx + (a * f - c * c) * Ly + (b * c - a * e) * Lz) / det;
      wz = (C * Lx + (b * c - a * e) * Ly + (a * d - b * b) * Lz) / det;
    }
    for (let i = 0; i < N; i++) {
      const rx = x[i*3] - cx, ry = x[i*3+1] - cy, rz = x[i*3+2] - cz;
      v[i*3] -= vx + wy * rz - wz * ry; v[i*3+1] -= vy + wz * rx - wx * rz; v[i*3+2] -= vz + wx * ry - wy * rx;
    }
  };

  Sim.prototype.Q = function () {
    const x = this.x;
    let q = 0;
    for (let c = 0; c < this.nc; c++) {
      const i = this.ci[c], j = this.cj[c];
      const dx = x[j*3]-x[i*3], dy = x[j*3+1]-x[i*3+1], dz = x[j*3+2]-x[i*3+2];
      if (dx*dx+dy*dy+dz*dz < 1.44 * this.cr0[c] * this.cr0[c]) q++;
    }
    return q / this.nc;
  };

  // per-contact formed flags into out (Uint8Array), returns Q
  Sim.prototype.contactState = function (out) {
    const x = this.x;
    let q = 0;
    for (let c = 0; c < this.nc; c++) {
      const i = this.ci[c], j = this.cj[c];
      const dx = x[j*3]-x[i*3], dy = x[j*3+1]-x[i*3+1], dz = x[j*3+2]-x[i*3+2];
      const on = dx*dx+dy*dy+dz*dz < 1.44 * this.cr0[c] * this.cr0[c];
      out[c] = on ? 1 : 0; q += on;
    }
    return q / this.nc;
  };

  Sim.prototype.Rg = function () {
    const N = this.N, x = this.x;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < N; i++) { cx += x[i*3]; cy += x[i*3+1]; cz += x[i*3+2]; }
    cx /= N; cy /= N; cz /= N;
    let s = 0;
    for (let i = 0; i < N; i++) { const dx = x[i*3]-cx, dy = x[i*3+1]-cy, dz = x[i*3+2]-cz; s += dx*dx+dy*dy+dz*dz; }
    return Math.sqrt(s / N);
  };

  Sim.prototype.nativeRg = function () {
    const N = this.N, x = this.nat;
    let s = 0;
    for (let i = 0; i < N; i++) s += x[i*3]*x[i*3] + x[i*3+1]*x[i*3+1] + x[i*3+2]*x[i*3+2];
    return Math.sqrt(s / N);
  };

  Sim.mulberry32 = mulberry32;
  global.GoSim = Sim;
  if (typeof module !== 'undefined') module.exports = Sim;
})(typeof window !== 'undefined' ? window : globalThis);
