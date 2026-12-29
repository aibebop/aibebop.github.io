(function (root) {
  'use strict';
  const NI = root.NI = root.NI || {};

  const VERT = `#version 300 es
  in vec2 aPos;
  out vec2 vUv;
  void main() { vUv = aPos * 0.5 + 0.5; gl_Position = vec4(aPos, 0.0, 1.0); }`;

  // The ground the fibre hangs in front of: dark silk with a slow mist, a
  // thread texture and sparse gold leaf. uDeco = 0 gives the plain ground.
  const BACKGROUND = `#version 300 es
  precision highp float;
  uniform vec3 uBg0, uBg1, uMist, uFleck;
  uniform float uTime, uPx, uDeco;
  in vec2 vUv;
  out vec4 o;
  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  float vnoise(vec2 p) {
    vec2 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
  }
  float fbm(vec2 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 4; i++) { s += a * vnoise(p); p = p * 2.03 + 17.1; a *= 0.5; }
    return s;
  }
  void main() {
    vec2 p = vUv - vec2(0.5, 0.52);
    float v = exp(-dot(p, p) * 3.2);
    vec3 c = mix(uBg0, uBg1, v);
    if (uDeco > 0.0) {
      vec2 px = gl_FragCoord.xy / uPx;
      vec2 q = vec2(vUv.x * 1.6 + uTime * 0.004, vUv.y * 5.5);
      float m = fbm(q + vec2(0.0, fbm(q * 0.6 + 3.0) * 1.4));
      float band = smoothstep(0.42, 0.78, m) * smoothstep(0.02, 0.4, vUv.y) * smoothstep(1.0, 0.55, vUv.y);
      c += uMist * band;
      float weave = vnoise(px * vec2(0.9, 0.06)) * 0.5 + vnoise(px * vec2(0.06, 0.9) + 9.0) * 0.5;
      c *= 0.84 + 0.32 * weave;
      vec2 cell = floor(px / 2.6);
      float h = hash(cell);
      float where = smoothstep(0.5, 0.74, vnoise(px * 0.0035 + 5.0));
      c += uFleck * step(0.9978, h) * where * (0.55 + 0.45 * sin(uTime * 0.6 + h * 60.0));
    }
    o = vec4(c, 1.0);
  }`;

  // Every point is a piece of the fibre: membrane dust, an ion channel, an ion
  // in transit, a grain of the myelin sheath, or a grain of a ripple ring.
  // Positions come from four random seeds; state comes from the solver's data
  // textures; colours come from the palette in uPal.
  const FIBER_V = `#version 300 es
  precision highp float;
  in vec4 aSeed;
  uniform mat4 uVP;
  uniform vec3 uEye;
  uniform float uLw, uX0w, uX0, uSpan, uLen, uTime, uZ, uProj, uFocus, uCoc, uFog, uKind, uGain;
  uniform float uMyelin, uSheath, uLint, uNodeHalf, uPara;
  uniform vec4 uRing;
  uniform vec3 uRingCol;
  uniform sampler2D uD0, uD1;
  out vec3 vCol;

  const float TAU = 6.2831853;
  const vec3 LDIR = vec3(0.25, 0.86, 0.44);
  // Palette: resting membrane, first flush, rising, peak, open sodium channel,
  // inactivated sodium channel, open potassium channel, undershoot, sheath.
  uniform vec3 uPal[9];
  #define REST uPal[0]
  #define FLUSH uPal[1]
  #define WARM uPal[2]
  #define HOT uPal[3]
  #define NA_OPEN uPal[4]
  #define SPENT uPal[5]
  #define COOL uPal[6]
  #define UNDER uPal[7]
  #define SHEATH uPal[8]

  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }

  vec3 voltageGlow(float V) {
    float t = V + 65.0;
    if (t >= 0.0) {
      float u = clamp(t / 105.0, 0.0, 1.0);
      vec3 c = mix(FLUSH, WARM, smoothstep(0.05, 0.45, u));
      c = mix(c, HOT, smoothstep(0.62, 1.0, u));
      return c * pow(u, 0.9) * 1.15;
    }
    return UNDER * clamp(-t / 12.0, 0.0, 1.0) * 0.30;
  }

  void main() {
    float xw = mod(aSeed.x * uLw - uX0w, uLw);
    float xcm = uX0 + xw / uLw * uSpan;
    bool onNode = uMyelin > 0.5 && (uKind == 1.0 || uKind == 2.0);
    if (onNode) {
      float k = floor(xcm / uLint + 0.5);
      xcm = k * uLint + (fract(aSeed.x * 917.3 + aSeed.w * 3.7) - 0.5) * 2.0 * uNodeHalf;
      xw = (xcm - uX0) / uSpan * uLw;
    }
    if (uKind == 4.0) {
      xcm = uRing.x;
      xw = (xcm - uX0) / uSpan * uLw + (aSeed.x - 0.5) * 0.12;
    }
    float u = xw / uLw;
    vec4 d0 = texture(uD0, vec2(u, 0.5));
    vec4 d1 = texture(uD1, vec2(u, 0.5));
    float prof = 0.0;
    if (uMyelin > 0.5) {
      float k = floor(xcm / uLint + 0.5);
      prof = smoothstep(uNodeHalf, uNodeHalf + uPara, abs(xcm - k * uLint));
    }

    float th = aSeed.y * TAU;
    float r = 1.0;
    float size = 0.012;
    vec3 col = vec3(0.0);
    vec3 n = vec3(0.0, cos(th), sin(th));
    float lit = 0.35 + 0.65 * max(dot(n, LDIR), 0.0);
    float V = d0.r;

    if (uKind == 0.0) {
      r = 1.0 + (aSeed.z - 0.5) * 0.03;
      col = REST * 0.15 * lit + voltageGlow(V) * 0.6;
      if (uMyelin > 0.5) col *= mix(1.0, 0.30, prof);
      size = 0.010;
    } else if (uKind == 1.0) {
      float open = 0.0;
      float tq = floor(uTime * 5.0 + aSeed.w * 5.0);
      float ra = hash(vec2(aSeed.w * 91.7, tq)), rb = hash(vec2(aSeed.z * 57.3 + 3.1, tq));
      if (aSeed.z < 0.6) {
        float m3 = d0.g * d0.g * d0.g;
        if (ra > d0.b) { col = SPENT * 0.5; size = 0.013; }
        else if (rb < m3) { col = NA_OPEN * 3.0; size = 0.030; open = 1.0; }
        else { col = REST * 0.34 * lit; size = 0.014; }
      } else {
        float n4 = d0.a * d0.a * d0.a * d0.a;
        if (rb < n4) { col = COOL * 1.25; size = 0.024; open = 1.0; }
        else { col = mix(REST, COOL, 0.22) * 0.30 * lit; size = 0.014; }
      }
      if (uMyelin > 0.5) col *= mix(0.22, 0.6, open);
    } else if (uKind == 2.0) {
      // Ions in transit: illustration, drawn only where the computed current flows.
      float ph = fract(aSeed.w + uTime * (0.55 + 0.5 * aSeed.z));
      float win = sin(3.14159 * ph);
      vec3 cNa = HOT * 1.6, cK = COOL * 1.3;
      if (aSeed.z < 0.5) {
        r = mix(1.50, 0.50, ph);
        col = cNa * win * pow(clamp(abs(d1.r), 0.0, 1.0), 0.8);
      } else {
        r = mix(0.70, 1.60, ph);
        col = cK * win * pow(clamp(abs(d1.g), 0.0, 1.0), 0.8);
      }
      size = 0.018;
    } else if (uKind == 3.0) {
      float layer = floor(aSeed.z * 4.0) / 3.0;
      r = 1.06 + uSheath * (0.25 + 0.75 * layer) * prof;
      col = SHEATH * (0.06 + 0.20 * lit * lit) * smoothstep(0.05, 0.4, prof);
      col += voltageGlow(V) * 0.035;
      size = 0.012;
    } else {
      // A ripple ring where a note sounds, broken like a dry brush stroke.
      r = uRing.y * (1.0 + (aSeed.z - 0.5) * uRing.w);
      float sweep = 0.5 + 0.5 * sin(th * 2.0 + uRing.x * 41.0);
      float bristle = hash(vec2(floor(aSeed.y * 90.0), floor(uRing.x * 61.0)));
      col = uRingCol * uRing.z * smoothstep(0.08, 0.75, sweep) * (0.35 + 0.65 * bristle);
      size = 0.012;
    }

    vec3 pos = vec3(xw, r * n.y, r * n.z + uZ);
    vec4 clip = uVP * vec4(pos, 1.0);
    float depth = max(clip.w, 0.01);
    float dist = length(pos - uEye);

    float fade = smoothstep(0.0, 0.035 * uLw, xw) * (1.0 - smoothstep(0.6 * uLw, 0.97 * uLw, xw));
    fade *= step(0.0, xcm) * step(xcm, uLen);
    fade *= smoothstep(0.7, 2.8, dist) * exp(-dist / uFog);

    float px = size * 2.0 * uProj / depth;
    float coc = uCoc * uProj * abs(1.0 / depth - 1.0 / uFocus);
    float final = max(px + coc, 1.3);
    float energy = min(px * px, final * final) / (final * final);
    col *= fade * energy * uGain;

    if (max(col.r, max(col.g, col.b)) < 0.0015) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 1.0; }
    else { gl_Position = clip; gl_PointSize = min(final, 72.0); }
    vCol = col;
  }`;

  const FIBER_F = `#version 300 es
  precision highp float;
  in vec3 vCol;
  out vec4 o;
  void main() {
    vec2 p = gl_PointCoord * 2.0 - 1.0;
    float a = smoothstep(1.0, 0.45, length(p));
    o = vec4(vCol * a, 1.0);
  }`;

  const BRIGHT = `#version 300 es
  precision highp float;
  uniform sampler2D uTex;
  uniform vec2 uTexel;
  uniform float uThresh;
  in vec2 vUv;
  out vec4 o;
  void main() {
    vec3 c = vec3(0.0);
    c += texture(uTex, vUv + uTexel * vec2(-0.5, -0.5)).rgb;
    c += texture(uTex, vUv + uTexel * vec2(0.5, -0.5)).rgb;
    c += texture(uTex, vUv + uTexel * vec2(-0.5, 0.5)).rgb;
    c += texture(uTex, vUv + uTexel * vec2(0.5, 0.5)).rgb;
    c *= 0.25;
    float l = max(c.r, max(c.g, c.b));
    float k = max(l - uThresh, 0.0) / max(l, 1e-4);
    o = vec4(min(c * k, vec3(12.0)), 1.0);
  }`;

  const BLUR = `#version 300 es
  precision highp float;
  uniform sampler2D uTex;
  uniform vec2 uDir;
  in vec2 vUv;
  out vec4 o;
  void main() {
    vec3 c = texture(uTex, vUv).rgb * 0.227027;
    c += (texture(uTex, vUv + uDir * 1.384615).rgb + texture(uTex, vUv - uDir * 1.384615).rgb) * 0.316216;
    c += (texture(uTex, vUv + uDir * 3.230769).rgb + texture(uTex, vUv - uDir * 3.230769).rgb) * 0.070270;
    o = vec4(c, 1.0);
  }`;

  const COMPOSITE = `#version 300 es
  precision highp float;
  uniform sampler2D uScene, uB1, uB2, uB3;
  uniform float uTime, uExposure;
  in vec2 vUv;
  out vec4 o;
  float hash(vec2 p) {
    vec3 p3 = fract(vec3(p.xyx) * 0.1031);
    p3 += dot(p3, p3.yzx + 33.33);
    return fract((p3.x + p3.y) * p3.z);
  }
  vec3 aces(vec3 x) {
    return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
  }
  void main() {
    vec3 c = texture(uScene, vUv).rgb;
    vec3 b = texture(uB1, vUv).rgb * 0.16 + texture(uB2, vUv).rgb * 0.13 + texture(uB3, vUv).rgb * 0.11;
    c = (c + b) * uExposure;
    vec2 p = vUv - 0.5;
    c *= 1.0 - dot(p, p) * 0.55;
    c = aces(c);
    c = pow(c, vec3(1.0 / 2.2));
    c += (hash(gl_FragCoord.xy + fract(uTime) * 311.7) - 0.5) * 0.014;
    o = vec4(c, 1.0);
  }`;

  NI.shaders = { VERT, BACKGROUND, FIBER_V, FIBER_F, BRIGHT, BLUR, COMPOSITE };
})(typeof self !== 'undefined' ? self : this);
