(function () {
  const BH = (window.BH = window.BH || {});
  BH.shaders = BH.shaders || {};

  BH.shaders.down = `#version 300 es
precision highp float;
uniform sampler2D u_src;
uniform vec2 u_texel;
out vec4 o_col;
void main(){
  vec2 uv = gl_FragCoord.xy*u_texel*2.0;
  vec3 c = texture(u_src, uv + u_texel*vec2(-0.5, -0.5)).rgb + texture(u_src, uv + u_texel*vec2(0.5, -0.5)).rgb
         + texture(u_src, uv + u_texel*vec2(-0.5, 0.5)).rgb + texture(u_src, uv + u_texel*vec2(0.5, 0.5)).rgb;
  o_col = vec4(c*0.25, 1.0);
}`;

  BH.shaders.up = `#version 300 es
precision highp float;
uniform sampler2D u_low;
uniform sampler2D u_same;
uniform vec2 u_lowTexel;
uniform vec2 u_res;
out vec4 o_col;
void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec2 t = u_lowTexel;
  vec3 c = texture(u_low, uv).rgb*4.0;
  c += (texture(u_low, uv + vec2(t.x, 0.0)).rgb + texture(u_low, uv - vec2(t.x, 0.0)).rgb
      + texture(u_low, uv + vec2(0.0, t.y)).rgb + texture(u_low, uv - vec2(0.0, t.y)).rgb)*2.0;
  c += texture(u_low, uv + t).rgb + texture(u_low, uv - t).rgb
     + texture(u_low, uv + vec2(t.x, -t.y)).rgb + texture(u_low, uv + vec2(-t.x, t.y)).rgb;
  o_col = vec4(0.6*c/16.0 + texture(u_same, uv).rgb, 1.0);
}`;

  BH.shaders.composite = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D u_scene;
uniform sampler2D u_bloom;
uniform vec2 u_res;
uniform float u_exposure;
uniform float u_bloomAmt;
uniform float u_bloomNorm;
uniform float u_grain;
uniform float u_frame;
out vec4 o_col;

uint pcg(uint v){
  uint s = v*747796405u + 2891336453u;
  uint w = ((s >> ((s >> 28u) + 4u)) ^ s)*277803737u;
  return (w >> 22u) ^ w;
}
float curve(float x){ return clamp(x*(2.51*x + 0.03)/(x*(2.43*x + 0.59) + 0.14), 0.0, 1.0); }

void main(){
  vec2 uv = gl_FragCoord.xy/u_res;
  vec3 hdr = texture(u_scene, uv).rgb;
  vec3 glare = texture(u_bloom, uv).rgb*u_bloomNorm;
  vec3 c = (hdr + glare*u_bloomAmt)*u_exposure;
  // Tone curve on luminance keeps the blackbody hue; only the brightest values bleach to white.
  float L = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float Ld = pow(curve(L), 1.22);
  c *= Ld/max(L, 1e-6);
  c = mix(c, vec3(Ld), 0.85*smoothstep(0.8, 6.0, L));
  float mx = max(c.r, max(c.g, c.b));
  if (mx > 1.0) c = mix(c/mx, mix(vec3(Ld), c, (1.0 - Ld)/max(mx - Ld, 1e-4)), 0.3);
  c = clamp(c, 0.0, 1.0);
  c = mix(12.92*c, 1.055*pow(c, vec3(1.0/2.4)) - 0.055, step(0.0031308, c));
  uint h = pcg(uint(gl_FragCoord.x) + pcg(uint(gl_FragCoord.y) + pcg(uint(u_frame))));
  float n = (float(h & 0xffffu) + float(h >> 16))/65535.0 - 1.0;
  float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
  c += n*u_grain*mix(1.0, 0.3, lum);
  o_col = vec4(c, 1.0);
}`;
})();
