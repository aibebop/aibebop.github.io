(function () {
  'use strict';
  const HH = window.HH, NI = window.NI, K = HH.K;
  const $ = (id) => document.getElementById(id);
  const q = new URLSearchParams(location.search);

  if (q.get('check')) {
    const el = $('checks');
    document.body.classList.add('checking');
    el.textContent = 'Running self-tests…';
    setTimeout(() => {
      const res = window.HHChecks.run();
      el.innerHTML = res.map((r) =>
        `<span class="${r.pass ? 'pass' : 'fail'}">${r.pass ? 'PASS' : 'FAIL'}</span>  ${r.name}\n      ${r.detail}`).join('\n\n');
      console.log(res.map((r) => (r.pass ? 'PASS ' : 'FAIL ') + r.name + ': ' + r.detail).join('\n'));
      window.__checks = res;
    }, 30);
    return;
  }

  const W = NI.DATA_W, LEN = 9, LW = 90;
  const P = { d: 10, tempC: 6.3, sheath: 1, s: 3, interval: 8, ts: 0.25, ions: true, instr: true };
  const view = { x0: 0, span: 2.6 };
  const tracks = {};
  let shown = [], el = [0.6, 1.6], Tc = 8;
  let simT = 0, clock = 0, paused = false, frozen = false;
  let auto = true, director = true, scene = '', tau = 0, sceneDur = 10, pairT = 0;
  let ride = false, rideBlend = 0, rideFrom = 0, pending = null, marks = [];
  const RIDE_FRAC = 0.20;
  const home = { x0: 0, span: 2.6, ride: false };
  let back = null, lastTap = { t: 0, x: 0, y: 0 }, pairBase = '', stripped = false;
  const tourList = ['open', 'race', 'pair1', 'pair2', 'pair3'];
  let stage = 0;

  // Palettes for the same data. pal: resting membrane, first flush, rising, peak, open sodium
  // channel, inactivated sodium channel, open potassium channel, undershoot, sheath.
  const css = (c) => c.map((v) => Math.round(255 * Math.pow(Math.min(1, v), 1 / 2.2)));
  const THEMES = {
    // Mineral pigments on dark silk: celadon, cinnabar into gold, azurite, malachite.
    jade: {
      label: 'Jade and gold', bg: '#05080a', accent: '#f0b458',
      pal: [[0.46, 0.80, 0.68], [0.85, 0.05, 0.03], [1.0, 0.22, 0.05], [1.0, 0.62, 0.20], [1.0, 0.48, 0.12], [0.75, 0.05, 0.06], [0.13, 0.40, 1.0], [0.06, 0.72, 0.50], [0.74, 0.95, 0.88]],
      ground: { edge: [0.0022, 0.0040, 0.0058], centre: [0.008, 0.019, 0.024], mist: [0.006, 0.020, 0.022], fleck: [0.34, 0.22, 0.07], deco: true },
      ring: { stim: [0.42, 0.50, 0.46], pass: [1.0, 0.66, 0.26], step: [0.26, 0.38, 0.34], fail: [0.8, 0.10, 0.05] }
    },
    // Gold dust on black lacquer, with jade for potassium.
    lacquer: {
      label: 'Lacquer and gold', bg: '#080504', accent: '#f6c06a',
      pal: [[0.80, 0.56, 0.24], [0.85, 0.04, 0.03], [1.0, 0.14, 0.05], [1.0, 0.60, 0.26], [1.0, 0.40, 0.14], [0.55, 0.04, 0.03], [0.16, 0.80, 0.62], [0.10, 0.62, 0.50], [0.96, 0.80, 0.50]],
      ground: { edge: [0.0050, 0.0026, 0.0018], centre: [0.021, 0.010, 0.006], mist: [0.020, 0.008, 0.004], fleck: [0.40, 0.25, 0.08], deco: true },
      ring: { stim: [0.5, 0.40, 0.24], pass: [1.0, 0.70, 0.34], step: [0.36, 0.28, 0.16], fail: [0.8, 0.09, 0.04] }
    },
    ivory: {
      label: 'Ivory', bg: '#060606', accent: '#ffc27a',
      pal: [[0.93, 0.90, 0.84], [0.62, 0.10, 0.035], [1.0, 0.60, 0.20], [1.0, 0.90, 0.72], [1.0, 0.70, 0.36], [0.62, 0.10, 0.035], [0.30, 0.58, 1.0], [0.30, 0.58, 1.0], [0.92, 0.88, 0.80]],
      ground: { edge: [0.0030, 0.0030, 0.0036], centre: [0.015, 0.014, 0.014], mist: [0.024, 0.023, 0.027], fleck: [0.62, 0.58, 0.52], deco: true },
      ring: { stim: [0.5, 0.46, 0.39], pass: [0.95, 0.66, 0.32], step: [0.34, 0.33, 0.30], fail: [0.8, 0.13, 0.045] }
    }
  };
  const themeNames = Object.keys(THEMES);
  for (const t of Object.values(THEMES)) {
    t.palette = new Float32Array(t.pal.flat());
    t.rest = [237, 230, 216]; t.warm = css(t.pal[2].map((v) => v * 0.9 + 0.1)); t.hot = css(t.pal[3]); t.cool = css(t.pal[6].map((v) => v * 0.8 + 0.2));
  }
  let theme = 'jade';
  try { theme = localStorage.getItem('ni-theme') || theme; } catch (e) { /* storage unavailable */ }
  if (q.get('theme')) theme = q.get('theme');
  if (!THEMES[theme]) theme = 'jade';
  let TH = THEMES[theme];
  for (const name of themeNames) {
    const t = THEMES[name], sw = document.createElement('button'), c = (i) => `rgb(${css(t.pal[i]).join(',')})`;
    sw.className = 'swatch'; sw.dataset.theme = name; sw.setAttribute('aria-label', t.label);
    sw.dataset.name = t.label; sw.dataset.key = 'N'; sw.dataset.tip = 'A palette for the same data. N steps to the next.';
    sw.style.background = `conic-gradient(${c(0)} 0 40%, ${c(3)} 0 65%, ${c(2)} 0 80%, ${c(6)} 0)`;
    sw.onclick = () => setTheme(name);
    $('swatches').appendChild(sw);
  }
  function setTheme(name) {
    theme = name; TH = THEMES[name];
    document.documentElement.style.setProperty('--bg', TH.bg);
    document.documentElement.style.setProperty('--accent', TH.accent);
    document.querySelectorAll('.swatch').forEach((n) => n.classList.toggle('on', n.dataset.theme === name));
    try { localStorage.setItem('ni-theme', name); } catch (e) { /* storage unavailable */ }
  }

  // ---- model ------------------------------------------------------------

  function makeTrack(kind) {
    const p = { kind, radius: P.d * 0.5e-4, tempC: P.tempC, sheath: P.sheath };
    const cable = new HH.Cable(Object.assign({ length: LEN }, p));
    let thrEnd = HH.findThreshold(p, 'end'), thrMid = HH.findThreshold(p, 'mid');
    const blocked = thrEnd === Infinity;
    if (blocked) {
      const full = Object.assign({}, p, { sheath: 1 });
      thrEnd = HH.findThreshold(full, 'end'); thrMid = HH.findThreshold(full, 'mid');
    }
    const probeIdx = [];
    if (cable.nodeIdx) cable.nodeIdx.forEach((i) => probeIdx.push(i));
    else for (let x = 0.25; x < cable.length; x += 0.5) probeIdx.push(cable.indexAt(x));
    return {
      kind, cable, p, thrEnd, thrMid, blocked, z: 0,
      probeIdx, probePv: new Float32Array(probeIdx.length).fill(-65), lastDeg: -1, watch: [], passes: 0,
      hitAt: new Float32Array(probeIdx.length).fill(-9), passAt: [-9, -9],
      d0: new Float32Array(W * 4), d1: new Float32Array(W * 4), cur: {},
      ei: [0, 0], pv: [-65, -65], cross: [-1, -1], speed: 0, axMax: 1e-9,
      nodeHalf: 0, para: 0, rightOnly: true
    };
  }

  function build(which) {
    if (!which || which === 'bare') tracks.bare = makeTrack('bare');
    if (!which || which === 'myel') tracks.myel = makeTrack('myelin');
    if (!which) Tc = HH.pairLab(tracks.bare.p, tracks.bare.thrEnd, 3).criticalInterval(3);
    shown = shown.map((t) => tracks[t.kind === 'bare' ? 'bare' : 'myel']);
    place();
    setElectrodes();
  }

  function place() {
    shown.forEach((t, i) => { t.z = shown.length > 1 ? (i ? 2.6 : -2.6) : 0; });
  }

  function setElectrodes() {
    for (const t of Object.values(tracks)) {
      t.ei = el.map((x) => t.cable.indexAt(x));
      t.cross = [-1, -1];
    }
  }

  function resetAll() {
    simT = 0; marks = []; pending = null; $('sub').textContent = '';
    for (const t of Object.values(tracks)) {
      t.cable.reset(); t.pv = [-65, -65]; t.cross = [-1, -1]; t.speed = 0; t.rightOnly = true;
      t.probePv.fill(-65); t.lastDeg = -1; t.watch = [];
    }
  }

  function lambda() { return HH.lambdaRest(P.d * 0.5e-4); }

  function fire(tr, x, s, t0) {
    const c = tr.cable, lam = lambda();
    const end = x < 0.3 * lam;
    const w = 0.15 * lam;
    const t = t0 === undefined ? c.t : t0;
    c.addStim(t, HH.STIM_DUR, end ? 0 : x - w, end ? 0.3 * lam : x + w, s * (end ? tr.thrEnd : tr.thrMid));
    if (!end) tr.rightOnly = false;
    const mk = { tr, x: end ? 0.15 * lam : x, t, c: -1 };
    marks.push(mk);
    // Watch whether this stimulus starts an impulse that travels: a site inside the
    // stimulated zone, and a probe far enough away that only a real impulse reaches it.
    let site, probe;
    if (c.nodeIdx) {
      const k = Math.max(0, Math.min(c.nodeIdx.length - 1, Math.round(mk.x / c.internodeLen)));
      site = c.nodeIdx[k]; probe = c.nodeIdx[k + 3 < c.nodeIdx.length ? k + 3 : k - 3];
    } else {
      site = c.indexAt(mk.x);
      const far = (end ? 0.15 * lam : w) + lam;
      probe = c.indexAt(mk.x + far < c.length ? mk.x + far : mk.x - far);
    }
    tr.watch.push({ mk, site, probe, t0: t });
    tr.lastDeg = -1;
    return mk;
  }

  const panOf = (x) => Math.max(-0.7, Math.min(0.7, ((x - view.x0) / view.span - 0.5) * 1.4));

  // Every solver event is one note and one ripple, made at the same instant in
  // the same place, so that what is heard is always something that is seen.
  const ripples = [], lastStep = { bare: -1, myelin: -1 };
  let quiet = false;
  function emit(tr, x, ev) {
    if (quiet) return;
    if (ev.type === 'step') {
      if (clock - lastStep[tr.kind] < 0.06) return;
      lastStep[tr.kind] = clock; tr.hitAt[ev.k] = clock;
    }
    if (ev.type === 'pass') tr.passAt[ev.e] = clock;
    ev.my = tr.kind === 'myelin'; ev.pan = panOf(x);
    ripples.push({ tr, x, t: clock, type: ev.type, my: ev.my });
    if (ripples.length > 64) ripples.shift();
    if (window.__niTap) window.__niTap(ev, clock);
    if (audio && audio.ctx.state === 'running') audio.synth.play(ev);
  }

  function settle(tr, w, ok) {
    tr.watch.splice(tr.watch.indexOf(w), 1);
    w.mk.ok = ok;
    if (!ok) emit(tr, tr.cable.x[w.site], { type: 'fail' });
    if (w.mk.second && scene === 'pair') caption(pairBase + (ok ? ' The second impulse follows.' : ' Too soon: the second one dies where it began.'));
  }

  // One soft step per stretch of axon the impulse reaches: the nodes of Ranvier on
  // the myelinated fibre, a point every 5 mm on the bare one.
  function stepNote(tr, k) {
    const x = tr.cable.x[tr.probeIdx[k]], u = (x - view.x0) / view.span;
    if (u < 0 || u > 1) return;
    const my = tr.kind === 'myelin';
    const deg = my ? Math.floor(u * 10) : [0, 1, 2, 3, 4, 5, 6, 5, 4, 3, 2, 1][k % 12];
    if (my && deg === tr.lastDeg) return;
    tr.lastDeg = deg;
    emit(tr, x, { type: 'step', deg, k });
  }

  function advance(tr, target) {
    const c = tr.cable;
    let guard = 0;
    while (c.t < target && guard++ < 3000) {
      c.step();
      for (let e = 0; e < 2; e++) {
        const v = c.V[tr.ei[e]];
        if (tr.pv[e] < -20 && v >= -20) {
          tr.cross[e] = c.t;
          const o = tr.cross[1 - e];
          if (o > 0 && c.t - o < 60 && c.t > o) tr.speed = Math.abs(c.x[tr.ei[1]] - c.x[tr.ei[0]]) / (c.t - o) * 10;
          emit(tr, c.x[tr.ei[e]], { type: 'pass', e, n: tr.passes++ });
        }
        tr.pv[e] = v;
      }
      const pi = tr.probeIdx, pp = tr.probePv;
      for (let k = 0; k < pi.length; k++) {
        const v = c.V[pi[k]];
        if (pp[k] < -20 && v >= -20) stepNote(tr, k);
        pp[k] = v;
      }
      for (let k = tr.watch.length - 1; k >= 0; k--) {
        const w = tr.watch[k];
        if (c.t < w.t0) continue;
        const vs = c.V[w.site];
        if (w.base === undefined) { w.base = vs; w.peak = vs; }
        if (vs > w.peak) w.peak = vs;
        if (c.V[w.probe] >= -20) settle(tr, w, true);
        else if (c.t > w.t0 + 6 || (c.t > w.t0 + HH.STIM_DUR + 0.2 && vs < w.base + 0.35 * (w.peak - w.base))) settle(tr, w, false);
      }
    }
    return c.t;
  }

  function front(tr) {
    const c = tr.cable;
    for (let i = c.n - 1; i >= 0; i--) if (c.V[i] > -30) return c.x[i];
    return -1;
  }

  // Sample the cable onto the visible window for the renderer.
  function resample(tr) {
    const c = tr.cable, d0 = tr.d0, d1 = tr.d1, cur = tr.cur;
    const my = c.kind === 'myelin';
    const norm = 900 * (my ? c.o.nodeDensity : 1);
    if (my) {
      const lw = c.internodeLen / view.span * LW;
      tr.nodeHalf = Math.min(0.42, Math.max(0.14, 0.07 * lw)) * view.span / LW;
      tr.para = Math.min(0.5, 0.12 * lw) * view.span / LW;
    }
    let axMax = 1e-12;
    for (let j = 0; j < W; j++) {
      let x = view.x0 + (j + 0.5) / W * view.span;
      x = x < 0 ? 0 : x > c.length ? c.length : x;
      let i, V, m, h, n, node = true;
      if (my) {
        const k = Math.max(0, Math.min(c.nodeIdx.length - 1, Math.round(x / c.internodeLen)));
        node = Math.abs(x - k * c.internodeLen) < tr.nodeHalf + tr.para;
        const ni = c.nodeIdx[k];
        i = node ? ni : c.indexAt(x);
        const iv = c.indexAt(x);
        const i2 = x > c.x[iv] ? Math.min(c.n - 1, iv + 1) : Math.max(0, iv - 1);
        V = c.V[iv];
        if (i2 !== iv) V += (c.V[i2] - V) * (x - c.x[iv]) / (c.x[i2] - c.x[iv]);
        m = c.m[ni]; h = c.h[ni]; n = c.nn[ni];
      } else {
        const f = Math.min(c.n - 1.001, Math.max(0, x / c.dx - 0.5));
        i = f | 0;
        const w = f - i;
        V = c.V[i] + w * (c.V[i + 1] - c.V[i]); m = c.m[i] + w * (c.m[i + 1] - c.m[i]);
        h = c.h[i] + w * (c.h[i + 1] - c.h[i]); n = c.nn[i] + w * (c.nn[i + 1] - c.nn[i]);
      }
      c.currents(i, cur);
      const a = Math.abs(cur.iAx);
      if (a > axMax) axMax = a;
      const o = j * 4;
      d0[o] = V; d0[o + 1] = m; d0[o + 2] = h; d0[o + 3] = n;
      d1[o] = node ? cur.iNa / norm : 0; d1[o + 1] = node ? cur.iK / norm : 0;
      d1[o + 2] = node ? cur.iCap / norm : 0; d1[o + 3] = cur.iAx;
    }
  }

  // ---- camera -----------------------------------------------------------

  const POSES = {
    outside: { eye: [-6, 4, 13], tgt: [30, 0, 0], fov: 42, look: false, lim: { yaw: 0.45, back: 0.1, up: 0.4, down: 0.2, near: 0.6, far: 1.25 } },
    inside: { eye: [4.5, 0.26, 0.16], tgt: [60, 0, 0], fov: 64, look: true, lim: { yaw: 0.5, up: 0.32, down: 0.32, near: 0.6, far: 1.4 } },
    race: { eye: [-8, 10, 0], tgt: [32, 0, 0], fov: 40, look: false, lim: { yaw: 0.3, up: 0.4, down: 0.12, near: 0.7, far: 1.22 } },
    near: { eye: [-5, 3.2, 9], tgt: [16, 0, 0], fov: 40, look: false, lim: { yaw: 0.45, back: 0.1, up: 0.4, down: 0.2, near: 0.6, far: 1.25 } },
    wide: { eye: [45, 13, 54], tgt: [45, 0, 0], fov: 58, look: false, lim: { yaw: 0.6, up: 0.6, down: 0.2, near: 0.6, far: 1.25 } }
  };
  // lim bounds the user's offsets; back is the yaw allowed towards an end-on view, where the fibre thins to a streak.
  const cam = { from: POSES.outside, to: POSES.outside, t: 1, dur: 1, yaw: 0, pitch: 0, dolly: 1, name: 'outside' };
  let VP = new Float32Array(16), eye = [0, 0, 0], camR = [0, 0, 1], camU = [0, 1, 0], camF = [1, 0, 0], fovNow = 40, focus = 22;

  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
  const mix = (a, b, t) => a + (b - a) * t;
  const ease = (t) => t * t * (3 - 2 * t);

  function poseNow() {
    const w = ease(Math.min(1, cam.t)), a = cam.from, b = cam.to;
    return {
      eye: a.eye.map((v, i) => mix(v, b.eye[i], w)), tgt: a.tgt.map((v, i) => mix(v, b.tgt[i], w)),
      fov: mix(a.fov, b.fov, w), look: w > 0.5 ? b.look : a.look
    };
  }
  function setPose(name, dur) {
    cam.from = poseNow(); cam.to = POSES[name]; cam.t = dur ? 0 : 1; cam.dur = dur || 1; cam.name = name;
    if (!dur) { cam.yaw = 0; cam.pitch = 0; cam.dolly = 1; back = null; }
    $('bInside').classList.toggle('on', name === 'inside');
  }
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function clampCam() {
    const L = cam.to.lim;
    cam.yaw = clamp(cam.yaw, -(L.back || L.yaw), L.yaw); cam.pitch = clamp(cam.pitch, -L.down, L.up); cam.dolly = clamp(cam.dolly, L.near, L.far);
  }
  function clampView() {
    let len = LEN;
    for (const t of shown) len = Math.min(len, t.cable.length);
    view.span = clamp(view.span, 0.3, len);
    // Inside, the near end of the fibre must stay behind the camera.
    view.x0 = clamp(view.x0, (cam.to.look ? -0.08 * (1 - ease(Math.min(1, cam.t))) : -0.08) * view.span, len - view.span);
  }

  // Return to the scene's own framing without touching the simulation.
  function resetView() {
    back = { t: 0, yaw: cam.yaw, pitch: cam.pitch, dolly: cam.dolly, x0: view.x0, span: view.span };
    if (home.ride && !ride) { ride = true; rideFrom = view.x0; rideBlend = 0; }
  }
  function stepReset(dt) {
    if (!back) return;
    back.t = Math.min(1, back.t + dt / 0.7);
    const w = ease(back.t);
    cam.yaw = mix(back.yaw, 0, w); cam.pitch = mix(back.pitch, 0, w); cam.dolly = Math.exp(mix(Math.log(back.dolly), 0, w));
    if (!ride) view.x0 = mix(back.x0, home.x0, w);
    if (!(director && scene === 'pair3')) view.span = mix(back.span, home.span, w);
    if (back.t >= 1) back = null;
  }
  function drift() {
    if (back) return 0;
    const L = cam.to.lim;
    let d = Math.abs(cam.yaw) / L.yaw + Math.abs(cam.pitch) / L.up + Math.abs(Math.log(cam.dolly)) / Math.log(L.far);
    if (home.ride) d += ride ? 0 : 1; else if (!ride) d += Math.abs(view.x0 - home.x0) / view.span * 2;
    return d;
  }
  function spin(v, yaw, pitch, scale) {
    const rad = Math.hypot(v[0], v[1], v[2]);
    const elv = Math.max(-1.45, Math.min(1.45, Math.asin(v[1] / rad) + pitch));
    const az = Math.atan2(v[2], v[0]) + yaw;
    return [rad * scale * Math.cos(elv) * Math.cos(az), rad * scale * Math.sin(elv), rad * scale * Math.cos(elv) * Math.sin(az)];
  }

  function updateCamera(aspect) {
    const p = poseNow();
    const sway = auto ? 1 : 0.35;
    const yaw = cam.yaw + sway * 0.018 * Math.sin(clock * 0.31), pitch = cam.pitch + sway * 0.010 * Math.sin(clock * 0.23 + 1);
    let e = p.eye, t = p.tgt;
    if (p.look) {
      const v = spin(sub(t, e), yaw, pitch, 1);
      t = [e[0] + v[0], e[1] + v[1], e[2] + v[2]];
      e = [e[0] + (cam.dolly - 1) * -6, e[1], e[2]];
    } else {
      const v = spin(sub(e, t), -yaw, pitch, cam.dolly);
      e = [t[0] + v[0], t[1] + v[1], t[2] + v[2]];
    }
    eye = e; fovNow = p.fov;
    camF = norm(sub(t, e)); camR = norm(cross(camF, [0, 1, 0])); camU = cross(camR, camF);
    const f = 1 / Math.tan(p.fov * Math.PI / 360), near = 0.05, far = 400;
    const Pm = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, 2 * far * near / (near - far), 0];
    const Vm = [camR[0], camU[0], -camF[0], 0, camR[1], camU[1], -camF[1], 0, camR[2], camU[2], -camF[2], 0,
      -dot(camR, e), -dot(camU, e), dot(camF, e), 1];
    for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += Pm[k * 4 + r] * Vm[c * 4 + k];
      VP[c * 4 + r] = s;
    }
  }

  function project(p) {
    const x = VP[0] * p[0] + VP[4] * p[1] + VP[8] * p[2] + VP[12];
    const y = VP[1] * p[0] + VP[5] * p[1] + VP[9] * p[2] + VP[13];
    const w = VP[3] * p[0] + VP[7] * p[1] + VP[11] * p[2] + VP[15];
    if (w < 0.2) return null;
    return [(x / w * 0.5 + 0.5) * Wc, (0.5 - y / w * 0.5) * Hc, w];
  }
  const toWorld = (x) => (x - view.x0) / view.span * LW;

  // ---- scenes -----------------------------------------------------------

  function caption(s) {
    const c = $('caption');
    c.textContent = s; c.classList.remove('in'); void c.offsetWidth; c.classList.add('in');
  }
  function setView(x0, span) { view.x0 = home.x0 = x0 === 0 ? -0.05 * span : x0; view.span = home.span = span; }

  function startScene(name) {
    if (stripped && name !== 'stripped') { stripped = false; P.sheath = 1; build('myel'); }
    scene = name; tau = 0; ride = false; rideBlend = 0; home.ride = false; stage = 0;
    document.body.classList.remove('opening');
    let prerun = 0;
    if (name === 'stripped') { stripped = true; P.sheath = 0.04; build('myel'); }
    resetAll();
    const b = tracks.bare, m = tracks.myel;
    const k = { pair1: 0, pair2: 1, pair3: 2, relative: 1, toosoon: 2 }[name];
    if (k !== undefined) {
      pairT = [2.2, 1.05, 0.6][k] * Tc;
      shown = [b]; setView(0, k === 2 ? 2.6 : 5); el = [0.5, 1.5]; setPose('near', 0);
      P.ts = k === 1 ? 0.25 : 0.17;
      fire(b, 0, 3, 1); fire(b, 0, 3, 1 + pairT);
      pending = { tr: b, t2: 1 + pairT, T: pairT };
      sceneDur = [5.2, 5.4, 7.4][k];
      caption(`Two equal stimuli, ${pairT.toFixed(1)} ms apart. ` +
        ['The second impulse follows the first.', 'The second starts smaller and slower.',
          'Too soon. Nothing propagates.'][k]);
      scene = ['pair1', 'pair2', 'pair3'][k];
    } else if (name === 'race') {
      shown = [b, m]; setView(0, 6.4); el = [0.8, 2.8]; P.ts = 1.2; setPose('race', 0);
      fire(b, 0, 3, 0.6); fire(m, 0, 3, 0.6); sceneDur = 10;
      caption('Same axon, same temperature. On the right it is wrapped in myelin.');
    } else if (name === 'nodes') {
      shown = [m]; setView(2, 2.4); el = [2.4, 3.8]; P.ts = 0.4; setPose('outside', 0); fire(m, 0, 3, 0.2); sceneDur = 8;
      caption('The impulse does not hop. Nodes fire in turn, many at once.');
    } else if (name === 'collide') {
      shown = [b]; setView(0, 5); el = [1.2, 3.6]; P.ts = 0.25; setPose('wide', 0); fire(b, 0, 3, 0.5); fire(b, 4.9, 3, 0.5); sceneDur = 9;
      caption('Two impulses meet. Each runs into the other’s wake, and both end.');
    } else if (name === 'stripped') {
      shown = [m]; setView(0, 1.6); el = [0.3, 1.0]; P.ts = 2; setPose('near', 0); fire(m, 0, 3, 0.3); sceneDur = 8;
      caption('Sheath thinned to 4 %. The stimulus no longer reaches the next node.');
    } else if (name === 'open') {
      shown = [b]; setView(0, 2.6); el = [0.6, 1.6]; P.ts = 0.3; setPose('inside', 0); fire(b, 0, 3, 0.2); sceneDur = 10.5;
      prerun = 12;
    } else if (name === 'rest') {
      shown = [b]; setView(0, 2.6); el = [0.6, 1.6]; P.ts = 0.25; setPose('outside', 0); sceneDur = 6;
      caption('At rest. Every point is a channel, waiting.');
    } else {
      scene = 'ride';
      shown = [b]; setView(0, 2.6); el = [0.6, 1.6]; P.ts = 0.25; setPose('outside', 0); fire(b, 0, 3, 2.4); sceneDur = 12.5;
      caption('One stimulus. The impulse forms, and travels on its own.');
    }
    place();
    setElectrodes();
    syncPanel();
    if (prerun) {
      // Begin in the middle of things: inside the fibre, already riding an impulse that
      // was started a few milliseconds before the first frame.
      quiet = true; simT = prerun;
      while (b.cable.t < simT - 1e-9) advance(b, simT);
      quiet = false;
      for (const mk of marks) mk.c = 0;
      ride = home.ride = true; rideBlend = 1; rideFrom = view.x0 = front(b) - RIDE_FRAC * view.span;
      document.body.classList.add('opening');
      caption('A nerve impulse, from the inside');
      $('sub').textContent = 'You are inside an axon, travelling with the impulse. Every light is an ion channel, coloured by what the solver says it is doing.';
    }
  }

  function direct() {
    if (scene === 'open') {
      if (tau > 4.8 && stage < 1) {
        stage = 1; document.body.classList.remove('opening'); $('sub').textContent = '';
        caption('Riding with it, the wave stands still and the membrane streams through.');
      }
      if (tau > 7.4 && stage < 2) {
        stage = 2; setPose('outside', 3.6);
        caption('From outside: one impulse, running down the axon on its own.');
      }
    }
    if (scene === 'ride' && tau > 2.7 && !ride) {
      ride = home.ride = true; rideFrom = view.x0; rideBlend = 0; setPose('inside', 4.5);
      caption('From the inside, riding with it: the wave stands still, the membrane streams through.');
    }
    if (scene === 'race') P.ts = simT < 3.9 ? 1.2 : 0.3;
    if (scene === 'nodes') P.ts = front(tracks.myel) > 2.3 ? 4 : 0.4;
    if (scene === 'pair3') {
      const t2 = 1 + pairT;
      P.ts = simT < t2 - 0.15 ? 0.17 : simT < t2 + 0.9 ? 4 : 0.8;
      const z = Math.max(0, Math.min(1, (tau - 0.25) / 0.7));
      view.span = home.span = 2.6 - 1.3 * ease(z);
    }
  }

  function tick(dt) {
    clock += dt;
    cam.t = Math.min(1, cam.t + dt / cam.dur);
    if (director) {
      tau += dt;
      direct();
      if (auto && tau > sceneDur) startScene(tourList[(tourList.indexOf(scene) + 1) % tourList.length]);
    }
    if (!paused) {
      simT += dt / P.ts;
      let reached = simT;
      for (const t of shown) reached = Math.min(reached, advance(t, simT));
      simT = reached;
    }
    if (pending && simT >= pending.t2) {
      const c = pending.tr.cable, i = c.kind === 'bare' ? c.indexAt(0.15 * lambda()) : c.nodeIdx[0];
      const s = HH.steady(-65);
      $('sub').textContent = `As the second stimulus arrives, ${pending.T.toFixed(1)} ms after the first: ` +
        `${Math.round(c.h[i] * 100)} % of sodium channels are available (${Math.round(s.h * 100)} % at rest), ` +
        `potassium gate at ${c.nn[i].toFixed(2)} (${s.n.toFixed(2)} at rest).`;
      pending = null;
    }
    for (const mk of marks) if (mk.c < 0 && simT >= mk.t) { mk.c = clock; if (shown.includes(mk.tr)) emit(mk.tr, mk.x, { type: 'stim' }); }
    if (ride && shown.length) {
      const f = front(shown[0]);
      rideBlend = Math.min(1, rideBlend + dt / 2.2);
      if (f > 0) view.x0 = rideFrom + (f - RIDE_FRAC * view.span - rideFrom) * ease(rideBlend);
    }
    clampView();
    const f = shown.length ? front(shown[shown.length - 1]) : -1;
    const fd = f > 0 ? Math.hypot(toWorld(f) - eye[0], eye[1], eye[2] - shown[shown.length - 1].z) : 24;
    focus += (Math.max(4, Math.min(60, fd)) - focus) * Math.min(1, dt * 2.5);
  }

  function takeOver() {
    if (auto) caption('');
    document.body.classList.remove('opening');
    auto = false; director = false; $('bTour').classList.remove('on');
  }

  // ---- drawing ----------------------------------------------------------

  const glc = $('gl'), ov = $('ov'), ctx = ov.getContext('2d');
  const renderer = new NI.Renderer(glc);
  let Wc = 0, Hc = 0, dpr = 1, quality = 1, slow = 0, fast = 0;
  const SERIF = "'Instrument Serif', serif", SANS = "'Inter', sans-serif";
  const INK = '#ede6d8', DIM = 'rgba(237,230,216,0.48)', FAINT = 'rgba(237,230,216,0.34)', RULE = 'rgba(237,230,216,0.13)';

  function size() {
    dpr = Math.min(2, window.devicePixelRatio || 1);
    Wc = window.innerWidth; Hc = window.innerHeight;
    ov.width = Math.round(Wc * dpr); ov.height = Math.round(Hc * dpr);
    renderer.resize(Math.round(Wc * dpr * quality), Math.round(Hc * dpr * quality));
  }

  function text(s, x, y, color, font, align) {
    ctx.font = font || `400 11px ${SANS}`; ctx.fillStyle = color || DIM; ctx.textAlign = align || 'left';
    ctx.fillText(s, x, y);
  }

  const RINGS = {
    stim: { life: 0.9, r0: 1.1, r1: 1.8, w: 0.03, n: 1400 },
    pass: { life: 2.4, r0: 1.25, r1: 3.6, w: 0.07, n: 3200 },
    step: { life: 0.9, r0: 1.12, r1: 1.8, w: 0.03, n: 1200 },
    fail: { life: 0.8, r0: 2.1, r1: 1.08, w: 0.14, n: 2400 }
  };
  // A ripple lasts about as long as its note rings. A failed stimulus closes in instead of spreading.
  function rings() {
    const out = [];
    for (let i = ripples.length - 1; i >= 0; i--) {
      const rp = ripples[i], k = RINGS[rp.type];
      const u = (clock - rp.t) / (rp.type === 'step' && rp.my ? 0.5 : k.life);
      if (u >= 1) { ripples.splice(i, 1); continue; }
      if (!shown.includes(rp.tr)) continue;
      out.push({ x: rp.x, z: rp.tr.z, r: mix(k.r0, k.r1, 1 - (1 - u) * (1 - u)), a: Math.pow(1 - u, 1.5), w: k.w, n: k.n, col: TH.ring[rp.type] });
    }
    return out;
  }

  // Small marks under the fibre where the notes are: a dot at every step point of
  // the bare axon, a circle at each of the two timing points. They light when struck.
  function drawMarks() {
    if (cam.to.look) return;
    for (const tr of shown) {
      const c = tr.cable;
      const mark = (x, big, at) => {
        const u = (x - view.x0) / view.span;
        if (u < 0.03 || u > 0.92) return;
        const p = project([u * LW - camU[0] * 1.75, -camU[1] * 1.75, tr.z - camU[2] * 1.75]);
        if (!p) return;
        const s = clamp(22 / p[2], 0.45, 1.5), fade = Math.min(1, (u - 0.03) / 0.04) * Math.min(1, (0.92 - u) / 0.3);
        const lit = Math.max(0, 1 - (clock - at) / (big ? 1.8 : 0.7));
        ctx.beginPath(); ctx.arc(p[0], p[1], (big ? 3.6 : 1.5) * s * (1 + 0.5 * lit), 0, 6.2832);
        if (big) {
          ctx.globalAlpha = fade * (0.5 + 0.5 * lit); ctx.strokeStyle = lit > 0 ? TH.accent : INK; ctx.lineWidth = 1.2; ctx.stroke();
          ctx.globalAlpha = fade * lit; ctx.fillStyle = TH.accent; ctx.fill();
        } else {
          ctx.globalAlpha = fade * (0.38 + 0.62 * lit); ctx.fillStyle = lit > 0 ? TH.accent : INK; ctx.fill();
        }
      };
      if (tr.kind === 'bare') tr.probeIdx.forEach((i, k) => mark(c.x[i], false, tr.hitAt[k]));
      tr.ei.forEach((i, e) => mark(c.x[i], true, tr.passAt[e]));
    }
    ctx.globalAlpha = 1;
  }

  function lineCss(V) {
    const t = V + 65;
    if (t >= 0) {
      const u = Math.min(1, t / 105);
      const a = TH.rest, b = TH.warm, c = TH.hot;
      const w1 = Math.min(1, u * 2.2), w2 = Math.max(0, (u - 0.5) * 2);
      const o = a.map((v, i) => Math.round(mix(mix(v, b[i], w1), c[i], w2)));
      return `rgb(${o[0]},${o[1]},${o[2]})`;
    }
    const u = Math.min(1, -t / 12), a = TH.rest, b = TH.cool;
    const o = a.map((v, i) => Math.round(mix(v, b[i], u)));
    return `rgb(${o[0]},${o[1]},${o[2]})`;
  }

  function drawOverlay() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, Wc, Hc);
    const n = shown.length, rowH = 58, base = Hc - 30;
    $('words').style.bottom = (P.instr ? 30 + n * rowH + 30 : 44) + 'px';
    drawMarks();
    if (!P.instr) return;
    shown.forEach((tr, fi) => {
      const my = tr.kind === 'myelin';
      // Voltage along the visible stretch, near to far.
      const y1 = base - (n - 1 - fi) * rowH, y0 = y1 - 40, x0 = 32, x1 = Wc - 32;
      const vy = (V) => y1 - (V + 80) / 125 * (y1 - y0);
      ctx.strokeStyle = RULE; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x0, vy(-65)); ctx.lineTo(x1, vy(-65)); ctx.stroke();
      const grad = ctx.createLinearGradient(0, y0, 0, y1);
      for (let i = 0; i <= 20; i++) grad.addColorStop(i / 20, lineCss(45 - 125 * i / 20));
      ctx.strokeStyle = grad; ctx.lineWidth = 1.5; ctx.beginPath();
      const j0 = Math.max(0, Math.ceil(-view.x0 / view.span * W));
      for (let j = j0; j < W; j++) {
        const X = x0 + (j + 0.5) / W * (x1 - x0), Y = vy(tr.d0[j * 4]);
        if (j > j0) ctx.lineTo(X, Y); else ctx.moveTo(X, Y);
      }
      ctx.stroke();
      text(my ? 'myelinated' : 'bare axon', x0, y0 - 2, DIM, `400 11px ${SANS}`);
      if (tr.blocked) text('conduction blocked', x1, y0 + 6, '#ffb49a', `400 20px ${SERIF}`, 'right');
      else if (tr.speed > 0 && tr.rightOnly) text(tr.speed.toFixed(tr.speed < 10 ? 2 : 1) + ' m/s', x1, y0 + 8, INK, `400 26px ${SERIF}`, 'right');
    });
    const comp = (view.span / LW) / (P.d * 0.5e-4);
    text(`membrane potential along the visible axon, near to far  ·  ${(view.span * 10).toFixed(0)} mm in view, drawn ${comp.toFixed(0)} × shorter than it is wide  ·  ` +
      `speed timed between two points ${((el[1] - el[0]) * 10).toFixed(0)} mm apart  ·  1 ms = ${P.ts < 1 ? P.ts.toFixed(2) : P.ts.toFixed(1)} s  ·  ${P.tempC.toFixed(1)} °C  ·  axon ${P.d} µm`, 32, Hc - 10, FAINT, `400 10.5px ${SANS}`);
  }

  function draw() {
    updateCamera(Wc / Hc);
    shown.forEach(resample);
    const hb = Hc * dpr * quality;
    renderer.render({
      time: clock, vp: VP, eye, lw: LW, proj: hb / (2 * Math.tan(fovNow * Math.PI / 360)),
      focus, coc: 0.014, fog: 95, density: quality < 1 ? 0.7 : 1, ions: P.ions, exposure: 1.0,
      palette: TH.palette, ground: TH.ground, px: dpr * quality, x0: view.x0, span: view.span, rings: rings(),
      fibers: shown.map((t) => ({
        d0: t.d0, d1: t.d1, x0: view.x0, span: view.span, length: t.cable.length, z: t.z,
        myelin: t.kind === 'myelin', sheath: 0.4286 * P.sheath, lint: t.cable.internodeLen,
        nodeHalf: t.nodeHalf, para: t.para
      }))
    });
    drawOverlay();
  }

  // ---- input ------------------------------------------------------------

  // Closest approach of the pointer ray to a fibre axis.
  function pick(cx, cy) {
    const th = Math.tan(fovNow * Math.PI / 360);
    const nx = (cx / Wc * 2 - 1) * th * Wc / Hc, ny = (1 - cy / Hc * 2) * th;
    const d = norm([camF[0] + camR[0] * nx + camU[0] * ny, camF[1] + camR[1] * nx + camU[1] * ny, camF[2] + camR[2] * nx + camU[2] * ny]);
    let best = null;
    for (const tr of shown) {
      const oz = eye[2] - tr.z, den = d[1] * d[1] + d[2] * d[2];
      if (den < 1e-9) continue;
      const t = -(eye[1] * d[1] + oz * d[2]) / den;
      if (t <= 0) continue;
      const dist = Math.hypot(eye[1] + t * d[1], oz + t * d[2]);
      const x = view.x0 + (eye[0] + t * d[0]) / LW * view.span;
      if (dist < 2.2 && x > 0 && x < tr.cable.length && (!best || dist < best.dist)) best = { tr, x, dist };
    }
    return best;
  }

  // A drag anywhere that is not a control turns the camera, the open panel included.
  // Looking around never interrupts the tour; only a click on the axon does.
  let drag = null;
  window.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || !e.target.closest || e.target.closest('button, input, summary, label, a')) return;
    drag = { x: e.clientX, y: e.clientY, moved: 0, yaw: cam.yaw, pitch: cam.pitch, scene: e.target === ov };
    ov.setPointerCapture(e.pointerId);
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    drag.moved = Math.max(drag.moved, Math.abs(dx) + Math.abs(dy));
    if (drag.moved < 4) return;
    back = null;
    document.body.classList.add('dragging');
    cam.yaw = drag.yaw + dx * 0.004; cam.pitch = drag.pitch + dy * 0.004;
    clampCam();
    // Rebase so that dragging back from a limit responds at once.
    drag.yaw = cam.yaw - dx * 0.004; drag.pitch = cam.pitch - dy * 0.004;
  });
  const release = (e) => {
    if (drag && drag.moved < 4 && drag.scene && e.type === 'pointerup') {
      const now = performance.now();
      if (now - lastTap.t < 320 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 14) { lastTap.t = 0; resetView(); }
      else {
        lastTap = { t: now, x: e.clientX, y: e.clientY };
        const hit = pick(e.clientX, e.clientY);
        if (hit) { takeOver(); fire(hit.tr, hit.x, P.s); }
      }
    }
    drag = null;
    document.body.classList.remove('dragging');
  };
  window.addEventListener('pointerup', release);
  window.addEventListener('pointercancel', release);
  ov.addEventListener('wheel', (e) => {
    e.preventDefault(); back = null;
    if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
      takeOver(); ride = false;
      view.x0 += (e.deltaX || e.deltaY) * 0.0012 * view.span;
      clampView();
    } else { cam.dolly *= Math.exp(e.deltaY * 0.0012); clampCam(); }
  }, { passive: false });
  function setPaused(v) { paused = v; $('bPause').querySelector('.lb').textContent = paused ? 'Resume' : 'Pause'; $('bPause').classList.toggle('on', paused); }
  function toggleInside() { takeOver(); setPose(cam.name === 'inside' ? (shown.length > 1 ? 'race' : 'outside') : 'inside', 2.5); resetView(); }
  function stimulate() { takeOver(); shown.forEach((t) => fire(t, 0, P.s)); }
  function tour() { auto = true; director = true; setPaused(false); $('bTour').classList.add('on'); startScene('open'); }

  // A single quiet fibre, then one pulse from the near end.
  function free(kind) {
    const my = kind === 'myel';
    takeOver();
    if (stripped) { stripped = false; P.sheath = 1; build('myel'); }
    resetAll(); scene = my ? 'myel' : 'bare'; shown = [tracks[kind]]; place(); ride = home.ride = false;
    setView(0, my ? 4 : 2.6); el = my ? [0.8, 2.8] : [0.6, 1.6]; setElectrodes(); P.ts = my ? 1.2 : 0.25;
    setPose('outside', 1.2); resetView();
    fire(shown[0], 0, 3, my ? 0.5 : 1.5);
    caption(!my ? 'A bare axon. One pulse, started at the near end.'
      : P.sheath < 0.995 ? `The myelin sheath, thinned to ${(P.sheath * 100).toFixed(0)} %.` : 'The same axon, wrapped in myelin.');
    syncPanel();
  }

  // Two equal stimuli on whatever is shown, P.interval apart.
  function pairNow() {
    takeOver();
    resetAll(); scene = 'pair'; ride = home.ride = false; setPaused(false);
    if (cam.name === 'inside') setPose(shown.length > 1 ? 'race' : 'outside', 1.2);
    resetView();
    shown.forEach((t, i) => { fire(t, 0, P.s, 1); fire(t, 0, P.s, 1 + P.interval).second = i === 0; });
    pending = { tr: shown[0], t2: 1 + P.interval, T: P.interval };
    pairBase = `Two equal stimuli, ${P.interval.toFixed(1)} ms apart.`;
    caption(pairBase);
  }

  const keys = {
    ' ': stimulate, d: pairNow, i: toggleInside, t: tour, m: () => setSound(!wantSound),
    p: () => { takeOver(); setPaused(!paused); },
    1: () => free('bare'), 2: () => free('myel'),
    3: () => { takeOver(); startScene('race'); director = true; },
    c: () => { takeOver(); startScene('collide'); },
    n: () => setTheme(themeNames[(themeNames.indexOf(theme) + 1) % themeNames.length]),
    0: resetView, escape: resetView, home: resetView
  };
  window.addEventListener('keydown', (e) => {
    const tag = e.target.tagName, k = e.key.toLowerCase();
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (tag === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
    if ((tag === 'BUTTON' || tag === 'SUMMARY') && (k === ' ' || k === 'enter')) return;
    if (k === 'arrowright' || k === 'arrowleft') {
      if (tag === 'INPUT') return;
      takeOver(); ride = false; back = null; view.x0 += (k === 'arrowright' ? 0.06 : -0.06) * view.span; clampView();
    } else if (keys[k]) { if (k === ' ') e.preventDefault(); keys[k](); }
  });

  $('bTour').onclick = tour;
  $('bBare').onclick = keys[1];
  $('bMyel').onclick = keys[2];
  $('bRace').onclick = keys[3];
  $('bCollide').onclick = keys.c;
  $('bFire').onclick = stimulate;
  $('bPair').onclick = pairNow;
  $('bInside').onclick = toggleInside;
  $('bReset').onclick = resetView;
  // The sliders and the "What is real" note share the space under the console: one at a time.
  function showSliders(open) {
    $('panel').hidden = !open; $('bMore').classList.toggle('on', open); $('bMore').setAttribute('aria-expanded', open);
    if (open) $('real').open = false;
  }
  $('bMore').onclick = () => showSliders($('panel').hidden);
  $('real').addEventListener('toggle', () => { if ($('real').open) showSliders(false); });

  // Hovering or focusing anything with data-tip shows its name, key and one-line explanation
  // beside the console, level with the control.
  const tip = $('tip');
  let tipFor = null;
  function showTip(target) {
    tipFor = target;
    const head = document.createElement('b');
    head.textContent = target.dataset.name;
    if (target.dataset.key) { const k = document.createElement('kbd'); k.textContent = target.dataset.key; head.appendChild(k); }
    tip.replaceChildren(head, target.dataset.tip);
    const r = target.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight;
    const x = $('dock').getBoundingClientRect().left - w - 12, y = r.top + r.height / 2 - h / 2;
    tip.style.left = clamp(x, 8, window.innerWidth - w - 8) + 'px';
    tip.style.top = clamp(y, 8, window.innerHeight - h - 8) + 'px';
    tip.classList.add('show');
  }
  function hideTip() { tipFor = null; tip.classList.remove('show'); }
  document.querySelectorAll('[data-tip]').forEach((n) => n.setAttribute('aria-description', n.dataset.tip));
  document.addEventListener('pointerover', (e) => {
    const t = !drag && e.target.closest ? e.target.closest('[data-tip]') : null;
    if (!t) hideTip(); else if (t !== tipFor) showTip(t);
  });
  document.addEventListener('focusin', (e) => {
    const t = e.target.closest('[data-tip]');
    if (t && e.target.matches(':focus-visible')) showTip(t);
  });
  document.addEventListener('focusout', hideTip);
  window.addEventListener('pointerdown', hideTip, true);
  $('bPause').onclick = keys.p;

  const sliders = [
    ['sInt', 'oInt', () => P.interval, (v) => { P.interval = v; }, (v) => v.toFixed(1) + ' ms', 'pair'],
    ['sStr', 'oStr', () => P.s, (v) => { P.s = v; }, (v) => v.toFixed(1) + ' × threshold', false],
    ['sSh', 'oSh', () => P.sheath, (v) => { P.sheath = v; }, (v) => (v * 100).toFixed(0) + ' %', 'myel'],
    ['sT', 'oT', () => P.tempC, (v) => { P.tempC = v; }, (v) => v.toFixed(1) + ' °C', 'all'],
    ['sD', 'oD', () => P.d, (v) => { P.d = v; }, (v) => v.toFixed(1) + ' µm', 'all'],
    ['sTs', 'oTs', () => Math.log10(P.ts), (v) => { P.ts = Math.pow(10, v); }, () => '1 ms = ' + P.ts.toFixed(2) + ' s', false]
  ];
  function syncPanel() {
    for (const [s, o, get, , fmt] of sliders) { $(s).value = get(); $(o).textContent = fmt(get()); }
  }
  for (const [s, o, , set, fmt, rebuild] of sliders) {
    $(s).addEventListener('input', () => { takeOver(); const v = parseFloat($(s).value); set(v); $(o).textContent = fmt(v); });
    if (rebuild) $(s).addEventListener('change', () => {
      if (rebuild === 'pair') return pairNow();
      resetAll(); build(rebuild === 'all' ? undefined : rebuild);
      if (rebuild === 'myel') free('myel'); else shown.forEach((t) => fire(t, 0, 3, 1));
    });
  }

  // ---- sound -----------------------------------------------------------
  // A sonification, not a recording. Every note is a solver event: a stimulus (wooden
  // tap), an impulse passing a timing point (bell), reaching the next stretch of axon
  // (soft step), or a stimulus that fails to start one (dull thud). D major pentatonic.

  const PENTA = [0, 2, 4, 7, 9];
  const pitch = (base, deg) => base * Math.pow(2, Math.floor(deg / 5) + PENTA[((deg % 5) + 5) % 5] / 12);

  function makeSynth(ac) {
    const bus = ac.createGain(), lp = ac.createBiquadFilter(), send = ac.createGain();
    const lim = ac.createDynamicsCompressor(), out = ac.createGain();
    lp.type = 'lowpass'; lp.frequency.value = 3600; lp.Q.value = 0.5;
    lim.threshold.value = -16; lim.knee.value = 8; lim.ratio.value = 14; lim.attack.value = 0.003; lim.release.value = 0.3;
    send.gain.value = 0.2; out.gain.value = 0;
    bus.connect(lp); lp.connect(lim); lp.connect(send); lim.connect(out); out.connect(ac.destination);
    // Reverb: three damped feedback delays spread across the stereo field.
    [[0.113, -0.7], [0.157, 0.7], [0.211, 0]].forEach(([d, pan]) => {
      const dl = ac.createDelay(0.5), damp = ac.createBiquadFilter(), fb = ac.createGain(), p = ac.createStereoPanner();
      dl.delayTime.value = d; damp.type = 'lowpass'; damp.frequency.value = 2000; fb.gain.value = 0.5; p.pan.value = pan;
      send.connect(dl); dl.connect(damp); damp.connect(fb); fb.connect(dl); damp.connect(p); p.connect(lim);
    });

    function voice(t, pan) {
      const p = ac.createStereoPanner();
      p.pan.value = pan; p.connect(bus);
      return (f, amp, attack, tau, type) => {
        const o = ac.createOscillator(), g = ac.createGain();
        o.type = type || 'sine'; o.frequency.value = f;
        g.gain.setValueAtTime(0, t); g.gain.linearRampToValueAtTime(amp, t + attack); g.gain.setTargetAtTime(0, t + attack, tau);
        o.connect(g); g.connect(p); o.start(t); o.stop(t + attack + tau * 12);
        return o;
      };
    }

    const bed = ac.createGain(), lfo = ac.createOscillator(), depth = ac.createGain();
    bed.gain.value = 0; lfo.frequency.value = 0.07; depth.gain.value = 0.006;
    lfo.connect(depth); depth.connect(bed.gain); bed.connect(bus);
    const drones = [[73.42, 1], [110, 0.6], [146.83, 0.35], [220.4, 0.12]].map(([f, a]) => {
      const o = ac.createOscillator(), g = ac.createGain();
      o.frequency.value = f; g.gain.value = a; o.connect(g); g.connect(bed);
      return o;
    });

    const lastStep = { true: -1, false: -1 };
    return {
      start(t) {
        drones.forEach((o) => o.start(t)); lfo.start(t);
        bed.gain.setValueAtTime(0, t); bed.gain.linearRampToValueAtTime(0.022, t + 3);
        out.gain.setValueAtTime(0, t); out.gain.linearRampToValueAtTime(0.56, t + 0.3);
      },
      stop(t) { out.gain.cancelScheduledValues(t); out.gain.setValueAtTime(out.gain.value, t); out.gain.linearRampToValueAtTime(0, t + 0.3); },
      play(ev, when) {
        const t = when === undefined ? ac.currentTime + 0.02 : when;
        if (ev.type === 'pass') {
          // The near point sits left and low, the far point right and a fifth up; the myelinated fibre an octave higher.
          const deg = (ev.e ? [3, 2, 4] : [0, -1, 1])[ev.n % 3] + (ev.my ? 5 : 0);
          const f = pitch(146.83, deg), tone = voice(t, ev.e ? 0.55 : -0.55);
          tone(f, 0.2, 0.012, 0.8); tone(f * 2, 0.055, 0.012, 0.45); tone(f * 4.01, 0.018, 0.008, 0.16);
        } else if (ev.type === 'step') {
          if (t - lastStep[ev.my] < 0.06) return;
          lastStep[ev.my] = t;
          const f = pitch(ev.my ? 587.33 : 293.66, ev.deg), tone = voice(t, ev.pan);
          tone(f, ev.my ? 0.05 : 0.06, 0.006, ev.my ? 0.14 : 0.3); tone(f * 2, 0.012, 0.005, 0.07);
        } else if (ev.type === 'stim') {
          // The pluck itself: a dry wooden tap, before the string answers or does not.
          const tone = voice(t, ev.pan);
          tone(880, 0.05, 0.003, 0.02, 'triangle'); tone(1318.5, 0.02, 0.003, 0.012);
        } else if (ev.type === 'fail') {
          const tone = voice(t, ev.pan), o = tone(110, 0.2, 0.005, 0.035, 'triangle');
          o.frequency.setValueAtTime(110, t); o.frequency.exponentialRampToValueAtTime(82, t + 0.15);
          tone(55, 0.12, 0.005, 0.05);
        }
      }
    };
  }
  window.__niSynth = makeSynth;

  // Sound is off at load, because a browser will not let a page sound unasked. The tile is
  // labelled with what a click will do, and a cue beside it invites the first click.
  let audio = null, wantSound = false;
  function setSound(on) {
    wantSound = on;
    if (on && !audio) {
      const ac = new AudioContext();
      audio = { ctx: ac, synth: makeSynth(ac) };
      audio.synth.start(ac.currentTime + 0.02);
      if (ac.state !== 'running') ac.resume().catch(() => {});
    } else if (!on && audio) {
      const a = audio;
      audio = null; a.synth.stop(a.ctx.currentTime); setTimeout(() => a.ctx.close(), 400);
    }
    const b = $('bSound');
    b.classList.toggle('sounding', on); b.querySelector('.lb').textContent = on ? 'Sound off' : 'Sound on';
    if (on) b.parentNode.classList.remove('invite');
  }
  $('bSound').onclick = () => setSound(!wantSound);

  // ---- start ------------------------------------------------------------

  setTheme(theme);
  build();
  size();
  window.addEventListener('resize', size);
  const viewQ = q.get('view'), tQ = q.get('t') !== null ? parseFloat(q.get('t')) : null;
  if (viewQ) {
    auto = false;
    startScene(viewQ);
    const dflt = { rest: 1, ride: 8, race: 3.2, nodes: 2.2, relative: 3.6, toosoon: 2.35, collide: 3.3, stripped: 2 }[viewQ] || 0;
    for (let i = 0, n = Math.round((tQ === null ? dflt : tQ) * 60); i < n; i++) { updateCamera(Wc / Hc); tick(1 / 60); }
  } else {
    startScene('open');
    if (tQ !== null) for (let i = 0, n = Math.round(tQ * 60); i < n; i++) { updateCamera(Wc / Hc); tick(1 / 60); }
  }
  if (tQ !== null) { frozen = true; auto = false; director = false; }
  $('bTour').classList.toggle('on', auto);
  syncPanel();

  let last = performance.now();
  const stats = { frames: 0, t0: last };
  function loop(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    if (!frozen) tick(dt);
    stepReset(dt);
    $('bReset').classList.toggle('far', drift() > 0.6);
    draw();
    const ms = dt * 1000;
    if (ms > 22) { if (++slow > 40 && quality > 0.5) { quality -= 0.25; slow = 0; size(); } fast = 0; }
    else if (ms < 13) { slow = 0; if (++fast > 600 && quality < 1) { quality += 0.25; fast = 0; size(); } }
    stats.frames++;
    window.__ni = { fps: stats.frames / ((now - stats.t0) / 1000), scene, simT, quality, Tc };
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);
})();
