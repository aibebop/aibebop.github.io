(function () {
  'use strict';
  const D = window.UBQ;
  const N = D.nres;
  const qs = new URLSearchParams(location.search);
  const SEED = qs.has('seed') ? (parseInt(qs.get('seed'), 10) || 0) : 1;
  const T_FOLD = 0.7, T_MELT = 1.5, T_F = 1.05;
  const TICK_STEPS = 150, TICK_HZ = 60, SUB = 5;

  // ---------- simulation ----------
  const sim = new GoSim(D, { seed: SEED, T: 1.6, gamma: 0.1, dt: 0.01 });
  function loosen() { sim.setStretched(); sim.T = 1.6; sim.step(1500); sim.T = T_FOLD; }
  loosen();

  // residue classes from the HELIX / SHEET records of the PDB file
  const elem = new Array(N).fill('C'), elemId = new Int32Array(N).fill(-1);
  D.helices.forEach(([a, b], k) => { for (let r = a; r <= b; r++) { elem[r - 1] = (b - a < 6) ? 'G' : 'H'; elemId[r - 1] = k; } });
  D.strands.forEach(([a, b], k) => { for (let r = a; r <= b; r++) { elem[r - 1] = 'E'; elemId[r - 1] = 100 + k; } });
  const strandEnds = D.strands.map(([a, b]) => b - 1);
  const local = Array.from({ length: N }, () => []);
  const contactKind = new Uint8Array(sim.nc); // 0 other, 1 helix, 2 sheet
  for (let c = 0; c < sim.nc; c++) {
    const i = sim.ci[c], j = sim.cj[c];
    if ((elem[i] === 'H' || elem[i] === 'G') && elemId[i] === elemId[j]) { local[i].push(c); local[j].push(c); contactKind[c] = 1; }
    else if (elem[i] === 'E' && elem[j] === 'E') { local[i].push(c); local[j].push(c); contactKind[c] = 2; }
  }
  for (let c = 0; c < sim.nc; c++) for (const r of [sim.ci[c], sim.cj[c]]) if (local[r].length === 0 || local[r].fallback) { local[r].fallback = true; local[r].push(c); }

  // What is drawn: positions averaged over the fast thermal vibration, so the picture is steady.
  const disp = Float64Array.from(sim.x), tickMean = new Float64Array(N * 3);
  function snapDisplay() { disp.set(sim.x); }

  const formed = new Uint8Array(sim.nc);
  const sForm = new Float32Array(N);
  let Q = 0, Rg = sim.Rg();

  // ---------- run state ----------
  let tick = 0, paused = false;
  let settled = false, settleTicks = 0; // the run stops by itself once the fold is complete and calm
  let stretch = null; // {ticks, axis, center, L0}
  let drag = null; // {res, target:[x,y,z], plane}
  let atomAlpha = 0, foldedTicks = 0, Qs = 0, atomsWanted = false;
  let manualT = T_FOLD; // the temperature only ever follows the user's setting
  let shownT = T_FOLD, shownMT = T_FOLD, shownTick = 0, instrDirty = true;

  // ---------- history: every simulated moment is kept and can be shown again ----------
  const REC = 2, MAX_FRAMES = 5400;
  const hist = [];
  let cursor = 0;
  const reviewing = () => cursor < hist.length - 1;
  function makeFrame() {
    return {
      tick, x: Float32Array.from(sim.x), disp: Float64Array.from(disp), sForm: Float32Array.from(sForm), formed: Uint8Array.from(formed),
      Q, Qs, Rg, T: sim.T, mT: manualT, atomAlpha, atomsWanted, foldedTicks, settled, settleTicks,
      cam: [cam.target[0], cam.target[1], cam.target[2], cam.radius, cam.radiusGoal, cam.dist, cam.distGoal],
    };
  }
  function record(force) {
    if (!force && tick % REC) return;
    const last = hist[hist.length - 1];
    if (last && last.tick === tick) hist[hist.length - 1] = makeFrame();
    else hist.push(makeFrame());
    if (hist.length > MAX_FRAMES) hist.splice(0, 600);
    cursor = hist.length - 1;
    instrDirty = true;
  }
  // Show a recorded moment (fractional index blends two neighbours). At the last frame this restores the live state exactly.
  function showAt(c) {
    cursor = Math.max(0, Math.min(hist.length - 1, c));
    const i0 = Math.floor(cursor), a = hist[i0], b = hist[Math.min(hist.length - 1, i0 + 1)], u = cursor - i0;
    const near = u < 0.5 ? a : b, mix = (p, q) => p + (q - p) * u;
    for (let k = 0; k < N * 3; k++) disp[k] = mix(a.disp[k], b.disp[k]);
    for (let i = 0; i < N; i++) sForm[i] = mix(a.sForm[i], b.sForm[i]);
    formed.set(near.formed);
    Q = near.Q; Rg = mix(a.Rg, b.Rg); atomAlpha = mix(a.atomAlpha, b.atomAlpha);
    shownT = mix(a.T, b.T); shownMT = near.mT; shownTick = mix(a.tick, b.tick);
    Qs = a.Qs; atomsWanted = a.atomsWanted; foldedTicks = a.foldedTicks; settled = a.settled; settleTicks = a.settleTicks;
    for (let c3 = 0; c3 < 3; c3++) cam.target[c3] = mix(a.cam[c3], b.cam[c3]);
    cam.radius = mix(a.cam[3], b.cam[3]); cam.radiusGoal = a.cam[4]; cam.dist = mix(a.cam[5], b.cam[5]); cam.distGoal = a.cam[6];
    instrDirty = true;
  }
  // Continue the simulation from the moment being shown; what came after it is dropped.
  function branch() {
    const i = Math.round(cursor), f = hist[i];
    hist.length = i + 1;
    showAt(i);
    sim.x.set(f.x); sim.T = f.T; sim.thermalize();
    manualT = f.mT; tick = f.tick; stretch = null;
  }

  function phaseLabel() {
    if (drag) return 'pulling ' + resLabel(drag.res);
    if (stretch && !reviewing()) return 'stretching the chain';
    const s = shownT > T_F ? (Q < 0.25 ? 'melted' : 'melting') : Q > 0.9 ? 'folded' : Q > 0.6 ? 'folding' : 'searching';
    if (reviewing()) return 'replay · ' + s;
    if (paused) return settled && Q > 0.9 ? 'folded, at rest' : s + ', paused';
    return s;
  }

  function doTick() {
    tick++;
    sim.T += (manualT - sim.T) * 0.06;

    sim.ext.fill(0);
    if (drag && drag.target) {
      const i = drag.res, k = 1.0;
      let fx = k * (drag.target[0] - sim.x[i*3]), fy = k * (drag.target[1] - sim.x[i*3+1]), fz = k * (drag.target[2] - sim.x[i*3+2]);
      const m = Math.hypot(fx, fy, fz), cap = 30;
      if (m > cap) { fx *= cap / m; fy *= cap / m; fz *= cap / m; }
      sim.ext[i*3] = fx; sim.ext[i*3+1] = fy; sim.ext[i*3+2] = fz;
      drag.tension = m;
    }
    if (stretch) {
      stretch.ticks++;
      const L = stretch.L0 + (stretch.L1 - stretch.L0) * Math.min(1, stretch.ticks / 70);
      for (const [i, sgn] of [[0, -1], [N - 1, 1]]) {
        for (let c = 0; c < 3; c++) {
          const tgt = stretch.center[c] + sgn * stretch.axis[c] * L / 2;
          sim.ext[i*3+c] = Math.max(-40, Math.min(40, 0.6 * (tgt - sim.x[i*3+c])));
        }
      }
      if (stretch.ticks > 100) stretch = null;
    }
    tickMean.fill(0);
    for (let s = 0; s < SUB; s++) {
      sim.step(TICK_STEPS / SUB);
      for (let k = 0; k < N * 3; k++) tickMean[k] += sim.x[k] / SUB;
    }
    // the picture eases to a stop as the folded state settles
    const ease = Math.max(0, Math.min(1, settleTicks / 50));
    const ka = (drag || stretch) ? 0.3 : 0.14 * (1 - 0.8 * ease);
    for (let k = 0; k < N * 3; k++) disp[k] += (tickMean[k] - disp[k]) * ka;

    Q = sim.contactState(formed);
    Rg = sim.Rg();
    for (let i = 0; i < N; i++) {
      const L = local[i]; let f = 0;
      for (let k = 0; k < L.length; k++) f += formed[L[k]];
      const raw = L.length ? f / L.length : 0;
      sForm[i] += (raw - sForm[i]) * 0.05;
    }
    Qs += (Q - Qs) * 0.06;
    const disturbed = !!drag || !!stretch || sim.T > 0.95;
    if (Qs > 0.9 && !disturbed) foldedTicks++; else foldedTicks = 0;
    if (foldedTicks > 40) atomsWanted = true;
    if (disturbed || Qs < 0.8) atomsWanted = false;
    const want = atomsWanted ? 1 : 0;
    atomAlpha += (want - atomAlpha) * (want ? 0.028 : 0.14);
    if (atomAlpha < 0.002) atomAlpha = 0;
    if (disturbed || Qs < 0.8) settled = false;
    const calm = atomsWanted && atomAlpha > 0.97 && !settled;
    settleTicks = calm ? settleTicks + 1 : Math.min(0, settleTicks);
    cameraTick();
    shownT = sim.T; shownMT = manualT; shownTick = tick;
    if (settleTicks > 50) { settled = true; settleTicks = 0; record(true); setPaused(true); }
    else record(false);
    if (window.Sound) Sound.tick(Q, sim.T, drag ? drag.tension : 0, atomAlpha);
  }
  // one sixtieth of a second: replay recorded frames up to the last one, then simulate
  function advance() {
    if (!reviewing()) { doTick(); return; }
    showAt(Math.min(hist.length - 1, cursor + 1 / REC));
    if (window.Sound) Sound.tick(Q, shownT, 0, atomAlpha);
    if (!reviewing() && settled) setPaused(true);
  }

  // ---------- camera ----------
  const cam = { az: 0.55, el: 0.26, zoom: 1, target: [0, 0, 0], radius: 30, radiusGoal: 30, dist: 120, distGoal: 120, auto: true, fov: 26 * Math.PI / 180, aspect: 16 / 9 };
  function centroidAndRadius() {
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < N; i++) { cx += disp[i*3]; cy += disp[i*3+1]; cz += disp[i*3+2]; }
    cx /= N; cy /= N; cz /= N;
    let r = 0;
    for (let i = 0; i < N; i++) r = Math.max(r, Math.hypot(disp[i*3] - cx, disp[i*3+1] - cy, disp[i*3+2] - cz));
    return [cx, cy, cz, r + 3];
  }
  function cameraTick(snap) {
    const [cx, cy, cz, r] = centroidAndRadius();
    if (drag && !snap) return; // keep the frame still while a residue is being pulled
    const k = snap ? 1 : 0.04;
    cam.target[0] += (cx - cam.target[0]) * k; cam.target[1] += (cy - cam.target[1]) * k; cam.target[2] += (cz - cam.target[2]) * k;
    // lighting and shadow volume: only re-size when the chain really changes size
    const rr = Math.max(r, 20);
    if (snap || rr > cam.radiusGoal * 0.98 || rr < cam.radiusGoal * 0.8) cam.radiusGoal = rr * 1.06;
    cam.radius += (cam.radiusGoal - cam.radius) * (snap ? 1 : 0.06);
    // distance that keeps every residue inside the frame, from the current view direction
    // The same from every side, so turning the view never changes the zoom.
    const ty = Math.tan(cam.fov / 2) * 0.74, tx = ty * cam.aspect * 0.78;
    const ce = Math.cos(cam.el), se = Math.abs(Math.sin(cam.el));
    let need = 0;
    for (let i = 0; i < N; i++) {
      const rxz = Math.hypot(disp[i*3] - cx, disp[i*3+2] - cz), ay = Math.abs(disp[i*3+1] - cy);
      need = Math.max(need, Math.max(rxz / tx, (ay * ce + rxz * se) / ty) + 0.3 * (rxz + ay));
    }
    need = Math.max(need + 8, 80);
    if (snap || need > cam.distGoal * 1.02 || need < cam.distGoal * 0.82) cam.distGoal = need * 1.08;
    cam.dist += (cam.distGoal - cam.dist) * (snap ? 1 : 0.05);
    if (cam.auto) cam.az += 0.04 / TICK_HZ; // slow turn, only until the first input
  }
  function camEye(aspect) {
    cam.aspect = aspect;
    const d = cam.dist * cam.zoom;
    return [cam.target[0] + d * Math.cos(cam.el) * Math.sin(cam.az), cam.target[1] + d * Math.sin(cam.el), cam.target[2] + d * Math.cos(cam.el) * Math.cos(cam.az)];
  }

  // ---------- rendering state ----------
  const canvas = document.getElementById('view');
  let R;
  try { R = new Renderer(canvas); R.initScene(D); }
  catch (e) { document.getElementById('fail').textContent = 'This page needs WebGL2. ' + e.message.split('\n')[0]; document.getElementById('fail').hidden = false; throw e; }

  const COL = {
    C: [0.50, 0.46, 0.39], H: [0.78, 0.22, 0.13], G: [0.86, 0.48, 0.10], E: [0.10, 0.34, 0.66],
  };
  const W = new Float32Array(N), H = new Float32Array(N), SH = new Float32Array(N), SM = new Float32Array(N);
  const RC = new Float32Array(N * 4), FLIP = new Uint8Array(N), ARROW = new Float32Array(N);
  for (let i = 0; i < N; i++) FLIP[i] = (elem[i] === 'H' || elem[i] === 'G') ? 0 : 1;
  const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  function residueLook() {
    for (let i = 0; i < N; i++) {
      const e = elem[i];
      const s = e === 'C' ? 0 : smooth(0.2, 0.8, sForm[i]);
      let w0 = 0.42, h0 = 0.42;
      let w1 = e === 'H' ? 1.35 : e === 'G' ? 0.95 : e === 'E' ? 1.2 : 0.42;
      let h1 = e === 'C' ? 0.42 : 0.3;
      if (e === 'E' && strandEnds.includes(i)) { w1 = 0.42; h1 = 0.42; }
      W[i] = w0 + (w1 - w0) * s; H[i] = h0 + (h1 - h0) * s;
      SH[i] = 1 + (0.4 - 1) * s;
      SM[i] = e === 'E' ? s * 0.9 : 0;
      const base = COL.C, tc = COL[e];
      const dim = 0.85 + 0.15 * s;
      for (let c = 0; c < 3; c++) RC[i*4+c] = (base[c] + (tc[c] - base[c]) * s) * dim;
      RC[i*4+3] = 0.55 - 0.2 * s;
      ARROW[i] = 0;
    }
    for (const e of strandEnds) ARROW[e] = smooth(0.2, 0.8, sForm[e - 1]);
    if (drag) { for (let c = 0; c < 3; c++) RC[drag.res*4+c] = [1.0, 0.86, 0.55][c]; }
  }

  let hover = -1;
  const LIGHT = (() => { const v = [-0.4, 1.0, 0.32], l = Math.hypot(...v); return v.map(c => c / l); })();
  let scale = 1, lastFit = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);
  let atomsOn = true, atomVis = 1; // the user's choice to see the full-atom structure, and its fade

  function draw() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    const bw = Math.max(1, Math.round(cw * dpr)), bh = Math.max(1, Math.round(ch * dpr));
    if (canvas.width !== bw || canvas.height !== bh) { canvas.width = bw; canvas.height = bh; }
    R.resize(Math.max(1, Math.round(bw * scale)), Math.max(1, Math.round(bh * scale)));
    residueLook();
    if (atomAlpha > 0) lastFit = kabsch(D.ca, disp, N);
    atomVis += ((atomsOn ? 1 : 0) - atomVis) * 0.16;
    if (Math.abs((atomsOn ? 1 : 0) - atomVis) < 0.004) atomVis = atomsOn ? 1 : 0;
    const eye = camEye(cw / ch);
    const markers = [];
    if (drag) markers.push({ p: [disp[drag.res*3], disp[drag.res*3+1], disp[drag.res*3+2]], r: 1.15, color: [1.0, 0.78, 0.42] });
    else if (hover >= 0) markers.push({ p: [disp[hover*3], disp[hover*3+1], disp[hover*3+2]], r: 0.95, color: [0.95, 0.9, 0.8] });
    let tether = null;
    if (drag && drag.target) {
      tether = { a: [disp[drag.res*3], disp[drag.res*3+1], disp[drag.res*3+2]], b: drag.target, r: 0.12, color: [1.0, 0.78, 0.42] };
      markers.push({ p: drag.target, r: 0.45, color: [1.0, 0.78, 0.42] });
    }
    R.render({
      x: disp, w: W, h: H, col: RC, shape: SH, smoothW: SM, flipOK: FLIP, arrowEnd: ARROW,
      cam: { eye, target: cam.target, fov: cam.fov }, center: cam.target, radius: cam.radius,
      lightDir: LIGHT, floorY: cam.target[1] - cam.radius * 0.95,
      atomAlpha: atomAlpha * atomVis * 0.7, fit: lastFit, markers, tether, time: tick / TICK_HZ,
    });
    updateOverlay(cw, ch);
  }

  // ---------- projection helpers ----------
  function project(p, cw, ch) {
    const m = R.lastVP;
    const x = m[0]*p[0] + m[4]*p[1] + m[8]*p[2] + m[12], y = m[1]*p[0] + m[5]*p[1] + m[9]*p[2] + m[13];
    const z = m[2]*p[0] + m[6]*p[1] + m[10]*p[2] + m[14], w = m[3]*p[0] + m[7]*p[1] + m[11]*p[2] + m[15];
    return [(x / w * 0.5 + 0.5) * cw, (1 - (y / w * 0.5 + 0.5)) * ch, z / w];
  }
  function pick(mx, my) {
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    let best = -1, bd = 1e9;
    for (let i = 0; i < N; i++) {
      const s = project([disp[i*3], disp[i*3+1], disp[i*3+2]], cw, ch);
      const d = Math.hypot(s[0] - mx, s[1] - my) + s[2] * 6;
      if (Math.hypot(s[0] - mx, s[1] - my) < 26 && d < bd) { bd = d; best = i; }
    }
    return best;
  }
  function rayAt(mx, my) {
    const cw = canvas.clientWidth, ch = canvas.clientHeight;
    const inv = GLM.inv(R.lastVP);
    const nx = mx / cw * 2 - 1, ny = 1 - my / ch * 2;
    const un = (x, y, z) => { const w = inv[3]*x + inv[7]*y + inv[11]*z + inv[15]; return [(inv[0]*x + inv[4]*y + inv[8]*z + inv[12]) / w, (inv[1]*x + inv[5]*y + inv[9]*z + inv[13]) / w, (inv[2]*x + inv[6]*y + inv[10]*z + inv[14]) / w]; };
    const a = un(nx, ny, -1), b = un(nx, ny, 1);
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]; const l = Math.hypot(...d);
    return { o: a, d: d.map(c => c / l) };
  }
  const AA = { ALA: 'Ala', ARG: 'Arg', ASN: 'Asn', ASP: 'Asp', CYS: 'Cys', GLN: 'Gln', GLU: 'Glu', GLY: 'Gly', HIS: 'His', ILE: 'Ile', LEU: 'Leu', LYS: 'Lys', MET: 'Met', PHE: 'Phe', PRO: 'Pro', SER: 'Ser', THR: 'Thr', TRP: 'Trp', TYR: 'Tyr', VAL: 'Val' };
  function resLabel(i) { return (AA[D.resName[i]] || D.resName[i]) + (i + 1); }

  // ---------- overlay: labels, instruments ----------
  const $ = id => document.getElementById(id);
  const labelEls = {
    n: $('lab-n'), c: $('lab-c'), helix: $('lab-helix'), sheet: $('lab-sheet'), res: $('lab-res'),
  };
  let labelsOn = true;
  function placeLabel(el, p, cw, ch, show, dx, dy, line) {
    if (!show) { el.style.opacity = 0; if (line) line.style.opacity = 0; return; }
    const s = project(p, cw, ch);
    dx = dx || 0; dy = dy || 0;
    const x = s[0] + dx, y = Math.max(100, Math.min(ch - 150, s[1] + dy));
    el.style.opacity = (s[0] < 0 || s[0] > cw || s[1] < 0 || s[1] > ch) ? 0 : 1;
    const ax = dx < 0 ? '-100%' : '0%';
    el.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(${line ? (dx < 0 ? 'calc(-100% - 5px)' : '5px') : ax}, -50%)`;
    if (line) {
      const l = Math.hypot(dx, dy) || 1;
      line.setAttribute('x1', (s[0] + dx / l * 7).toFixed(1)); line.setAttribute('y1', (s[1] + dy / l * 7).toFixed(1));
      line.setAttribute('x2', x.toFixed(1)); line.setAttribute('y2', y.toFixed(1));
      line.style.opacity = el.style.opacity;
    }
  }
  function avgPos(a, b) { const p = [0, 0, 0]; for (let i = a; i <= b; i++) for (let c = 0; c < 3; c++) p[c] += disp[i*3+c] / (b - a + 1); return p; }
  function radialOffset(p, cw, ch, amt) {
    const s = project(p, cw, ch), c = project(cam.target, cw, ch);
    let dx = s[0] - c[0], dy = s[1] - c[1]; const l = Math.hypot(dx, dy) || 1;
    return [dx / l * amt, dy / l * amt];
  }
  const qCanvas = $('spark'), qctx = qCanvas.getContext('2d');
  const mapCanvas = $('cmap'), mctx = mapCanvas.getContext('2d');
  const mapImg = mctx.createImageData(N, N);
  let helixOn = false, sheetOn = false;
  // timeline: the fraction of native contacts over the whole run, warm where the chain was above its folding temperature
  const tlCanvas = $('tl'), tctx = tlCanvas.getContext('2d'), scrub = $('scrub');
  function drawTimeline() {
    const w = Math.max(1, tlCanvas.clientWidth), h = Math.max(1, tlCanvas.clientHeight);
    if (tlCanvas.width !== w || tlCanvas.height !== h) { tlCanvas.width = w; tlCanvas.height = h; }
    const head = hist.length - 1;
    scrub.max = Math.max(1, head);
    scrub.value = head < 1 ? 1 : cursor;
    tctx.clearRect(0, 0, w, h);
    const xc = head < 1 ? w : cursor / head * w;
    for (let px = 0; px < w; px++) {
      const f = hist[Math.round(px / Math.max(1, w - 1) * head)];
      const y = Math.round(h - 2 - f.Qs * (h - 6)), past = px <= xc, hot = f.T > T_F;
      tctx.fillStyle = hot ? `rgba(208,100,63,${past ? 0.5 : 0.2})` : `rgba(233,227,216,${past ? 0.4 : 0.1})`;
      tctx.fillRect(px, y, 1, h - y);
      tctx.fillStyle = hot ? `rgba(226,128,86,${past ? 0.95 : 0.4})` : `rgba(233,227,216,${past ? 0.9 : 0.28})`;
      tctx.fillRect(px, y, 1, 1);
    }
    const sec = t => (t / TICK_HZ).toFixed(1);
    $('tl-time').textContent = reviewing() ? sec(shownTick) + ' / ' + sec(hist[head].tick) + ' s' : sec(shownTick) + ' s';
  }
  function updateOverlay(cw, ch) {
    const L = labelsOn;
    const pN = [disp[0], disp[1], disp[2]], pC = [disp[(N-1)*3], disp[(N-1)*3+1], disp[(N-1)*3+2]];
    let o = radialOffset(pN, cw, ch, 46); placeLabel(labelEls.n, pN, cw, ch, L, o[0], o[1], $('ln-n'));
    o = radialOffset(pC, cw, ch, 46); placeLabel(labelEls.c, pC, cw, ch, L, o[0], o[1], $('ln-c'));
    const hs = (sForm[26] + sForm[30]) / 2;
    const ph = avgPos(22, 33); o = radialOffset(ph, cw, ch, 150);
    helixOn = hs > 0.62 ? true : hs < 0.4 ? false : helixOn;
    placeLabel(labelEls.helix, ph, cw, ch, L && helixOn, o[0], o[1], $('ln-helix'));
    const ss = (sForm[3] + sForm[13] + sForm[66]) / 3;
    const pe = avgPos(11, 15); o = radialOffset(pe, cw, ch, 150);
    sheetOn = ss > 0.62 ? true : ss < 0.4 ? false : sheetOn;
    placeLabel(labelEls.sheet, pe, cw, ch, L && sheetOn, o[0], o[1], $('ln-sheet'));
    const hr = drag ? drag.res : hover;
    if (hr >= 0) { labelEls.res.textContent = resLabel(hr); placeLabel(labelEls.res, [disp[hr*3], disp[hr*3+1], disp[hr*3+2]], cw, ch, true, 22, -26); }
    else labelEls.res.style.opacity = 0;

    if (!instrDirty) return;
    instrDirty = false;
    $('q-val').textContent = Q.toFixed(2);
    $('rg-val').textContent = Rg.toFixed(1);
    $('t-val').textContent = shownT.toFixed(2);
    $('phase').textContent = phaseLabel();
    $('temp').value = shownMT.toFixed(2);
    $('btn-heat').textContent = shownMT > T_F ? 'Cool it down' : 'Heat it up';
    $('btn-atoms').disabled = atomAlpha < 0.02;
    drawTimeline();
    // sparkline: the last four seconds before the moment shown
    const sw = qCanvas.width, sh = qCanvas.height;
    qctx.clearRect(0, 0, sw, sh);
    qctx.strokeStyle = 'rgba(232,226,214,0.18)'; qctx.lineWidth = 1;
    qctx.beginPath(); qctx.moveTo(0, sh * 0.1 + 0.5); qctx.lineTo(sw, sh * 0.1 + 0.5); qctx.stroke();
    qctx.strokeStyle = '#e8c69a'; qctx.lineWidth = 1.5 * (window.devicePixelRatio > 1 ? 2 : 1);
    qctx.beginPath();
    const n = 120, i1 = Math.round(cursor);
    for (let k = 0; k < n; k++) {
      const f = hist[i1 - (n - 1) + k];
      const x = k / (n - 1) * sw, y = sh - (f ? f.Q : 0) * sh * 0.9 - 1;
      if (k === 0) qctx.moveTo(x, y); else qctx.lineTo(x, y);
    }
    qctx.stroke();
    // contact map: upper = native contacts (lit when formed), lower = current C-alpha distances
    const px = mapImg.data;
    for (let i = 0; i < N; i++) for (let j = 0; j < i; j++) {
      const dx = disp[i*3] - disp[j*3], dy = disp[i*3+1] - disp[j*3+1], dz = disp[i*3+2] - disp[j*3+2];
      const d = Math.sqrt(dx*dx + dy*dy + dz*dz);
      const v = i - j < 3 ? 0.15 : Math.max(0, Math.min(1, (13 - d) / 8));
      const o2 = (i * N + j) * 4;
      px[o2] = 30 + v * 150; px[o2+1] = 30 + v * 140; px[o2+2] = 32 + v * 120; px[o2+3] = 255;
      const o1 = (j * N + i) * 4;
      px[o1] = 22; px[o1+1] = 22; px[o1+2] = 24; px[o1+3] = 255;
    }
    for (let i = 0; i < N; i++) { const o3 = (i * N + i) * 4; px[o3] = px[o3+1] = px[o3+2] = 70; px[o3+3] = 255; }
    for (let c = 0; c < sim.nc; c++) {
      const i = sim.ci[c], j = sim.cj[c], o1 = (i * N + j) * 4;
      const col = contactKind[c] === 1 ? [222, 98, 70] : contactKind[c] === 2 ? [84, 150, 214] : [226, 214, 190];
      const f = formed[c] ? 1 : 0.22;
      px[o1] = col[0] * f; px[o1+1] = col[1] * f; px[o1+2] = col[2] * f;
    }
    mctx.putImageData(mapImg, 0, 0);
  }

  // ---------- input ----------
  function setPaused(p) {
    paused = p; instrDirty = true;
    $('btn-pause').textContent = p ? 'Play' : 'Pause';
  }
  function noteInput() { cam.auto = false; }
  // The user acts on the molecule: go on from the moment shown, and run.
  function engage() {
    noteInput();
    if (reviewing()) branch();
    settled = false; settleTicks = -60;
    if (paused) setPaused(false);
  }
  function togglePlay() {
    noteInput();
    setPaused(!paused);
  }
  $('btn-pause').addEventListener('click', togglePlay);
  // Start again from the loose chain: same seed, so the same fold as at load. The view angle is kept.
  function restart() {
    noteInput();
    sim.seed(SEED); sim.T = 1.6; sim.setStretched(); loosen(); sim.ext.fill(0);
    drag = null; stretch = null; tick = 0; settled = false; settleTicks = 0;
    atomAlpha = 0; foldedTicks = 0; Qs = 0; atomsWanted = false;
    manualT = shownT = shownMT = T_FOLD; shownTick = 0;
    snapDisplay(); sForm.fill(0); formed.fill(0); Q = 0; Rg = sim.Rg(); helixOn = sheetOn = false;
    hist.length = 0;
    cameraTick(true);
    record(true);
    setPaused(false);
  }
  $('btn-restart').addEventListener('click', restart);
  // taking hold of the timeline stops the run; moving it shows any earlier moment
  const holdTimeline = () => { noteInput(); if (!reviewing() && hist[hist.length - 1].tick !== tick) record(true); setPaused(true); };
  scrub.addEventListener('pointerdown', holdTimeline);
  scrub.addEventListener('input', () => { holdTimeline(); showAt(parseFloat(scrub.value)); });
  let orbit = null;
  canvas.addEventListener('pointerdown', e => {
    noteInput();
    canvas.setPointerCapture(e.pointerId);
    const r = pick(e.offsetX, e.offsetY);
    if (r >= 0) {
      engage();
      const p = [disp[r*3], disp[r*3+1], disp[r*3+2]];
      drag = { res: r, plane: p, target: p.slice(), tension: 0 };
      if (window.Sound) Sound.grab();
    } else orbit = { x: e.clientX, y: e.clientY, az: cam.az, el: cam.el };
    canvas.classList.add('grabbing');
  });
  canvas.addEventListener('pointermove', e => {
    if (drag) {
      noteInput();
      const ray = rayAt(e.offsetX, e.offsetY);
      const eye = camEye(canvas.clientWidth / canvas.clientHeight);
      const n = [cam.target[0] - eye[0], cam.target[1] - eye[1], cam.target[2] - eye[2]]; const l = Math.hypot(...n);
      const nn = n.map(c => c / l);
      const denom = nn[0]*ray.d[0] + nn[1]*ray.d[1] + nn[2]*ray.d[2];
      const t = ((drag.plane[0]-ray.o[0])*nn[0] + (drag.plane[1]-ray.o[1])*nn[1] + (drag.plane[2]-ray.o[2])*nn[2]) / denom;
      drag.target = [ray.o[0] + ray.d[0]*t, ray.o[1] + ray.d[1]*t, ray.o[2] + ray.d[2]*t];
    } else if (orbit) {
      noteInput();
      cam.az = orbit.az - (e.clientX - orbit.x) * 0.006;
      cam.el = Math.max(-0.15, Math.min(1.1, orbit.el + (e.clientY - orbit.y) * 0.005));
    } else {
      hover = pick(e.offsetX, e.offsetY);
      canvas.style.cursor = hover >= 0 ? 'grab' : 'default';
    }
  });
  const endDrag = () => { if (drag && window.Sound) Sound.release(); drag = null; orbit = null; instrDirty = true; canvas.classList.remove('grabbing'); };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('pointerleave', () => { hover = -1; });
  canvas.addEventListener('wheel', e => { e.preventDefault(); noteInput(); cam.zoom = Math.max(0.45, Math.min(2.2, cam.zoom * Math.exp(e.deltaY * 0.0012))); }, { passive: false });

  function setTemperature(t) { engage(); manualT = shownMT = Math.max(0.3, Math.min(1.6, t)); instrDirty = true; }
  $('temp').addEventListener('input', e => setTemperature(parseFloat(e.target.value)));
  const toggleHeat = () => setTemperature(shownMT > T_F ? T_FOLD : T_MELT);
  $('btn-heat').addEventListener('click', toggleHeat);
  function doStretch() {
    engage();
    let ax = [sim.x[(N-1)*3] - sim.x[0], sim.x[(N-1)*3+1] - sim.x[1], sim.x[(N-1)*3+2] - sim.x[2]];
    let l = Math.hypot(...ax); if (l < 1) { ax = [1, 0, 0]; l = 1; }
    const [cx, cy, cz] = centroidAndRadius();
    stretch = { ticks: 0, axis: ax.map(c => c / l), center: [cx, cy, cz], L0: l, L1: 165 };
    if (window.Sound) Sound.stretch();
  }
  $('btn-stretch').addEventListener('click', doStretch);
  // each of these buttons names what a click will do, not the current state
  function setLabels(on) { labelsOn = on; $('btn-labels').textContent = on ? 'Labels off' : 'Labels on'; }
  $('btn-labels').addEventListener('click', () => { noteInput(); setLabels(!labelsOn); });
  function setAtoms(on) { atomsOn = on; $('btn-atoms').textContent = on ? 'Atoms off' : 'Atoms on'; }
  const toggleAtoms = () => { noteInput(); if (!$('btn-atoms').disabled) setAtoms(!atomsOn); };
  $('btn-atoms').addEventListener('click', toggleAtoms);
  $('btn-sound').addEventListener('click', () => {
    const on = Sound.toggle();
    $('btn-sound').textContent = on ? 'Sound off' : 'Enable sound';
    $('btn-sound').dataset.on = on ? 'true' : 'false';
  });
  window.addEventListener('keydown', e => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target.tagName === 'INPUT' && e.target.type === 'range' && (e.key.startsWith('Arrow'))) return;
    const k = e.key.toLowerCase();
    if (k === ' ' || k === 's') { e.preventDefault(); doStretch(); }
    else if (k === 'p') togglePlay();
    else if (k === 'r') restart();
    else if (k === 'h') toggleHeat();
    else if (k === 'a') toggleAtoms();
    else if (k === 'l') { noteInput(); setLabels(!labelsOn); }
    else if (k === 'arrowleft') { noteInput(); cam.az -= 0.12; }
    else if (k === 'arrowright') { noteInput(); cam.az += 0.12; }
    else if (k === 'arrowup') { noteInput(); cam.el = Math.min(1.1, cam.el + 0.08); }
    else if (k === 'arrowdown') { noteInput(); cam.el = Math.max(-0.15, cam.el - 0.08); }
    else if (k === '+' || k === '=') setTemperature(shownMT + 0.05);
    else if (k === '-') setTemperature(shownMT - 0.05);
  });

  // ---------- reproducible states ----------
  const run = (done, max) => { let n = 0; while (!done() && n++ < max) doTick(); };
  const VIEWS = {
    stretched: () => { sim.setStretched(); sim.T = T_FOLD; snapDisplay(); Q = sim.contactState(formed); Rg = sim.Rg(); hist.length = 0; },
    folding: () => run(() => Q >= 0.55, 6000),
    folded: () => run(() => settled, 9000),
    melted: () => { run(() => settled, 9000); manualT = T_MELT; for (let k = 0; k < 280; k++) doTick(); },
  };
  cam.aspect = Math.max(0.3, innerWidth / Math.max(1, innerHeight));
  const view = qs.get('view');
  const tParam = qs.has('t') ? Math.max(0, parseFloat(qs.get('t')) || 0) : null;
  cameraTick(true);
  record(true);
  if (view && VIEWS[view]) {
    VIEWS[view]();
    for (let k = 0; k < 400; k++) { cameraTick(); }
    cameraTick(true);
    record(true);
    setPaused(true);
  } else if (tParam !== null) {
    const n = Math.round(tParam * TICK_HZ);
    for (let k = 0; k < n && !paused; k++) doTick();
    setPaused(true);
  } else {
    doTick();
  }

  // ---------- main loop ----------
  let last = performance.now(), acc = 0, ema = 16.7, slowFor = 0, fastFor = 0, scaleCap = 1, raisedAt = -1e9;
  const stats = window.__stats = { fps: 60, scale: 1, frames: 0 };
  let fpsT0 = performance.now(), fpsN = 0;
  function frame(now) {
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (!paused) {
      acc += dt;
      let n = 0;
      while (!paused && acc >= 1 / TICK_HZ - 1e-4 && n < 3) { advance(); acc -= 1 / TICK_HZ; n++; }
      if (n === 3 || paused) acc = 0;
    }
    draw();
    ema = ema * 0.92 + dt * 1000 * 0.08;
    if (ema > 20) { slowFor++; fastFor = 0; } else if (ema < 17.6) { fastFor++; slowFor = 0; } else { slowFor = 0; fastFor = 0; }
    if (slowFor > 30 && scale > 0.5) { scale = Math.max(0.5, scale - 0.1); slowFor = 0; if (now - raisedAt < 15000) scaleCap = scale; }
    if (fastFor > 300 && scale < scaleCap) { scale = Math.min(scaleCap, scale + 0.1); fastFor = 0; raisedAt = now; }
    fpsN++;
    if (now - fpsT0 > 1000) { stats.fps = fpsN * 1000 / (now - fpsT0); fpsN = 0; fpsT0 = now; }
    stats.scale = scale; stats.frames++; stats.Q = Q; stats.Rg = Rg; stats.T = sim.T; stats.phase = phaseLabel(); stats.tick = tick; stats.atomAlpha = atomAlpha;
    stats.paused = paused; stats.settled = settled; stats.cursor = cursor; stats.hist = hist.length; stats.shownTick = shownTick;
    requestAnimationFrame(frame);
  }
  window.__app = { sim, pick, hist, shown: () => disp, project: p => project(p, canvas.clientWidth, canvas.clientHeight), get drag() { return drag; } };
  requestAnimationFrame(frame);
})();
