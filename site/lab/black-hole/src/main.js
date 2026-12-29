(function () {
  'use strict';
  const BH = window.BH;
  const $ = (id) => document.getElementById(id);
  const params = new URLSearchParams(location.search);
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

  const canvas = $('gl'), overlay = $('overlay'), octx = overlay.getContext('2d');
  const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false, powerPreference: 'high-performance' });
  if (!gl || !gl.getExtension('EXT_color_buffer_float')) {
    $('fatal').textContent = 'This picture needs WebGL2 with floating-point render targets.';
    $('fatal').hidden = false;
    return;
  }

  function compile(type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  }
  const vs = compile(gl.VERTEX_SHADER, BH.shaders.vertex);
  function program(fsSrc) {
    const prog = gl.createProgram();
    gl.attachShader(prog, vs);
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, fsSrc));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
    const cache = {};
    return { prog, u: (n) => (n in cache ? cache[n] : (cache[n] = gl.getUniformLocation(prog, n))) };
  }
  const P = {
    trace: program(BH.shaders.trace),
    down: program(BH.shaders.down),
    up: program(BH.shaders.up),
    comp: program(BH.shaders.composite),
  };
  gl.bindVertexArray(gl.createVertexArray());

  function target(w, h, float32) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (float32) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, w, h, 0, gl.RGBA, gl.FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    const f = float32 ? gl.NEAREST : gl.LINEAR;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, f);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fbo = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fbo, w, h };
  }
  function freeTarget(t) { if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fbo); } }

  const bbTable = BH.blackbodyTable();
  const BLOOM_LEVELS = 6;
  let scene = null, downs = [], ups = [], cssW = 0, cssH = 0, dpr = 1;

  const Q = { levels: [1, 0.8, 0.64, 0.5], idx: 0, ema: 16.7, slow: 0, fast: 0, rest: 0, retry: 120 };

  function allocate() {
    const s = Q.levels[Q.idx];
    const w = Math.max(2, Math.round(canvas.width * s)), h = Math.max(2, Math.round(canvas.height * s));
    freeTarget(scene); downs.forEach(freeTarget); ups.forEach(freeTarget);
    scene = target(w, h);
    downs = []; ups = [];
    for (let i = 1; i <= BLOOM_LEVELS; i++) {
      const lw = Math.max(1, w >> i), lh = Math.max(1, h >> i);
      downs.push(target(lw, lh));
      ups.push(target(lw, lh));
    }
  }
  function resize() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    cssW = window.innerWidth; cssH = window.innerHeight;
    canvas.width = Math.round(cssW * dpr); canvas.height = Math.round(cssH * dpr);
    overlay.width = canvas.width; overlay.height = canvas.height;
    allocate();
  }
  window.addEventListener('resize', resize);

  function setTrace(cam, w, h, opt) {
    const p = P.trace;
    gl.useProgram(p.prog);
    gl.uniform2f(p.u('u_res'), w, h);
    gl.uniform3fv(p.u('u_xhat'), cam.x);
    gl.uniformMatrix3fv(p.u('u_basis'), false, [...cam.right, ...cam.up, ...cam.fwd]);
    gl.uniform1f(p.u('u_r0'), cam.r0);
    gl.uniform1f(p.u('u_tanFov'), cam.tanFov);
    gl.uniform1f(p.u('u_grav'), cam.G);
    gl.uniform1f(p.u('u_rout'), cam.rout);
    gl.uniform1f(p.u('u_time'), opt.time || 0);
    gl.uniform1f(p.u('u_tscale'), opt.tscale || 1500);
    gl.uniform1f(p.u('u_shift'), opt.shift === false ? 0 : 1);
    gl.uniform1f(p.u('u_fmax'), BH.ptPeak.f);
    gl.uniform1f(p.u('u_h0'), opt.h0 || BH.H0);
    gl.uniform1i(p.u('u_aa'), opt.aa || 0);
    gl.uniform1i(p.u('u_aaAll'), opt.aaAll ? 1 : 0);
    gl.uniform1i(p.u('u_mode'), opt.mode || 0);
    gl.uniform4fv(p.u('u_probe'), opt.probe || [0, 0, 0, 0]);
    gl.uniform3fv(p.u('u_bb[0]'), bbTable);
  }
  const draw = () => gl.drawArrays(gl.TRIANGLES, 0, 3);

  function renderFrame(cam, opt) {
    gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
    gl.viewport(0, 0, scene.w, scene.h);
    setTrace(cam, scene.w, scene.h, opt);
    draw();

    gl.useProgram(P.down.prog);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(P.down.u('u_src'), 0);
    let src = scene;
    for (let i = 0; i < BLOOM_LEVELS; i++) {
      const d = downs[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, d.fbo);
      gl.viewport(0, 0, d.w, d.h);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform2f(P.down.u('u_texel'), 1 / src.w, 1 / src.h);
      draw();
      src = d;
    }
    gl.useProgram(P.up.prog);
    gl.uniform1i(P.up.u('u_low'), 0);
    gl.uniform1i(P.up.u('u_same'), 1);
    let low = downs[BLOOM_LEVELS - 1];
    for (let i = BLOOM_LEVELS - 2; i >= 0; i--) {
      const t = ups[i];
      gl.bindFramebuffer(gl.FRAMEBUFFER, t.fbo);
      gl.viewport(0, 0, t.w, t.h);
      gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, low.tex);
      gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, downs[i].tex);
      gl.uniform2f(P.up.u('u_lowTexel'), 1 / low.w, 1 / low.h);
      gl.uniform2f(P.up.u('u_res'), t.w, t.h);
      draw();
      low = t;
    }

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, canvas.width, canvas.height);
    gl.useProgram(P.comp.prog);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, scene.tex);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, ups[0].tex);
    gl.uniform1i(P.comp.u('u_scene'), 0);
    gl.uniform1i(P.comp.u('u_bloom'), 1);
    gl.uniform2f(P.comp.u('u_res'), canvas.width, canvas.height);
    gl.uniform1f(P.comp.u('u_exposure'), opt.exposure);
    gl.uniform1f(P.comp.u('u_bloomAmt'), opt.bloom);
    gl.uniform1f(P.comp.u('u_bloomNorm'), 1 / 2.3);
    gl.uniform1f(P.comp.u('u_grain'), 0.03);
    gl.uniform1f(P.comp.u('u_frame'), opt.frame % 4096);
    draw();
  }

  // Diagnostics used by ?check=1: they run the same shader as the picture.
  BH.gpu = {
    probe(u0, w0, phiMax, G) {
      const t = target(1, 1, true);
      gl.viewport(0, 0, 1, 1);
      setTrace({ x: [1, 0, 0], right: [0, 1, 0], up: [0, 0, 1], fwd: [-1, 0, 0], r0: 10, tanFov: 1, G, rout: 0 }, 1, 1, { mode: 2, probe: [u0, w0, phiMax, 0] });
      draw();
      const out = new Float32Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, out);
      freeTarget(t);
      return { kind: out[0], phi: out[1], umin: out[2], umax: out[3] };
    },
    debugFrame(cam, size) {
      const t = target(size, size, true);
      gl.viewport(0, 0, size, size);
      setTrace(cam, size, size, { mode: 1 });
      draw();
      const out = new Float32Array(size * size * 4);
      gl.readPixels(0, 0, size, size, gl.RGBA, gl.FLOAT, out);
      freeTarget(t);
      return out;
    },
  };

  // ---------------------------------------------------------------- state
  const VIEWS = {
    flat: { grav: 0, inc: 54, r0: 60, zoom: 1, shift: true },
    edge: { grav: 1, inc: 86.4, r0: 39, zoom: 1, shift: true },
    top: { grav: 1, inc: 18, r0: 46, zoom: 1, shift: true },
    ring: { grav: 1, inc: 74, r0: 40, zoom: 2.7, shift: true },
    nodoppler: { grav: 1, inc: 78, r0: 40, zoom: 1, shift: false },
  };
  const S = {
    attract: true, paused: false, clock: 0, frame: 0,
    inc: 54, az: 0.55, r0: 60, zoom: 1, grav: 0,
    shift: true, tscale: 1500, ev: 0, rout: 20, labels: false, labelEnv: 0, labelAlpha: 0,
    lastMove: 0,
  };
  const T = { inc: 54, az: 0.55, r0: 60, zoom: 1, grav: 0 };
  const TIME_RATE = 8;
  const frozen = params.has('t') ? parseFloat(params.get('t')) || 0 : null;
  if (frozen !== null) S.clock = frozen;

  const ui = {
    grav: $('grav'), gravV: $('gravV'), shift: $('shift'), temp: $('temp'), tempV: $('tempV'),
    ev: $('ev'), evV: $('evV'), rout: $('rout'), routV: $('routV'), labels: $('labels'),
    tour: $('tour'), sound: $('sound'), readout: $('readout'),
  };
  function syncUI() {
    ui.grav.value = S.grav; ui.gravV.textContent = S.grav.toFixed(2);
    ui.shift.checked = S.shift;
    ui.temp.value = S.tscale; ui.tempV.textContent = Math.round(S.tscale) + ' K';
    ui.ev.value = S.ev; ui.evV.textContent = (S.ev >= 0 ? '+' : '−') + Math.abs(S.ev).toFixed(1) + ' EV';
    ui.rout.value = S.rout; ui.routV.textContent = S.rout.toFixed(0) + ' M';
    ui.labels.checked = S.labels;
    ui.tour.textContent = S.attract ? 'Tour playing' : 'Play tour';
    ui.tour.classList.toggle('on', S.attract);
  }

  function takeOver(keepGravity) {
    if (S.attract) {
      S.attract = false;
      T.inc = S.inc; T.az = S.az; T.r0 = S.r0; T.zoom = S.zoom;
      T.grav = keepGravity ? S.grav : 1;
      S.labelEnv = 0;
    }
    S.lastMove = performance.now();
  }
  function setView(name) {
    const v = VIEWS[name];
    if (!v) return;
    S.attract = false; S.labelEnv = 0;
    T.inc = v.inc; T.r0 = Math.max(v.r0, S.rout + 5); T.zoom = v.zoom; T.grav = v.grav;
    S.shift = v.shift;
    syncUI();
  }
  function snap() { S.inc = T.inc; S.az = T.az; S.r0 = T.r0; S.zoom = T.zoom; S.grav = T.grav; }

  if (params.has('view')) { setView(params.get('view')); snap(); }
  if (params.has('labels')) S.labels = params.get('labels') !== '0';
  if (params.has('grav')) { S.attract = false; T.grav = clamp(parseFloat(params.get('grav')), 0, 1); T.inc = parseFloat(params.get('inc')) || 70; T.r0 = 42; snap(); }
  if (params.has('inc') && !params.has('grav')) { S.attract = false; T.grav = 1; T.inc = parseFloat(params.get('inc')); snap(); }

  // ---------------------------------------------------------------- input
  let drag = null;
  canvas.addEventListener('pointerdown', (e) => {
    takeOver(false);
    drag = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
    canvas.classList.add('dragging');
  });
  canvas.addEventListener('pointermove', (e) => {
    if (!drag) return;
    T.az -= (e.clientX - drag.x) * 0.0045;
    T.inc = clamp(T.inc - (e.clientY - drag.y) * 0.22, 2, 178);
    drag.x = e.clientX; drag.y = e.clientY;
    S.lastMove = performance.now();
  });
  const endDrag = () => { drag = null; canvas.classList.remove('dragging'); };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    takeOver(false);
    if (e.ctrlKey || e.metaKey) T.zoom = clamp(T.zoom * Math.exp(-e.deltaY * 0.01), 1, 6);
    else T.r0 = clamp(T.r0 * Math.exp(e.deltaY * 0.0012), S.rout + 5, 140);
  }, { passive: false });
  window.addEventListener('keydown', (e) => {
    if (e.target && e.target.tagName === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'checkbox') return;
    const k = e.key.toLowerCase();
    const names = ['flat', 'edge', 'top', 'ring', 'nodoppler'];
    if (k >= '1' && k <= '5') setView(names[+k - 1]);
    else if (k === 'g') { takeOver(true); T.grav = T.grav > 0.5 ? 0 : 1; }
    else if (k === 'd') { takeOver(true); S.shift = !S.shift; }
    else if (k === 'l') { S.labels = !S.labels; }
    else if (k === ' ') { S.paused = !S.paused; e.preventDefault(); }
    else if (k === 't') { S.attract = true; }
    else if (k === 'arrowleft') { takeOver(false); T.az += 0.08; }
    else if (k === 'arrowright') { takeOver(false); T.az -= 0.08; }
    else if (k === 'arrowup') { takeOver(false); T.inc = clamp(T.inc - 3, 2, 178); }
    else if (k === 'arrowdown') { takeOver(false); T.inc = clamp(T.inc + 3, 2, 178); }
    else return;
    S.lastMove = performance.now();
    syncUI();
  });

  ui.grav.addEventListener('input', () => { takeOver(true); T.grav = S.grav = parseFloat(ui.grav.value); syncUI(); });
  ui.shift.addEventListener('change', () => { takeOver(true); S.shift = ui.shift.checked; });
  ui.temp.addEventListener('input', () => { S.tscale = parseFloat(ui.temp.value); syncUI(); });
  ui.ev.addEventListener('input', () => { S.ev = parseFloat(ui.ev.value); syncUI(); });
  ui.rout.addEventListener('input', () => {
    takeOver(true);
    S.rout = parseFloat(ui.rout.value);
    T.r0 = Math.max(T.r0, S.rout + 5);
    syncUI();
  });
  ui.labels.addEventListener('change', () => { S.labels = ui.labels.checked; });
  ui.tour.addEventListener('click', () => { S.attract = !S.attract; if (!S.attract) { S.attract = true; takeOver(true); } syncUI(); });
  ui.sound.addEventListener('click', () => {
    const on = BH.audio.toggle();
    ui.sound.textContent = on ? 'Mute sound' : 'Enable sound';
    ui.sound.classList.toggle('on', on);
    $('soundNote').hidden = !on;
  });
  $('panelToggle').addEventListener('click', () => {
    const c = $('panel').classList.toggle('collapsed');
    $('panelToggle').setAttribute('aria-expanded', String(!c));
    $('panelToggle').textContent = c ? 'Controls' : 'Hide';
  });

  // ---------------------------------------------------------------- loop
  let last = performance.now(), fpsEma = 60, gravShown = -1;
  function currentCam() { return BH.makeCam(S.inc, S.az, S.r0, S.zoom, S.grav, S.rout); }
  function renderOpts(moving) {
    // At 1x pixel ratio there is GPU time to supersample every pixel; at 2x only edges and the ring.
    const full = dpr < 1.5 && Q.idx === 0;
    return {
      time: S.clock * TIME_RATE, tscale: S.tscale, shift: S.shift,
      exposure: 0.32 * Math.pow(2, S.ev), bloom: 0.09, frame: frozen !== null ? 7 : S.frame,
      aa: full ? 3 : moving ? 4 : 8, aaAll: full, h0: Q.idx >= 2 ? 0.105 : BH.H0,
    };
  }

  function adapt(dtMs, moving) {
    Q.ema += (Math.min(dtMs, 100) - Q.ema) * 0.08;
    const before = Q.idx;
    if (Q.ema > 21.5) { Q.slow++; Q.fast = 0; } else { Q.slow = 0; Q.fast++; }
    if (Q.slow > 14 && Q.idx < Q.levels.length - 1) { Q.idx++; Q.slow = 0; Q.retry = Math.min(Q.retry * 2, 1200); }
    if (!moving) {
      Q.rest += dtMs;
      if (Q.rest > 500 && Q.idx > 0 && Q.fast > 20) { Q.idx = 0; Q.fast = 0; Q.rest = 0; }
    } else {
      Q.rest = 0;
      if (Q.fast > Q.retry && Q.idx > 0) { Q.idx--; Q.fast = 0; }
    }
    if (Q.idx !== before) { allocate(); Q.ema = 16.7; }
  }

  function tick(now) {
    const dtMs = now - last; last = now;
    const dt = Math.min(dtMs, 100) / 1000;
    if (frozen === null && !S.paused) S.clock += dt;
    S.frame++;

    const prev = [S.inc, S.az, S.r0, S.zoom, S.grav];
    if (S.attract) {
      const q = BH.sequence(S.clock);
      S.inc = T.inc = q.inc; S.az = T.az = q.az; S.zoom = T.zoom = q.zoom; S.grav = T.grav = q.grav;
      S.r0 = T.r0 = Math.max(q.r0, S.rout + 5);
      S.labelEnv = q.labelEnv;
    } else {
      const k = 1 - Math.exp(-dt * 9);
      S.inc += (T.inc - S.inc) * k; S.az += (T.az - S.az) * k;
      S.r0 += (T.r0 - S.r0) * k; S.zoom += (T.zoom - S.zoom) * k;
      const dg = T.grav - S.grav;
      S.grav += clamp(dg, -dt / 2.6, dt / 2.6);
      if (Math.abs(T.grav - S.grav) < 1e-4) S.grav = T.grav;
    }
    const moving = Math.abs(prev[0] - S.inc) + Math.abs(prev[1] - S.az) + Math.abs(prev[2] - S.r0) + Math.abs(prev[3] - S.zoom) + Math.abs(prev[4] - S.grav) > 1e-5;
    if (frozen === null) adapt(dtMs, moving);

    const cam = currentCam();
    renderFrame(cam, renderOpts(moving));

    const want = Math.max(S.labels ? 1 : 0, S.labelEnv);
    S.labelAlpha += (want - S.labelAlpha) * (1 - Math.exp(-dt * 7));
    if (frozen !== null) S.labelAlpha = want;
    octx.setTransform(1, 0, 0, 1, 0, 0);
    octx.clearRect(0, 0, overlay.width, overlay.height);
    if (S.labelAlpha > 0.01) {
      octx.setTransform(dpr, 0, 0, dpr, 0, 0);
      BH.drawLabels(octx, cam, cssW, cssH, S.labelAlpha, S);
    }

    if (Math.abs(S.grav - gravShown) > 0.004) { gravShown = S.grav; ui.grav.value = S.grav; ui.gravV.textContent = S.grav.toFixed(2); }
    fpsEma += (1000 / Math.max(dtMs, 1) - fpsEma) * 0.05;
    if (S.frame % 12 === 0) {
      ui.readout.textContent = `observer r₀ = ${S.r0.toFixed(1)} M · inclination ${S.inc.toFixed(1)}° · gravity ${S.grav.toFixed(2)} · ${scene.w}×${scene.h} · ${Math.round(fpsEma)} fps`;
      ui.tour.textContent = S.attract ? 'Tour playing' : 'Play tour';
      ui.tour.classList.toggle('on', S.attract);
    }
    BH.audio.update(S, TIME_RATE);
    requestAnimationFrame(tick);
  }

  resize();
  syncUI();
  if (params.get('panel') === '0') $('panelToggle').click();
  requestAnimationFrame(tick);

  window.__bh = {
    S, T, Q, setView,
    readScene(fx, fy) {
      const out = new Float32Array(4);
      gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fbo);
      gl.readPixels(Math.round(fx * scene.w), Math.round(fy * scene.h), 1, 1, gl.RGBA, gl.FLOAT, out);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return [...out];
    },
    bench(n) {
      const px = new Uint8Array(4);
      const cam = currentCam(), opt = renderOpts(true);
      renderFrame(cam, opt); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < n; i++) { renderFrame(cam, opt); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); }
      return (performance.now() - t0) / n;
    },
  };
  if (params.get('check') === '1') BH.runChecks();
})();
