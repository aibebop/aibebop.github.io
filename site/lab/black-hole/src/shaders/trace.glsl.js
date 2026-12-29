(function () {
  const BH = (window.BH = window.BH || {});
  BH.shaders = BH.shaders || {};

  BH.shaders.vertex = `#version 300 es
void main(){
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p*2.0 - 1.0, 0.0, 1.0);
}`;

  BH.shaders.trace = `#version 300 es
precision highp float;
precision highp int;

uniform vec2 u_res;
uniform vec3 u_xhat;      // observer position, unit vector
uniform mat3 u_basis;     // columns: right, up, forward of the observer's local frame
uniform float u_r0;
uniform float u_tanFov;
uniform float u_grav;     // mass in units of M (the gravity slider)
uniform float u_rout;
uniform float u_time;     // coordinate time in M
uniform float u_tscale;   // kelvin at the flux peak
uniform float u_shift;
uniform float u_fmax;
uniform float u_h0;
uniform int u_aa;
uniform int u_aaAll;
uniform int u_mode;       // 0 picture, 1 per-pixel diagnostics, 2 single probe ray
uniform vec4 u_probe;
uniform vec3 u_bb[64];

out vec4 o_col;

const float PI = 3.14159265358979;
const float TAU = 6.28318530717959;
const float RIN = 6.0;
const int MAXSTEPS = 300;

struct Ray { int kind; float r; float phi; int order; float umin; float umax; };

void rk4(inout float u, inout float w, float h, float M3){
  float k1u = w,             k1w = -u + M3*u*u;
  float ua = u + 0.5*h*k1u;
  float k2u = w + 0.5*h*k1w, k2w = -ua + M3*ua*ua;
  float ub = u + 0.5*h*k2u;
  float k3u = w + 0.5*h*k2w, k3w = -ub + M3*ub*ub;
  float uc = u + h*k3u;
  float k4u = w + h*k3w,     k4w = -uc + M3*uc*uc;
  u += h*(k1u + 2.0*k2u + 2.0*k3u + k4u)/6.0;
  w += h*(k1w + 2.0*k2w + 2.0*k3w + k4w)/6.0;
}

// u'' + u = 3 M u^2, RK4 in phi. The step lands exactly on each crossing of the disk plane
// and shrinks near the photon sphere (3 M u = 1).
Ray integrate(float u, float w, float phiNode, float phiMax, float rout){
  Ray R; R.kind = 3; R.r = 0.0; R.phi = 0.0; R.order = 0; R.umin = u; R.umax = u;
  float M3 = 3.0*u_grav;
  float phi = 0.0;
  for (int i = 0; i < MAXSTEPS; i++){
    float t = smoothstep(0.0, 0.5, abs(1.0 - M3*u));
    float h = u_h0*(0.4 + 0.6*t);
    bool atNode = false, atEnd = false;
    if (phi + h >= phiNode){ h = phiNode - phi; atNode = true; }
    if (phi + h >= phiMax){ h = phiMax - phi; atNode = false; atEnd = true; }
    float un = u, wn = w;
    rk4(un, wn, h, M3);
    if (un <= 0.0){
      // escape: locate u = 0 with a secant guess and one Newton correction
      float he = h*u/(u - un);
      float ue = u, we = w;
      rk4(ue, we, he, M3);
      R.kind = 0; R.phi = phi + he - ue/min(we, -1e-12);
      break;
    }
    phi += h; u = un; w = wn;
    R.umin = min(R.umin, u); R.umax = max(R.umax, u);
    if (u >= 0.5){ R.kind = 2; R.phi = phi; break; }
    if (atNode){
      float r = 1.0/u;
      if (r >= RIN && r <= rout){ R.kind = 1; R.r = r; R.phi = phi; break; }
      phiNode += PI; R.order++;
    }
    if (atEnd){ R.kind = 4; R.phi = phi; break; }
  }
  return R;
}

uint pcg(uint v){
  uint s = v*747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s)*277803737u;
  return (w >> 22u) ^ w;
}
uint hashi(ivec3 p){ return pcg(uint(p.x) + pcg(uint(p.y) + pcg(uint(p.z)))); }
float h01(uint h){ return float(h >> 8)*(1.0/16777216.0); }

vec3 bbColor(float T){
  float x = clamp(log(T/800.0)/log(62.5), 0.0, 1.0)*63.0;
  int i = min(int(x), 62);
  return mix(u_bb[i], u_bb[i + 1], x - float(i));
}

// Value noise, periodic in x with integer period.
float vnoiseP(vec2 p, int per, int seed){
  vec2 i = floor(p), f = p - i;
  f = f*f*(3.0 - 2.0*f);
  ivec2 I = ivec2(i);
  int x0 = I.x % per, x1 = (x0 + 1) % per;
  float a = h01(hashi(ivec3(x0, I.y, seed))),     b = h01(hashi(ivec3(x1, I.y, seed)));
  float c = h01(hashi(ivec3(x0, I.y + 1, seed))), d = h01(hashi(ivec3(x1, I.y + 1, seed)));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float diskLayer(float r, float phi, float tau, int seed){
  float ang = fract((phi - tau*pow(r, -1.5))/TAU) + 1.0;
  float v = log(r);
  // low-frequency warp so the streaks meander instead of lying combed
  float wa = vnoiseP(vec2(ang*5.0, v*5.0), 5, seed + 9) - 0.5;
  float wb = vnoiseP(vec2(ang*13.0, v*10.0), 13, seed + 10) - 0.5;
  float vw = v + 0.11*wa + 0.035*wb;
  float aw = ang + 0.010*wb;
  float n = 0.0;
  n += 0.34*vnoiseP(vec2(ang*3.0,  v*3.0),    3,  seed);
  n += 0.24*vnoiseP(vec2(aw*7.0,   vw*13.0),  7,  seed + 1);
  n += 0.20*(1.0 - abs(2.0*vnoiseP(vec2(aw*15.0, vw*41.0), 15, seed + 2) - 1.0));
  n += 0.13*vnoiseP(vec2(aw*36.0,  vw*120.0), 36, seed + 3);
  n += 0.09*(1.0 - abs(2.0*vnoiseP(vec2(aw*80.0, vw*310.0), 80, seed + 4) - 1.0));
  float knots = vnoiseP(vec2(aw*22.0, vw*20.0), 22, seed + 5);
  return n + 0.26*knots*knots*knots*knots;
}

// Two layers advected at the Keplerian rate; each is reborn while its weight is zero,
// so the shear stays bounded and the pattern never winds up.
float diskTex(float r, float phi){
  const float P = 110.0;
  float a = u_time/P;
  float p1 = fract(a), p2 = fract(a + 0.5);
  float w1 = 1.0 - abs(2.0*p1 - 1.0), w2 = 1.0 - abs(2.0*p2 - 1.0);
  int s1 = int(floor(a))*14, s2 = int(floor(a + 0.5))*14 + 7;
  float n1 = diskLayer(r, phi, (p1 + 0.12)*P, s1);
  float n2 = diskLayer(r, phi, (p2 + 0.12)*P, s2);
  return 0.5 + ((n1 - 0.5)*w1 + (n2 - 0.5)*w2)/sqrt(w1*w1 + w2*w2);
}

float ptFlux(float r){
  float x = sqrt(r);
  const float s3 = 1.7320508, s6 = 2.4494897;
  float br = x - s6 + 0.5*s3*log(((x + s3)*(s6 - s3))/((x - s3)*(s6 + s3)));
  return max(br, 0.0)/(x*x*x*x*x*(x*x - 3.0))/u_fmax;
}

float vnoise3(vec3 p){
  vec3 i = floor(p), f = p - i;
  f = f*f*(3.0 - 2.0*f);
  ivec3 I = ivec3(i);
  float n000 = h01(hashi(I)),                 n100 = h01(hashi(I + ivec3(1,0,0)));
  float n010 = h01(hashi(I + ivec3(0,1,0))),  n110 = h01(hashi(I + ivec3(1,1,0)));
  float n001 = h01(hashi(I + ivec3(0,0,1))),  n101 = h01(hashi(I + ivec3(1,0,1)));
  float n011 = h01(hashi(I + ivec3(0,1,1))),  n111 = h01(hashi(I + ivec3(1,1,1)));
  return mix(mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
             mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y), f.z);
}
float fbm3(vec3 p){
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 4; i++){ s += a*vnoise3(p); p = p*2.03 + 17.1; a *= 0.5; }
  return s;
}

vec3 starLayer(vec3 d, float N, float sig, float fw, int seed, float gain, float sharp){
  vec3 a = abs(d); vec2 uv; int face;
  if (a.x >= a.y && a.x >= a.z){ uv = d.yz/a.x; face = d.x > 0.0 ? 0 : 1; }
  else if (a.y >= a.z){ uv = d.zx/a.y; face = d.y > 0.0 ? 2 : 3; }
  else { uv = d.xy/a.z; face = d.z > 0.0 ? 4 : 5; }
  vec2 g = (uv*0.5 + 0.5)*N;
  vec2 id = floor(g), f = g - id;
  uint h = hashi(ivec3(ivec2(id), face*977 + seed));
  float hx = h01(h), hy = h01(pcg(h + 3u)), hb = h01(pcg(h + 17u)), ht = h01(pcg(h + 41u));
  vec2 c = 0.15 + 0.7*vec2(hx, hy);
  float dist = length(f - c)*(2.0/N)/pow(1.0 + dot(uv, uv), 0.75);
  float s = max(sig, 0.55*fw);
  float I = exp(-0.5*dist*dist/(s*s))*(sig*sig)/(s*s);
  return bbColor(mix(1450.0, 2400.0, ht))*(I*gain*pow(hb, sharp));
}

vec3 sky(vec3 d, float fw){
  const vec3 gn = vec3(0.4472, -0.3651, 0.8165);
  float lat = dot(d, gn);
  float band = exp(-lat*lat/0.035);
  float clouds = fbm3(d*3.1 + 4.0);
  float dust = smoothstep(0.38, 0.62, fbm3(d*6.3 + vec3(9.0, 2.0, 5.0) + 2.5*lat));
  float glow = band*(0.25 + 1.5*clouds*clouds)*mix(1.0, 0.25, dust*band);
  vec3 col = vec3(0.86, 0.9, 1.0)*glow*0.085 + vec3(0.6, 0.68, 1.0)*0.0003;
  float dens = 0.4 + 1.6*band*(1.0 - 0.6*dust);
  col += starLayer(d, 22.0, 0.00050, fw, 11, 7.0, 6.0);
  col += starLayer(d, 60.0, 0.00042, fw, 23, 2.2*dens, 5.0);
  col += starLayer(d, 150.0, 0.00036, fw, 37, 0.7*dens, 4.0);
  return col;
}

struct Geo { int kind; int order; float r; float az; float lz; vec3 dir; float b; };

Geo traceGeo(vec2 px){
  Geo g; g.r = 0.0; g.az = 0.0; g.dir = vec3(0.0);
  vec2 ndc = (2.0*px - u_res)/u_res.y;
  vec3 d = normalize(u_basis[2] + u_tanFov*(ndc.x*u_basis[0] + ndc.y*u_basis[1]));
  float sf0 = sqrt(1.0 - 2.0*u_grav/u_r0);
  float dr = dot(d, u_xhat);
  vec3 dt = d - dr*u_xhat;
  float sa = max(length(dt), 1e-6);
  vec3 that = dt/sa;
  float u0 = 1.0/u_r0;
  // local frame -> coordinate direction: the radial leg is shortened by sqrt(1 - 2M/r0)
  float w0 = -u0*dr*sf0/sa;
  float phiNode = mod(atan(-u_xhat.z, that.z), PI);
  if (phiNode < 1e-5) phiNode += PI;
  g.b = u_r0*sa/sf0;
  g.lz = -g.b*cross(u_xhat, that).z;
  Ray R = integrate(u0, w0, phiNode, 1e9, u_rout);
  g.kind = R.kind; g.order = R.order;
  if (R.kind == 0){
    g.dir = cos(R.phi)*u_xhat + sin(R.phi)*that;
  } else if (R.kind == 1){
    vec3 p = cos(R.phi)*u_xhat + sin(R.phi)*that;
    g.r = R.r; g.az = atan(p.y, p.x);
  }
  return g;
}

float gFactor(float r, float lz){
  if (u_shift < 0.5) return 1.0;
  float f0 = 1.0 - 2.0*u_grav/u_r0;
  float Om = sqrt(u_grav/(r*r*r));
  return sqrt(1.0 - 3.0*u_grav/r)/(sqrt(f0)*(1.0 - Om*lz));
}

vec3 shadeGeo(Geo g, float fw){
  if (g.kind == 0){
    float f0 = 1.0 - 2.0*u_grav/u_r0;
    float boost = u_shift > 0.5 ? 1.0/(f0*f0) : 1.0;
    return sky(g.dir, fw)*boost;
  }
  if (g.kind == 1){
    float m = exp(3.5*(diskTex(g.r, g.az) - 0.56));
    m *= 1.0 - smoothstep(0.86, 1.0, g.r/u_rout);
    // Half of the texture is a hotter or cooler patch, half is how much of the surface emits.
    float cover = sqrt(m);
    float Tn = pow(ptFlux(g.r)*cover, 0.25);
    float gf = gFactor(g.r, g.lz);
    float To = gf*Tn;
    float I = To*To*To*To*cover;
    return bbColor(To*u_tscale)*I;
  }
  return vec3(0.0);
}

const vec2 OFF[8] = vec2[8](
  vec2(-0.375, -0.125), vec2(0.125, -0.375), vec2(0.375, 0.125), vec2(-0.125, 0.375),
  vec2(-0.25, -0.4375), vec2(0.4375, -0.1875), vec2(0.1875, 0.4375), vec2(-0.4375, 0.25));

void main(){
  if (u_mode == 2){
    Ray R = integrate(u_probe.x, u_probe.y, 1e9, u_probe.z, 0.0);
    o_col = vec4(float(R.kind), R.phi, R.umin, R.umax);
    return;
  }
  vec2 px = gl_FragCoord.xy;
  Geo g0 = traceGeo(px);
  if (u_mode == 1){
    o_col = vec4(float(g0.kind), g0.r, g0.kind == 1 ? gFactor(g0.r, g0.lz) : 0.0, float(g0.order));
    return;
  }
  float pixAng = 2.0*u_tanFov/u_res.y;
  float fw = sqrt(length(dFdx(g0.dir))*length(dFdy(g0.dir)));
  fw = g0.kind == 0 ? clamp(fw, 0.5*pixAng, 0.2) : pixAng;
  float cls = float(g0.kind*8 + min(g0.order, 7));
  bool edge = fwidth(cls) > 0.0;
  bool ring = u_grav > 0.6 && abs(g0.b - 5.19615*u_grav) < 0.22;
  vec3 col = shadeGeo(g0, fw);
  if (u_aa > 0 && (edge || ring || u_aaAll == 1)){
    for (int i = 0; i < u_aa; i++){
      Geo gi = traceGeo(px + OFF[i]);
      col += shadeGeo(gi, fw);
    }
    col /= float(u_aa + 1);
  }
  o_col = vec4(col, 1.0);
}`;
})();
