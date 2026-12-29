(function (root) {
  'use strict';
  const NI = root.NI = root.NI || {};
  const DATA_W = 1024;
  const SEEDS = 420000;

  function compile(gl, type, src) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src);
    gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) {
      throw new Error('Shader compile failed: ' + gl.getShaderInfoLog(s));
    }
    return s;
  }

  function program(gl, vs, fs, attrib) {
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
    gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
    gl.bindAttribLocation(p, 0, attrib || 'aPos');
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('Link failed: ' + gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) {
      const info = gl.getActiveUniform(p, i);
      u[info.name] = gl.getUniformLocation(p, info.name);
    }
    return { p, u };
  }

  class Renderer {
    constructor(canvas) {
      this.canvas = canvas;
      const gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
      if (!gl) throw new Error('WebGL2 is not available');
      this.gl = gl;
      if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('Float render targets are not available');
      gl.getExtension('OES_texture_float_linear');
      const S = NI.shaders;
      this.pBg = program(gl, S.VERT, S.BACKGROUND);
      this.pFib = program(gl, S.FIBER_V, S.FIBER_F, 'aSeed');
      this.pBright = program(gl, S.VERT, S.BRIGHT);
      this.pBlur = program(gl, S.VERT, S.BLUR);
      this.pComp = program(gl, S.VERT, S.COMPOSITE);

      this.quad = gl.createVertexArray();
      gl.bindVertexArray(this.quad);
      const vb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, vb);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

      // Deterministic seeds so that a frozen frame is reproducible.
      const seeds = new Float32Array(SEEDS * 4);
      let s = 0x2545f491;
      for (let i = 0; i < seeds.length; i++) {
        s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
        seeds[i] = ((s >>> 0) % 16777216) / 16777216;
      }
      this.seedVao = gl.createVertexArray();
      gl.bindVertexArray(this.seedVao);
      const sb = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, sb);
      gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0);
      gl.bindVertexArray(null);

      this.dataTex = [];
      this.w = 0; this.h = 0;
      this.targets = null;
    }

    dataTexture(i) {
      const gl = this.gl;
      while (this.dataTex.length <= i) {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, DATA_W, 1, 0, gl.RGBA, gl.FLOAT, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        this.dataTex.push(t);
      }
      return this.dataTex[i];
    }

    target(w, h) {
      const gl = this.gl;
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      return { tex, fb, w, h };
    }

    resize(w, h) {
      if (w === this.w && h === this.h) return;
      const gl = this.gl;
      this.w = w; this.h = h;
      this.canvas.width = w; this.canvas.height = h;
      if (this.targets) {
        for (const t of Object.values(this.targets)) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
      }
      const half = (v, d) => Math.max(2, Math.round(v / d));
      this.targets = {
        scene: this.target(w, h),
        b1a: this.target(half(w, 2), half(h, 2)), b1b: this.target(half(w, 2), half(h, 2)),
        b2a: this.target(half(w, 4), half(h, 4)), b2b: this.target(half(w, 4), half(h, 4)),
        b3a: this.target(half(w, 8), half(h, 8)), b3b: this.target(half(w, 8), half(h, 8))
      };
    }

    pass(prog, target, setup) {
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fb : null);
      gl.viewport(0, 0, target ? target.w : this.w, target ? target.h : this.h);
      gl.useProgram(prog.p);
      setup(prog.u);
      gl.bindVertexArray(this.quad);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }

    bind(unit, tex, loc) {
      const gl = this.gl;
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.uniform1i(loc, unit);
    }

    // frame: { time, vp, eye, proj, focus, coc, fog, lw, density, ions, exposure, palette, ground, px, x0, span, fibers: [...], rings: [...] }
    render(frame) {
      const gl = this.gl, T = this.targets;
      const fib = this.pFib, g = frame.ground;
      gl.disable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
      this.pass(this.pBg, T.scene, (v) => {
        gl.uniform3fv(v.uBg0, g.edge); gl.uniform3fv(v.uBg1, g.centre);
        gl.uniform3fv(v.uMist, g.mist); gl.uniform3fv(v.uFleck, g.fleck);
        gl.uniform1f(v.uTime, frame.time); gl.uniform1f(v.uPx, frame.px || 1); gl.uniform1f(v.uDeco, g.deco ? 1 : 0);
      });

      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      gl.useProgram(fib.p);
      const u = fib.u;
      gl.uniformMatrix4fv(u.uVP, false, frame.vp);
      gl.uniform3fv(u['uPal[0]'], frame.palette);
      gl.uniform3fv(u.uEye, frame.eye);
      gl.uniform1f(u.uLw, frame.lw);
      gl.uniform1f(u.uTime, frame.time);
      gl.uniform1f(u.uProj, frame.proj);
      gl.uniform1f(u.uFocus, frame.focus);
      gl.uniform1f(u.uCoc, frame.coc);
      gl.uniform1f(u.uFog, frame.fog);
      gl.bindVertexArray(this.seedVao);
      const d = frame.density;
      frame.fibers.forEach((f, i) => {
        const t0 = this.dataTexture(i * 2), t1 = this.dataTexture(i * 2 + 1);
        gl.bindTexture(gl.TEXTURE_2D, t0);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, DATA_W, 1, gl.RGBA, gl.FLOAT, f.d0);
        gl.bindTexture(gl.TEXTURE_2D, t1);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, DATA_W, 1, gl.RGBA, gl.FLOAT, f.d1);
        this.bind(0, t0, u.uD0);
        this.bind(1, t1, u.uD1);
        gl.uniform1f(u.uX0, f.x0);
        gl.uniform1f(u.uX0w, f.x0 / f.span * frame.lw);
        gl.uniform1f(u.uSpan, f.span);
        gl.uniform1f(u.uLen, f.length);
        gl.uniform1f(u.uZ, f.z);
        gl.uniform1f(u.uMyelin, f.myelin ? 1 : 0);
        gl.uniform1f(u.uSheath, f.sheath);
        gl.uniform1f(u.uLint, f.lint || 1);
        gl.uniform1f(u.uNodeHalf, f.nodeHalf || 0);
        gl.uniform1f(u.uPara, f.para || 1);
        const groups = [[0, 0, 230000, 1], [1, 230000, f.myelin ? 60000 : 90000, 1], [2, 320000, frame.ions ? 70000 : 0, 1]];
        if (f.myelin && f.sheath > 0.004) groups.push([3, 0, 260000, 1]);
        for (const [kind, off, count, gain] of groups) {
          const n = Math.round(count * d);
          if (!n) continue;
          gl.uniform1f(u.uKind, kind);
          gl.uniform1f(u.uGain, gain / d);
          gl.drawArrays(gl.POINTS, off, n);
        }
      });
      gl.uniform1f(u.uKind, 4);
      gl.uniform1f(u.uGain, 1);
      gl.uniform1f(u.uMyelin, 0);
      gl.uniform1f(u.uX0, frame.x0);
      gl.uniform1f(u.uSpan, frame.span);
      gl.uniform1f(u.uLen, 1e3);
      for (const r of frame.rings || []) {
        gl.uniform1f(u.uZ, r.z);
        gl.uniform4f(u.uRing, r.x, r.r, r.a, r.w);
        gl.uniform3fv(u.uRingCol, r.col);
        gl.drawArrays(gl.POINTS, 0, r.n);
      }
      gl.bindVertexArray(null);
      gl.disable(gl.BLEND);

      this.pass(this.pBright, T.b1a, (v) => {
        this.bind(0, T.scene.tex, v.uTex);
        gl.uniform2f(v.uTexel, 1 / this.w, 1 / this.h);
        gl.uniform1f(v.uThresh, 0.9);
      });
      const blur = (a, b) => {
        this.pass(this.pBlur, b, (v) => { this.bind(0, a.tex, v.uTex); gl.uniform2f(v.uDir, 1 / a.w, 0); });
        this.pass(this.pBlur, a, (v) => { this.bind(0, b.tex, v.uTex); gl.uniform2f(v.uDir, 0, 1 / a.h); });
      };
      blur(T.b1a, T.b1b);
      this.pass(this.pBlur, T.b2a, (v) => { this.bind(0, T.b1a.tex, v.uTex); gl.uniform2f(v.uDir, 0, 0); });
      blur(T.b2a, T.b2b);
      this.pass(this.pBlur, T.b3a, (v) => { this.bind(0, T.b2a.tex, v.uTex); gl.uniform2f(v.uDir, 0, 0); });
      blur(T.b3a, T.b3b);
      blur(T.b3a, T.b3b);

      this.pass(this.pComp, null, (v) => {
        this.bind(0, T.scene.tex, v.uScene);
        this.bind(1, T.b1a.tex, v.uB1);
        this.bind(2, T.b2a.tex, v.uB2);
        this.bind(3, T.b3a.tex, v.uB3);
        gl.uniform1f(v.uTime, frame.time);
        gl.uniform1f(v.uExposure, frame.exposure || 1);
      });
    }
  }

  NI.Renderer = Renderer;
  NI.DATA_W = DATA_W;
})(typeof self !== 'undefined' ? self : this);
