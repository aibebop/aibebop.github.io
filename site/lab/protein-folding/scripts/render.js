// Raw WebGL2 renderer: cartoon ribbon, full-atom overlay, soft shadows, haze.
(function (global) {
  'use strict';

  const COMMON = `#version 300 es
precision highp float;
precision highp sampler2DShadow;
uniform mat4 uView, uProj, uLightVP;
uniform vec3 uLightDir, uCamPos, uCenter;
uniform float uRadius;
uniform vec4 uCA[76];
`;

  const LIGHTING = `
uniform sampler2DShadow uShadow;
uniform vec2 uShadowTexel;
uniform float uNormalOff;
uniform vec3 uHaze;
uniform float uFogNear, uFogFar, uHazeAmt;
const vec2 POISSON[12] = vec2[](
  vec2(-0.326,-0.406), vec2(-0.840,-0.074), vec2(-0.696,0.457), vec2(-0.203,0.621),
  vec2(0.962,-0.195), vec2(0.473,-0.480), vec2(0.519,0.767), vec2(0.185,-0.893),
  vec2(0.507,0.064), vec2(0.896,0.412), vec2(-0.322,-0.933), vec2(-0.792,-0.598));
float shadowAt(vec3 wp, vec3 n, float spread) {
  vec4 lp = uLightVP * vec4(wp + n * uNormalOff, 1.0);
  vec3 c = lp.xyz / lp.w * 0.5 + 0.5;
  if (c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0) return 1.0;
  float ref = min(c.z, 1.0) - 0.0008;
  float s = 0.0;
  float ang = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831;
  mat2 rot = mat2(cos(ang), sin(ang), -sin(ang), cos(ang));
  for (int i = 0; i < 12; i++) s += texture(uShadow, vec3(c.xy + rot * POISSON[i] * uShadowTexel * spread, ref));
  return s / 12.0;
}
vec3 shade(vec3 base, vec3 N, vec3 wp, float ao, float rough) {
  vec3 V = normalize(uCamPos - wp);
  vec3 L = normalize(uLightDir);
  if (dot(N, V) < 0.0) N = -N;
  float ndl = dot(N, L);
  float wrap = clamp((ndl + 0.15) / 1.15, 0.0, 1.0);
  float sh = shadowAt(wp, N, 2.2);
  vec3 H = normalize(L + V);
  float spec = pow(max(dot(N, H), 0.0), mix(70.0, 18.0, rough)) * mix(0.22, 0.08, rough);
  float fres = pow(1.0 - max(dot(N, V), 0.0), 4.0);
  vec3 key = vec3(1.0, 0.95, 0.88) * 2.5;
  float hemi = 0.5 + 0.5 * N.y;
  vec3 amb = mix(vec3(0.07, 0.06, 0.05), vec3(0.24, 0.25, 0.28), hemi) * ao;
  vec3 col = base * (key * wrap * sh + amb) + key * spec * sh * step(0.0, ndl);
  col += vec3(0.35, 0.45, 0.6) * fres * 0.35 * ao;
  float vz = dot(wp - uCamPos, normalize(uCenter - uCamPos));
  float f = smoothstep(uFogNear, uFogFar, vz) * uHazeAmt;
  return mix(col, uHaze, f);
}
`;

  const RIBBON_VS = COMMON + `
layout(location=0) in vec3 aPos;
layout(location=1) in vec3 aNormal;
layout(location=2) in vec4 aColor;
layout(location=3) in float aRes;
out vec3 vPos; out vec3 vNormal; out vec4 vColor; out float vAO;
void main() {
  vPos = aPos; vNormal = aNormal; vColor = aColor;
#ifndef SHADOW
  float occ = 0.0;
  for (int i = 0; i < 76; i++) {
    if (abs(float(i) - aRes) < 2.5) continue;
    vec3 d = uCA[i].xyz - aPos;
    float l2 = dot(d, d);
    occ += max(dot(aNormal, d) * inversesqrt(l2), 0.0) * 9.0 / max(l2, 4.0);
  }
  vAO = clamp(1.0 - occ * 0.55, 0.25, 1.0);
  gl_Position = uProj * uView * vec4(aPos, 1.0);
#else
  gl_Position = uLightVP * vec4(aPos, 1.0);
#endif
}`;

  const RIBBON_FS = COMMON + LIGHTING + `
in vec3 vPos; in vec3 vNormal; in vec4 vColor; in float vAO;
out vec4 o;
void main() {
#ifdef SHADOW
  o = vec4(1.0);
#else
  vec3 c = shade(vColor.rgb, normalize(vNormal), vPos, vAO, vColor.a);
  o = vec4(c, 1.0);
#endif
}`;

  // Instanced spheres (atoms, markers). Per instance: pos+radius, color+alpha, res.
  const SPHERE_VS = COMMON + `
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 iPosR;
layout(location=2) in vec4 iColor;
layout(location=3) in float iRes;
uniform mat4 uModel;
uniform float uScale;
out vec3 vPos; out vec3 vNormal; out vec4 vColor; out float vAO;
void main() {
  vec3 c = (uModel * vec4(iPosR.xyz, 1.0)).xyz;
  vec3 n = mat3(uModel) * aPos;
  vec3 wp = c + n * iPosR.w * uScale;
  vPos = wp; vNormal = n; vColor = iColor;
#ifndef SHADOW
  float occ = 0.0;
  for (int i = 0; i < 76; i++) {
    if (abs(float(i) - iRes) < 1.5) continue;
    vec3 d = uCA[i].xyz - wp;
    float l2 = dot(d, d);
    occ += max(dot(n, d) * inversesqrt(l2), 0.0) * 9.0 / max(l2, 4.0);
  }
  vAO = clamp(1.0 - occ * 0.5, 0.3, 1.0);
  gl_Position = uProj * uView * vec4(wp, 1.0);
#else
  gl_Position = uLightVP * vec4(wp, 1.0);
#endif
}`;

  // Instanced cylinders between two points. Local mesh: x,y on unit circle, z in [0,1].
  const CYL_VS = COMMON + `
layout(location=0) in vec3 aPos;
layout(location=1) in vec4 iA;
layout(location=2) in vec4 iB;
layout(location=3) in vec4 iColorA;
layout(location=4) in vec4 iColorB;
uniform mat4 uModel;
out vec3 vPos; out vec3 vNormal; out vec4 vColor; out float vAO;
void main() {
  vec3 a = (uModel * vec4(iA.xyz, 1.0)).xyz;
  vec3 b = (uModel * vec4(iB.xyz, 1.0)).xyz;
  vec3 ax = b - a; float len = length(ax); vec3 w = ax / max(len, 1e-5);
  vec3 up = abs(w.y) < 0.9 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
  vec3 u = normalize(cross(up, w)); vec3 v = cross(w, u);
  vec3 n = u * aPos.x + v * aPos.y;
  vec3 wp = a + ax * aPos.z + n * iA.w;
  vPos = wp; vNormal = n; vColor = aPos.z < 0.5 ? iColorA : iColorB;
#ifndef SHADOW
  float occ = 0.0;
  for (int i = 0; i < 76; i++) {
    if (abs(float(i) - iB.w) < 1.5) continue;
    vec3 d = uCA[i].xyz - wp;
    float l2 = dot(d, d);
    occ += max(dot(n, d) * inversesqrt(l2), 0.0) * 9.0 / max(l2, 4.0);
  }
  vAO = clamp(1.0 - occ * 0.5, 0.3, 1.0);
  gl_Position = uProj * uView * vec4(wp, 1.0);
#else
  gl_Position = uLightVP * vec4(wp, 1.0);
#endif
}`;

  const SOLID_FS = COMMON + LIGHTING + `
in vec3 vPos; in vec3 vNormal; in vec4 vColor; in float vAO;
uniform float uAlpha, uEmissive;
out vec4 o;
void main() {
#ifdef SHADOW
  o = vec4(1.0);
#else
  vec3 c = shade(vColor.rgb, normalize(vNormal), vPos, vAO, 0.55);
  c = mix(c, vColor.rgb * 1.6, uEmissive);
  o = vec4(c * uAlpha * vColor.a, uAlpha * vColor.a);
#endif
}`;

  const FS_TRI_VS = `#version 300 es
out vec2 vUV;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUV = p; gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  // Background, seamless studio backdrop and floor that only catches shadow.
  const BG_FS = COMMON + LIGHTING + `
in vec2 vUV;
uniform mat4 uInvVP;
uniform float uFloorY, uAspect;
uniform vec3 uFloorCenter;
uniform mat4 uTopVP;
uniform sampler2DShadow uTop;
out vec4 o;
float topShadow(vec3 wp) {
  vec4 lp = uTopVP * vec4(wp, 1.0);
  vec3 c = lp.xyz / lp.w * 0.5 + 0.5;
  if (c.x < 0.0 || c.x > 1.0 || c.y < 0.0 || c.y > 1.0) return 1.0;
  float s = 0.0;
  float ang = fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) * 6.2831;
  mat2 rot = mat2(cos(ang), sin(ang), -sin(ang), cos(ang));
  for (int k = 0; k < 3; k++) {
    float rad = (float(k) + 1.0) * 0.022;
    for (int i = 0; i < 12; i++) s += texture(uTop, vec3(c.xy + rot * POISSON[i] * rad, 1.0));
  }
  return s / 36.0;
}
void main() {
  vec2 q = (vUV - 0.5) * vec2(uAspect, 1.0);
  float r = length(q - vec2(-0.12, 0.12));
  vec3 top = vec3(0.0125, 0.0122, 0.0120);
  vec3 bg = mix(vec3(0.034, 0.031, 0.028), top, smoothstep(0.0, 0.85, r));
  bg = mix(bg, vec3(0.004, 0.004, 0.005), smoothstep(0.55, 1.2, length(q)));
  vec4 p0 = uInvVP * vec4(vUV * 2.0 - 1.0, -1.0, 1.0);
  vec4 p1 = uInvVP * vec4(vUV * 2.0 - 1.0, 1.0, 1.0);
  vec3 ro = p0.xyz / p0.w, rd = normalize(p1.xyz / p1.w - ro);
  if (rd.y < -1e-4) {
    float t = (uFloorY - ro.y) / rd.y;
    vec3 hp = ro + rd * t;
    float dist = length(hp.xz - uFloorCenter.xz) / uRadius;
    float sh = topShadow(hp);
    float fade = 1.0 - smoothstep(1.0, 3.0, dist);
    float dark = clamp((1.0 - sh) * 0.85, 0.0, 0.9) * fade;
    bg *= 1.0 - dark;
  }
  o = vec4(bg, 1.0);
}`;

  const POST_FS = `#version 300 es
precision highp float;
in vec2 vUV;
uniform sampler2D uTex;
uniform float uTime, uAspect;
out vec4 o;
vec3 aces(vec3 x) { return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0); }
void main() {
  vec3 c = texture(uTex, vUV).rgb;
  c = aces(c * 1.05);
  vec2 q = (vUV - 0.5) * vec2(uAspect, 1.0);
  c *= mix(1.0, 0.72, smoothstep(0.35, 1.05, length(q)));
  c = pow(c, vec3(1.0 / 2.2));
  float g = fract(sin(dot(gl_FragCoord.xy + uTime * 37.0, vec2(12.9898, 78.233))) * 43758.5453);
  c += (g - 0.5) * 0.012;
  o = vec4(c, 1.0);
}`;

  function compile(gl, src, type) {
    const s = gl.createShader(type);
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) + '\n' + src.split('\n').map((l, i) => (i + 1) + ': ' + l).join('\n'));
    return s;
  }
  function program(gl, vs, fs, defs) {
    const d = defs ? defs.map(x => '#define ' + x).join('\n') + '\n' : '';
    const ins = s => s.replace('#version 300 es\n', '#version 300 es\n' + d);
    const p = gl.createProgram();
    gl.attachShader(p, compile(gl, ins(vs), gl.VERTEX_SHADER));
    gl.attachShader(p, compile(gl, ins(fs), gl.FRAGMENT_SHADER));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
    const u = {};
    const n = gl.getProgramParameter(p, gl.ACTIVE_UNIFORMS);
    for (let i = 0; i < n; i++) { const info = gl.getActiveUniform(p, i); u[info.name.replace('[0]', '')] = gl.getUniformLocation(p, info.name); }
    return { p, u };
  }

  // ---- tiny math ----
  const M = {
    persp(fovy, asp, n, f) { const t = 1 / Math.tan(fovy / 2), r = new Float32Array(16); r[0] = t / asp; r[5] = t; r[10] = (f + n) / (n - f); r[11] = -1; r[14] = 2 * f * n / (n - f); return r; },
    ortho(l, r, b, t, n, f) { const o = new Float32Array(16); o[0] = 2 / (r - l); o[5] = 2 / (t - b); o[10] = -2 / (f - n); o[12] = -(r + l) / (r - l); o[13] = -(t + b) / (t - b); o[14] = -(f + n) / (f - n); o[15] = 1; return o; },
    lookAt(e, c, up) {
      let zx = e[0] - c[0], zy = e[1] - c[1], zz = e[2] - c[2]; let l = Math.hypot(zx, zy, zz); zx /= l; zy /= l; zz /= l;
      let xx = up[1] * zz - up[2] * zy, xy = up[2] * zx - up[0] * zz, xz = up[0] * zy - up[1] * zx; l = Math.hypot(xx, xy, xz); xx /= l; xy /= l; xz /= l;
      const yx = zy * xz - zz * xy, yy = zz * xx - zx * xz, yz = zx * xy - zy * xx;
      const r = new Float32Array(16);
      r[0] = xx; r[4] = xy; r[8] = xz; r[1] = yx; r[5] = yy; r[9] = yz; r[2] = zx; r[6] = zy; r[10] = zz;
      r[12] = -(xx * e[0] + xy * e[1] + xz * e[2]); r[13] = -(yx * e[0] + yy * e[1] + yz * e[2]); r[14] = -(zx * e[0] + zy * e[1] + zz * e[2]); r[15] = 1;
      return r;
    },
    mul(a, b) { const r = new Float32Array(16); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { let s = 0; for (let k = 0; k < 4; k++) s += a[k * 4 + j] * b[i * 4 + k]; r[i * 4 + j] = s; } return r; },
    inv(m) {
      const a = m, r = new Float32Array(16);
      const b00 = a[0]*a[5]-a[1]*a[4], b01 = a[0]*a[6]-a[2]*a[4], b02 = a[0]*a[7]-a[3]*a[4], b03 = a[1]*a[6]-a[2]*a[5];
      const b04 = a[1]*a[7]-a[3]*a[5], b05 = a[2]*a[7]-a[3]*a[6], b06 = a[8]*a[13]-a[9]*a[12], b07 = a[8]*a[14]-a[10]*a[12];
      const b08 = a[8]*a[15]-a[11]*a[12], b09 = a[9]*a[14]-a[10]*a[13], b10 = a[9]*a[15]-a[11]*a[13], b11 = a[10]*a[15]-a[11]*a[14];
      const det = 1 / (b00*b11 - b01*b10 + b02*b09 + b03*b08 - b04*b07 + b05*b06);
      r[0]=(a[5]*b11-a[6]*b10+a[7]*b09)*det; r[1]=(a[2]*b10-a[1]*b11-a[3]*b09)*det; r[2]=(a[13]*b05-a[14]*b04+a[15]*b03)*det; r[3]=(a[10]*b04-a[9]*b05-a[11]*b03)*det;
      r[4]=(a[6]*b08-a[4]*b11-a[7]*b07)*det; r[5]=(a[0]*b11-a[2]*b08+a[3]*b07)*det; r[6]=(a[14]*b02-a[12]*b05-a[15]*b01)*det; r[7]=(a[8]*b05-a[10]*b02+a[11]*b01)*det;
      r[8]=(a[4]*b10-a[5]*b08+a[7]*b06)*det; r[9]=(a[1]*b08-a[0]*b10-a[3]*b06)*det; r[10]=(a[12]*b04-a[13]*b02+a[15]*b00)*det; r[11]=(a[9]*b02-a[8]*b04-a[11]*b00)*det;
      r[12]=(a[5]*b07-a[4]*b09-a[6]*b06)*det; r[13]=(a[0]*b09-a[1]*b07+a[2]*b06)*det; r[14]=(a[13]*b01-a[12]*b03-a[14]*b00)*det; r[15]=(a[8]*b03-a[9]*b01+a[10]*b00)*det;
      return r;
    },
  };

  function icosphere(sub) {
    const t = (1 + Math.sqrt(5)) / 2;
    let v = [[-1,t,0],[1,t,0],[-1,-t,0],[1,-t,0],[0,-1,t],[0,1,t],[0,-1,-t],[0,1,-t],[t,0,-1],[t,0,1],[-t,0,-1],[-t,0,1]].map(p => { const l = Math.hypot(...p); return p.map(c => c / l); });
    let f = [[0,11,5],[0,5,1],[0,1,7],[0,7,10],[0,10,11],[1,5,9],[5,11,4],[11,10,2],[10,7,6],[7,1,8],[3,9,4],[3,4,2],[3,2,6],[3,6,8],[3,8,9],[4,9,5],[2,4,11],[6,2,10],[8,6,7],[9,8,1]];
    for (let s = 0; s < sub; s++) {
      const cache = {}, nf = [];
      const mid = (a, b) => { const k = a < b ? a + '_' + b : b + '_' + a; if (cache[k] != null) return cache[k]; const p = v[a].map((c, i) => (c + v[b][i]) / 2); const l = Math.hypot(...p); v.push(p.map(c => c / l)); return cache[k] = v.length - 1; };
      for (const [a, b, c] of f) { const ab = mid(a, b), bc = mid(b, c), ca = mid(c, a); nf.push([a, ab, ca], [b, bc, ab], [c, ca, bc], [ab, bc, ca]); }
      f = nf;
    }
    return { pos: new Float32Array(v.flat()), idx: new Uint16Array(f.flat()) };
  }
  function cylinder(sides) {
    const pos = [], idx = [];
    for (let i = 0; i <= sides; i++) { const a = i / sides * Math.PI * 2; pos.push(Math.cos(a), Math.sin(a), 0, Math.cos(a), Math.sin(a), 1); }
    for (let i = 0; i < sides; i++) { const a = i * 2; idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3); }
    return { pos: new Float32Array(pos), idx: new Uint16Array(idx) };
  }

  // ---- Ribbon geometry ----
  const SUB = 9, K = 16;

  function Ribbon(N) {
    this.N = N;
    this.M = (N - 1) * SUB + 1 + 2; // plus two end caps
    this.verts = new Float32Array(this.M * K * 11);
    this.ctrl = new Float64Array(N * 3);
    this.guide = new Float64Array(N * 3);
    this.sp = new Float64Array(this.M * 3);
    this.st = new Float64Array(this.M * 3);
    this.sn = new Float64Array(this.M * 3);
    this.ring = new Float64Array(this.M * K * 3);
    const idx = [];
    for (let m = 0; m < this.M - 1; m++) for (let k = 0; k < K; k++) {
      const a = m * K + k, b = m * K + (k + 1) % K, c = a + K, d = b + K;
      idx.push(a, c, b, b, c, d);
    }
    this.idx = new Uint16Array(idx);
  }

  // x: positions; w,h: per residue half width / thickness; col: per residue rgb + roughness;
  // shape: per residue profile exponent; flipOK: residues where guide may be sign-flipped
  Ribbon.prototype.build = function (x, w, h, col, shape, smoothW, flipOK, arrowEnd) {
    const N = this.N, P = this.ctrl, G = this.guide;
    for (let i = 0; i < N; i++) {
      for (let c = 0; c < 3; c++) {
        let p = x[i*3+c];
        if (i > 0 && i < N - 1 && smoothW[i] > 0) p += smoothW[i] * ((x[i*3-3+c] + 2 * x[i*3+c] + x[i*3+3+c]) / 4 - x[i*3+c]);
        P[i*3+c] = p;
      }
    }
    // Side vector per residue: normal of the plane through three consecutive C-alphas.
    // It runs along the axis of a helix and across a strand, so it varies smoothly along both.
    for (let i = 1; i < N - 1; i++) {
      const ax = x[i*3] - x[i*3-3], ay = x[i*3+1] - x[i*3-2], az = x[i*3+2] - x[i*3-1];
      const bx = x[i*3+3] - x[i*3], by = x[i*3+4] - x[i*3+1], bz = x[i*3+5] - x[i*3+2];
      let gx = ay * bz - az * by, gy = az * bx - ax * bz, gz = ax * by - ay * bx;
      const l = Math.hypot(gx, gy, gz);
      if (l < 0.05 && i > 1) { gx = G[i*3-3]; gy = G[i*3-2]; gz = G[i*3-1]; }
      else { gx /= l || 1; gy /= l || 1; gz /= l || 1; }
      if (i > 1 && gx * G[i*3-3] + gy * G[i*3-2] + gz * G[i*3-1] < 0) { gx = -gx; gy = -gy; gz = -gz; }
      G[i*3] = gx; G[i*3+1] = gy; G[i*3+2] = gz;
    }
    for (let c = 0; c < 3; c++) { G[c] = G[3+c]; G[(N-1)*3+c] = G[(N-2)*3+c]; }
    for (let pass = 0; pass < 2; pass++) {
      const tmp = Float64Array.from(G);
      for (let i = 1; i < N - 1; i++) {
        for (let c = 0; c < 3; c++) G[i*3+c] = tmp[i*3-3+c] + 2 * tmp[i*3+c] + tmp[i*3+3+c];
        const l = Math.hypot(G[i*3], G[i*3+1], G[i*3+2]) || 1; G[i*3] /= l; G[i*3+1] /= l; G[i*3+2] /= l;
      }
    }
    const sp = this.sp, M = this.M;
    const cp = (j, c) => P[Math.max(0, Math.min(N - 1, j)) * 3 + c];
    let m = 1;
    const resU = new Float64Array(M);
    for (let i = 0; i < N - 1; i++) {
      for (let s = 0; s < SUB; s++, m++) {
        const t = s / SUB, t2 = t * t, t3 = t2 * t;
        for (let c = 0; c < 3; c++) {
          const p0 = cp(i - 1, c), p1 = cp(i, c), p2 = cp(i + 1, c), p3 = cp(i + 2, c);
          sp[m*3+c] = 0.5 * ((2 * p1) + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
        }
        resU[m] = i + t;
      }
    }
    for (let c = 0; c < 3; c++) sp[m*3+c] = P[(N-1)*3+c];
    resU[m] = N - 1;
    const st = this.st, sn = this.sn;
    for (let k = 1; k < M - 1; k++) {
      const a = Math.max(1, k - 1), b = Math.min(M - 2, k + 1);
      let tx = sp[b*3] - sp[a*3], ty = sp[b*3+1] - sp[a*3+1], tz = sp[b*3+2] - sp[a*3+2];
      const l = Math.hypot(tx, ty, tz) || 1; st[k*3] = tx / l; st[k*3+1] = ty / l; st[k*3+2] = tz / l;
    }
    // caps
    for (let c = 0; c < 3; c++) {
      st[c] = st[3+c]; st[(M-1)*3+c] = st[(M-2)*3+c];
      sp[c] = sp[3+c] - st[3+c] * 0.35; sp[(M-1)*3+c] = sp[(M-2)*3+c] + st[(M-2)*3+c] * 0.35;
    }
    resU[0] = 0; resU[M-1] = N - 1;
    const ring = this.ring, V = this.verts;
    for (let k = 0; k < M; k++) {
      const u = resU[k], i0 = Math.min(N - 2, Math.floor(u)), f = u - i0, i1 = i0 + 1;
      let gx = G[i0*3] * (1 - f) + G[i1*3] * f, gy = G[i0*3+1] * (1 - f) + G[i1*3+1] * f, gz = G[i0*3+2] * (1 - f) + G[i1*3+2] * f;
      const tx = st[k*3], ty = st[k*3+1], tz = st[k*3+2];
      const d = gx * tx + gy * ty + gz * tz; gx -= d * tx; gy -= d * ty; gz -= d * tz;
      let l = Math.hypot(gx, gy, gz);
      if (l < 1e-4) { gx = ty; gy = -tx; gz = 0; l = Math.hypot(gx, gy, gz) || 1; }
      gx /= l; gy /= l; gz /= l;
      if (k > 0) { // keep continuity with previous frame
        const px = sn[k*3-3], py = sn[k*3-2], pz = sn[k*3-1];
        if (gx * px + gy * py + gz * pz < 0) { gx = -gx; gy = -gy; gz = -gz; }
      }
      sn[k*3] = gx; sn[k*3+1] = gy; sn[k*3+2] = gz;
      const bx = gx, by = gy, bz = gz; // width axis
      const hx = gy * tz - gz * ty, hy = gz * tx - gx * tz, hz = gx * ty - gy * tx;
      gx = hx; gy = hy; gz = hz; // thickness axis
      let ww = w[i0] * (1 - f) + w[i1] * f, hh = h[i0] * (1 - f) + h[i1] * f;
      const ex = shape[i0] * (1 - f) + shape[i1] * f;
      const ae = arrowEnd[i1];
      if (ae > 0) { ww = ww * (1 - ae) + ae * (w[i0] * 1.65 * (1 - f) + w[i1] * f); }
      if (k === 0 || k === M - 1) { ww *= 0.45; hh *= 0.45; }
      for (let j = 0; j < K; j++) {
        const a = (j + 0.5) / K * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
        const px = ww * Math.sign(ca) * Math.pow(Math.abs(ca), ex), py = hh * Math.sign(sa) * Math.pow(Math.abs(sa), ex);
        const o = (k * K + j) * 3;
        ring[o] = sp[k*3] + bx * px + gx * py; ring[o+1] = sp[k*3+1] + by * px + gy * py; ring[o+2] = sp[k*3+2] + bz * px + gz * py;
      }
      for (let j = 0; j < K; j++) {
        const v = (k * K + j) * 11;
        V[v+6] = col[i0*4] * (1 - f) + col[i1*4] * f; V[v+7] = col[i0*4+1] * (1 - f) + col[i1*4+1] * f;
        V[v+8] = col[i0*4+2] * (1 - f) + col[i1*4+2] * f; V[v+9] = col[i0*4+3] * (1 - f) + col[i1*4+3] * f;
        V[v+10] = u;
      }
    }
    for (let k = 0; k < M; k++) for (let j = 0; j < K; j++) {
      const o = (k * K + j) * 3, v = (k * K + j) * 11;
      const jn = ((j + 1) % K), jp = ((j + K - 1) % K);
      const kn = Math.min(M - 1, k + 1), kp = Math.max(0, k - 1);
      const ux = ring[(k*K+jn)*3] - ring[(k*K+jp)*3], uy = ring[(k*K+jn)*3+1] - ring[(k*K+jp)*3+1], uz = ring[(k*K+jn)*3+2] - ring[(k*K+jp)*3+2];
      const vx = ring[(kn*K+j)*3] - ring[(kp*K+j)*3], vy = ring[(kn*K+j)*3+1] - ring[(kp*K+j)*3+1], vz = ring[(kn*K+j)*3+2] - ring[(kp*K+j)*3+2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      // orient outward
      const cx = ring[o] - sp[k*3], cy = ring[o+1] - sp[k*3+1], cz = ring[o+2] - sp[k*3+2];
      if (nx * cx + ny * cy + nz * cz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const l = Math.hypot(nx, ny, nz) || 1;
      V[v] = ring[o]; V[v+1] = ring[o+1]; V[v+2] = ring[o+2];
      V[v+3] = nx / l; V[v+4] = ny / l; V[v+5] = nz / l;
    }
  };

  function Renderer(canvas) {
    const gl = this.gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance', preserveDrawingBuffer: true });
    if (!gl) throw new Error('WebGL2 is not available in this browser.');
    this.canvas = canvas;
    this.floatOK = !!gl.getExtension('EXT_color_buffer_float');
    this.progs = {
      ribbon: program(gl, RIBBON_VS, RIBBON_FS), ribbonS: program(gl, RIBBON_VS, RIBBON_FS, ['SHADOW']),
      sphere: program(gl, SPHERE_VS, SOLID_FS), sphereS: program(gl, SPHERE_VS, SOLID_FS, ['SHADOW']),
      cyl: program(gl, CYL_VS, SOLID_FS), cylS: program(gl, CYL_VS, SOLID_FS, ['SHADOW']),
      bg: program(gl, FS_TRI_VS, BG_FS), post: program(gl, FS_TRI_VS, POST_FS),
    };
    this.emptyVAO = gl.createVertexArray();
    this.shadowSize = 2048;
    this.shadowTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, this.shadowSize, this.shadowSize);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.shadowFB = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFB);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.shadowTex, 0);
    this.topSize = 512;
    this.topTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.topTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, this.topSize, this.topSize);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.topFB = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.topFB);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, this.topTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.w = 0; this.h = 0;
  }

  Renderer.prototype.resize = function (w, h) {
    const gl = this.gl;
    if (w === this.w && h === this.h) return;
    this.w = w; this.h = h;
    const fmt = this.floatOK ? gl.RGBA16F : gl.RGBA8;
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES));
    if (this.msFB) { gl.deleteFramebuffer(this.msFB); gl.deleteRenderbuffer(this.msColor); gl.deleteRenderbuffer(this.msDepth); gl.deleteFramebuffer(this.resFB); gl.deleteTexture(this.resTex); }
    this.msColor = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, this.msColor);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, fmt, w, h);
    this.msDepth = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, this.msDepth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
    this.msFB = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.msFB);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, this.msColor);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, this.msDepth);
    this.resTex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, this.resTex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, fmt, w, h);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.resFB = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, this.resFB);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.resTex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  };

  Renderer.prototype.initScene = function (data) {
    const gl = this.gl;
    const N = data.nres;
    this.ribbon = new Ribbon(N);
    this.ribVAO = gl.createVertexArray(); gl.bindVertexArray(this.ribVAO);
    this.ribVBO = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, this.ribVBO);
    gl.bufferData(gl.ARRAY_BUFFER, this.ribbon.verts.byteLength, gl.DYNAMIC_DRAW);
    const S = 44;
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, S, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, S, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, S, 24);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, S, 40);
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, this.ribbon.idx, gl.STATIC_DRAW);
    this.ribCount = this.ribbon.idx.length;

    // atoms
    const sph = icosphere(2);
    this.sphCount = sph.idx.length;
    const nA = data.atomRes.length;
    const elCol = { C: [0.36, 0.345, 0.32], N: [0.22, 0.33, 0.66], O: [0.62, 0.19, 0.15], S: [0.78, 0.62, 0.2] };
    const inst = new Float32Array(nA * 9);
    for (let a = 0; a < nA; a++) {
      const c = elCol[data.atomEl[a]] || [0.7, 0.7, 0.7];
      inst.set([data.atomXYZ[a*3], data.atomXYZ[a*3+1], data.atomXYZ[a*3+2], 0.24, c[0], c[1], c[2], 1, data.atomRes[a]], a * 9);
    }
    this.atomVAO = this._sphereVAO(sph, inst, nA);
    this.atomN = nA;
    this.atomCenter = [0, 0, 0];
    const cyl = cylinder(10);
    this.cylCount = cyl.idx.length;
    const nb = data.bonds.length / 2;
    const bi = new Float32Array(nb * 16);
    for (let b = 0; b < nb; b++) {
      const i = data.bonds[b*2], j = data.bonds[b*2+1];
      const ci = elCol[data.atomEl[i]] || [0.7, 0.7, 0.7], cj = elCol[data.atomEl[j]] || [0.7, 0.7, 0.7];
      bi.set([data.atomXYZ[i*3], data.atomXYZ[i*3+1], data.atomXYZ[i*3+2], 0.1,
        data.atomXYZ[j*3], data.atomXYZ[j*3+1], data.atomXYZ[j*3+2], data.atomRes[i],
        ci[0], ci[1], ci[2], 1, cj[0], cj[1], cj[2], 1], b * 16);
    }
    this.bondVAO = this._cylVAO(cyl, bi, nb);
    this.bondN = nb;
    // markers: up to 4 spheres, 2 cylinders
    this.markInst = new Float32Array(4 * 9);
    this.markVAO = this._sphereVAO(sph, this.markInst, 4, true);
    this.tetherInst = new Float32Array(2 * 16);
    this.tetherVAO = this._cylVAO(cyl, this.tetherInst, 2, true);
    gl.bindVertexArray(null);
  };

  Renderer.prototype._sphereVAO = function (mesh, inst, n, dynamic) {
    const gl = this.gl;
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, mesh.pos, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, ib); gl.bufferData(gl.ARRAY_BUFFER, inst, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 36, 0); gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 4, gl.FLOAT, false, 36, 16); gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3); gl.vertexAttribPointer(3, 1, gl.FLOAT, false, 36, 32); gl.vertexAttribDivisor(3, 1);
    const eb = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, eb); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.idx, gl.STATIC_DRAW);
    vao.instBuf = ib;
    return vao;
  };
  Renderer.prototype._cylVAO = function (mesh, inst, n, dynamic) {
    const gl = this.gl;
    const vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, mesh.pos, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 12, 0);
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, ib); gl.bufferData(gl.ARRAY_BUFFER, inst, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    for (let k = 0; k < 4; k++) { gl.enableVertexAttribArray(1 + k); gl.vertexAttribPointer(1 + k, 4, gl.FLOAT, false, 64, k * 16); gl.vertexAttribDivisor(1 + k, 1); }
    const eb = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, eb); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.idx, gl.STATIC_DRAW);
    vao.instBuf = ib;
    return vao;
  };

  // scene: {x, w, h, col, shape, smoothW, flipOK, arrowEnd, cam:{eye,target,fov}, center, radius,
  //         atomAlpha, fit (Float32Array 16), markers:[{p,r,color,a}], tether:{a,b}|null, time}
  Renderer.prototype.render = function (sc) {
    const gl = this.gl, w = this.w, h = this.h;
    this.ribbon.build(sc.x, sc.w, sc.h, sc.col, sc.shape, sc.smoothW, sc.flipOK, sc.arrowEnd);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.ribVBO);
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.ribbon.verts);

    const ca = new Float32Array(76 * 4);
    for (let i = 0; i < 76; i++) { ca[i*4] = sc.x[i*3]; ca[i*4+1] = sc.x[i*3+1]; ca[i*4+2] = sc.x[i*3+2]; }

    const asp = w / h;
    const dist = Math.hypot(sc.cam.eye[0] - sc.cam.target[0], sc.cam.eye[1] - sc.cam.target[1], sc.cam.eye[2] - sc.cam.target[2]);
    const R = sc.radius;
    const near = Math.max(1, dist - R * 3), far = dist + R * 8;
    const proj = M.persp(sc.cam.fov, asp, near, far);
    const view = M.lookAt(sc.cam.eye, sc.cam.target, [0, 1, 0]);
    const vp = M.mul(proj, view);
    this.lastVP = vp; this.lastView = view; this.lastProj = proj;

    const L = sc.lightDir;
    const C = sc.center;
    const ld = R * 3.2;
    const leye = [C[0] + L[0] * ld, C[1] + L[1] * ld, C[2] + L[2] * ld];
    const lview = M.lookAt(leye, C, Math.abs(L[1]) > 0.95 ? [1, 0, 0] : [0, 1, 0]);
    const lproj = M.ortho(-R * 1.15, R * 1.15, -R * 1.15, R * 1.15, 0.5, ld + R * 1.6);
    let lvp = M.mul(lproj, lview);
    const keyVP = lvp;
    const teye = [C[0], C[1] + R * 2, C[2]];
    const tview = M.lookAt(teye, C, [0, 0, 1]);
    const topVP = M.mul(M.ortho(-R * 1.6, R * 1.6, -R * 1.6, R * 1.6, 0.5, R * 6), tview);

    const atomsOn = sc.atomAlpha > 0.004;
    const self = this;
    function setCommon(pr) {
      const u = pr.u;
      gl.useProgram(pr.p);
      if (u.uView) gl.uniformMatrix4fv(u.uView, false, view);
      if (u.uProj) gl.uniformMatrix4fv(u.uProj, false, proj);
      if (u.uLightVP) gl.uniformMatrix4fv(u.uLightVP, false, lvp);
      if (u.uLightDir) gl.uniform3fv(u.uLightDir, L);
      if (u.uCamPos) gl.uniform3fv(u.uCamPos, sc.cam.eye);
      if (u.uCenter) gl.uniform3fv(u.uCenter, C);
      if (u.uRadius) gl.uniform1f(u.uRadius, R);
      if (u.uCA) gl.uniform4fv(u.uCA, ca);
      if (u.uShadow) { gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, self.shadowTex); gl.uniform1i(u.uShadow, 0); }
      if (u.uShadowTexel) gl.uniform2f(u.uShadowTexel, 1 / self.shadowSize, 1 / self.shadowSize);
      if (u.uNormalOff) gl.uniform1f(u.uNormalOff, Math.max(0.2, 2.3 * R / self.shadowSize * 2.0));
      if (u.uHaze) gl.uniform3fv(u.uHaze, [0.026, 0.025, 0.026]);
      if (u.uFogNear) gl.uniform1f(u.uFogNear, dist - R * 0.4);
      if (u.uFogFar) gl.uniform1f(u.uFogFar, dist + R * 1.3);
      if (u.uHazeAmt) gl.uniform1f(u.uHazeAmt, 0.62);
      if (u.uModel) gl.uniformMatrix4fv(u.uModel, false, sc.fit);
      if (u.uScale) gl.uniform1f(u.uScale, 1);
      if (u.uAlpha) gl.uniform1f(u.uAlpha, 1);
      if (u.uEmissive) gl.uniform1f(u.uEmissive, 0);
    }

    // shadow passes: key light, then an overhead map for the floor
    for (const [fb, size, vpm] of [[this.shadowFB, this.shadowSize, keyVP], [this.topFB, this.topSize, topVP]]) {
      lvp = vpm;
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.viewport(0, 0, size, size);
      gl.enable(gl.DEPTH_TEST); gl.depthMask(true); gl.disable(gl.BLEND);
      gl.clear(gl.DEPTH_BUFFER_BIT);
      gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(2.5, 6);
      setCommon(this.progs.ribbonS);
      gl.bindVertexArray(this.ribVAO); gl.drawElements(gl.TRIANGLES, this.ribCount, gl.UNSIGNED_SHORT, 0);
      if (false) {
        setCommon(this.progs.sphereS); gl.bindVertexArray(this.atomVAO); gl.drawElementsInstanced(gl.TRIANGLES, this.sphCount, gl.UNSIGNED_SHORT, 0, this.atomN);
        setCommon(this.progs.cylS); gl.bindVertexArray(this.bondVAO); gl.drawElementsInstanced(gl.TRIANGLES, this.cylCount, gl.UNSIGNED_SHORT, 0, this.bondN);
      }
      gl.disable(gl.POLYGON_OFFSET_FILL);
    }
    lvp = keyVP;

    // main pass
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.msFB);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.DEPTH_TEST);
    const bg = this.progs.bg;
    setCommon(bg);
    gl.uniformMatrix4fv(bg.u.uInvVP, false, M.inv(vp));
    gl.uniform1f(bg.u.uFloorY, sc.floorY);
    gl.uniform1f(bg.u.uAspect, asp);
    gl.uniform3fv(bg.u.uFloorCenter, C);
    gl.uniformMatrix4fv(bg.u.uTopVP, false, topVP);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, this.topTex); gl.uniform1i(bg.u.uTop, 1);
    gl.bindVertexArray(this.emptyVAO); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.enable(gl.DEPTH_TEST);
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
    setCommon(this.progs.ribbon);
    gl.bindVertexArray(this.ribVAO); gl.drawElements(gl.TRIANGLES, this.ribCount, gl.UNSIGNED_SHORT, 0);

    // markers (opaque)
    const nm = sc.markers.length;
    if (nm) {
      const mi = this.markInst; mi.fill(0);
      sc.markers.forEach((m, k) => mi.set([m.p[0], m.p[1], m.p[2], m.r, m.color[0], m.color[1], m.color[2], 1, -10], k * 9));
      gl.bindBuffer(gl.ARRAY_BUFFER, this.markVAO.instBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, mi);
      const p = this.progs.sphere; setCommon(p);
      gl.uniformMatrix4fv(p.u.uModel, false, IDENT); gl.uniform1f(p.u.uEmissive, 0.35);
      gl.bindVertexArray(this.markVAO); gl.drawElementsInstanced(gl.TRIANGLES, this.sphCount, gl.UNSIGNED_SHORT, 0, nm);
    }
    if (sc.tether) {
      const t = sc.tether, ti = this.tetherInst;
      ti.set([t.a[0], t.a[1], t.a[2], t.r, t.b[0], t.b[1], t.b[2], -10, t.color[0], t.color[1], t.color[2], 1, t.color[0], t.color[1], t.color[2], 1], 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.tetherVAO.instBuf); gl.bufferSubData(gl.ARRAY_BUFFER, 0, ti);
      const p = this.progs.cyl; setCommon(p);
      gl.uniformMatrix4fv(p.u.uModel, false, IDENT); gl.uniform1f(p.u.uEmissive, 0.5);
      gl.bindVertexArray(this.tetherVAO); gl.drawElementsInstanced(gl.TRIANGLES, this.cylCount, gl.UNSIGNED_SHORT, 0, 1);
    }

    // full-atom overlay: depth pre-pass, then blended colour
    if (atomsOn) {
      const drawAtoms = (sp, cp) => {
        setCommon(sp); gl.bindVertexArray(this.atomVAO); gl.drawElementsInstanced(gl.TRIANGLES, this.sphCount, gl.UNSIGNED_SHORT, 0, this.atomN);
        setCommon(cp); gl.bindVertexArray(this.bondVAO); gl.drawElementsInstanced(gl.TRIANGLES, this.cylCount, gl.UNSIGNED_SHORT, 0, this.bondN);
      };
      gl.colorMask(false, false, false, false);
      drawAtoms(this.progs.sphere, this.progs.cyl);
      gl.colorMask(true, true, true, true);
      gl.depthFunc(gl.LEQUAL); gl.depthMask(false);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      const a = sc.atomAlpha;
      setCommon(this.progs.sphere); gl.uniform1f(this.progs.sphere.u.uAlpha, a);
      gl.bindVertexArray(this.atomVAO); gl.drawElementsInstanced(gl.TRIANGLES, this.sphCount, gl.UNSIGNED_SHORT, 0, this.atomN);
      setCommon(this.progs.cyl); gl.uniform1f(this.progs.cyl.u.uAlpha, a);
      gl.bindVertexArray(this.bondVAO); gl.drawElementsInstanced(gl.TRIANGLES, this.cylCount, gl.UNSIGNED_SHORT, 0, this.bondN);
      gl.disable(gl.BLEND); gl.depthMask(true); gl.depthFunc(gl.LESS);
    }
    gl.disable(gl.CULL_FACE);

    // resolve + post
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, this.msFB);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.resFB);
    gl.blitFramebuffer(0, 0, w, h, 0, 0, w, h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);
    gl.disable(gl.DEPTH_TEST);
    const post = this.progs.post;
    gl.useProgram(post.p);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, this.resTex);
    gl.uniform1i(post.u.uTex, 0); gl.uniform1f(post.u.uTime, 0); gl.uniform1f(post.u.uAspect, asp);
    gl.bindVertexArray(this.emptyVAO); gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindVertexArray(null);
  };

  const IDENT = new Float32Array([1,0,0,0, 0,1,0,0, 0,0,1,0, 0,0,0,1]);

  // Best rotation (Horn quaternion) mapping native points A onto current points B. Returns column-major 4x4.
  function kabsch(A, B, N) {
    let ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
    for (let i = 0; i < N; i++) { ax += A[i*3]; ay += A[i*3+1]; az += A[i*3+2]; bx += B[i*3]; by += B[i*3+1]; bz += B[i*3+2]; }
    ax /= N; ay /= N; az /= N; bx /= N; by /= N; bz /= N;
    let Sxx=0,Sxy=0,Sxz=0,Syx=0,Syy=0,Syz=0,Szx=0,Szy=0,Szz=0;
    for (let i = 0; i < N; i++) {
      const x = A[i*3]-ax, y = A[i*3+1]-ay, z = A[i*3+2]-az, X = B[i*3]-bx, Y = B[i*3+1]-by, Z = B[i*3+2]-bz;
      Sxx += x*X; Sxy += x*Y; Sxz += x*Z; Syx += y*X; Syy += y*Y; Syz += y*Z; Szx += z*X; Szy += z*Y; Szz += z*Z;
    }
    const Nm = [
      [Sxx+Syy+Szz, Syz-Szy, Szx-Sxz, Sxy-Syx],
      [Syz-Szy, Sxx-Syy-Szz, Sxy+Syx, Szx+Sxz],
      [Szx-Sxz, Sxy+Syx, -Sxx+Syy-Szz, Syz+Szy],
      [Sxy-Syx, Szx+Sxz, Syz+Szy, -Sxx-Syy+Szz]];
    // Jacobi eigen decomposition
    const a = Nm.map(r => r.slice()), v = [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]];
    for (let sweep = 0; sweep < 30; sweep++) {
      let off = 0; for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) off += a[p][q] * a[p][q];
      if (off < 1e-14) break;
      for (let p = 0; p < 4; p++) for (let q = p + 1; q < 4; q++) {
        if (Math.abs(a[p][q]) < 1e-15) continue;
        const th = (a[q][q] - a[p][p]) / (2 * a[p][q]);
        const t = Math.sign(th || 1) / (Math.abs(th) + Math.sqrt(th * th + 1));
        const c = 1 / Math.sqrt(t * t + 1), s = t * c;
        for (let k = 0; k < 4; k++) { const akp = a[k][p], akq = a[k][q]; a[k][p] = c * akp - s * akq; a[k][q] = s * akp + c * akq; }
        for (let k = 0; k < 4; k++) { const apk = a[p][k], aqk = a[q][k]; a[p][k] = c * apk - s * aqk; a[q][k] = s * apk + c * aqk; }
        for (let k = 0; k < 4; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq; }
      }
    }
    let best = 0; for (let k = 1; k < 4; k++) if (a[k][k] > a[best][best]) best = k;
    const q0 = v[0][best], q1 = v[1][best], q2 = v[2][best], q3 = v[3][best];
    const R = [
      [q0*q0+q1*q1-q2*q2-q3*q3, 2*(q1*q2-q0*q3), 2*(q1*q3+q0*q2)],
      [2*(q1*q2+q0*q3), q0*q0-q1*q1+q2*q2-q3*q3, 2*(q2*q3-q0*q1)],
      [2*(q1*q3-q0*q2), 2*(q2*q3+q0*q1), q0*q0-q1*q1-q2*q2+q3*q3]];
    const m = new Float32Array(16);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) m[c * 4 + r] = R[r][c];
    m[12] = bx - (R[0][0]*ax + R[0][1]*ay + R[0][2]*az);
    m[13] = by - (R[1][0]*ax + R[1][1]*ay + R[1][2]*az);
    m[14] = bz - (R[2][0]*ax + R[2][1]*ay + R[2][2]*az);
    m[15] = 1;
    return m;
  }

  global.Renderer = Renderer;
  global.GLM = M;
  global.kabsch = kabsch;
})(window);
