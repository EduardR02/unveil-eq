import { index } from './grid'
import { splits } from './start/hearing'
import { steps } from './songStoryShapes'

// One strip per stroke, with a one-device-pixel coverage ramp at either edge. The two illustrations
// supply a centerline and ink. All the samples live on the GPU; only the pose changes between frames.
const header = `#version 300 es
precision highp float;
uniform highp sampler2D samples;
uniform vec4 plot; // start x, width, height, density
uniform int count;
out vec4 color;
out vec2 pixelPosition;
flat out vec4 segment;
flat out float radius;
`
const stroke = `
void main() {
  int i = gl_VertexID / 2;
  setup();
  if (alpha == 0.) { gl_Position = vec4(2.,2.,0.,1.); return; }
  vec2 p = point(i);
  vec2 prev = i == 0 ? p : point(i-1);
  vec2 a = i == 0 ? vec2(0) : normalize(p - prev);
  vec2 b = i == last ? vec2(0) : normalize(point(i+1) - p);
  vec2 along = normalize(a+b);
  radius = width * .5 * plot.w;
  float across = (gl_VertexID % 2 == 0 ? 1. : -1.) * (radius + .5);
  vec2 normal = vec2(-along.y, along.x) / max(.1, dot(along, i == 0 ? b : a));
  color = ink((p.x - plot.x) / plot.y);
  vec2 place = p + normal * (across / plot.w);
  pixelPosition = place * plot.w;
  segment = vec4(prev, p-prev) * plot.w;
  gl_Position = vec4((place / vec2(plot.x + plot.y, plot.z) * 2. - 1.) * vec2(1,-1), 0, 1);
}`
export const fragment = `#version 300 es
precision highp float;
in vec4 color;
in vec2 pixelPosition;
flat in vec4 segment;
flat in float radius;
out vec4 pixel;
void main() {
  // Distance to the finite segment rounds the joins like the canvas pen, even at sharp peaks.
  vec2 d = pixelPosition - segment.xy, v = segment.zw;
  float dist = length(d - v * clamp(dot(d,v) / dot(v,v), 0., 1.));
  float alpha = color.a * clamp(radius + .5 - dist, 0., 1.);
  pixel = vec4(color.rgb * alpha, alpha);
}`

// The same 3.5-bin sampling, hearing model and seven-second fold as the 2D pen.
const lastBin = index(20000), last = Math.ceil((lastBin - splits) / 3.5)
const ears = `
uniform vec3 tones[5];
uniform vec2 baseline;
uniform vec3 pose;
const int last = ${last};
float width, alpha, shift, depth, rise;
void setup() {
  int n = gl_InstanceID;
  float u = n < 2 ? float(1-n) : float(n-2) / float(count);
  width = n < 2 ? 1.5 : 1.05;
  alpha = pose.x * (n < 2 ? .85 : .44 + .38 * abs(2.*u - 1.));
  u += .03 * pose.z * sin(6.2831853 * u - pose.y);
  float spread = pose.x * (.9 + .1 * cos(pose.y));
  shift = 96. * .42 * spread * .95 * (2.*u - 1.);
  depth = .42 * spread * .55 * sin(6.2831853 * u);
  rise = spread * .75 * sin(3.14159265 * (1.5*u - .6));
}
vec2 point(int i) {
  float bin = min(${lastBin}, ${splits}. + 3.5 * float(i));
  vec2 ear = texelFetch(samples, ivec2(int(bin+.5),0), 0).zw;
  float p = bin + shift * ear.x;
  vec2 a = texelFetch(samples, ivec2(int(p),0), 0).xy;
  float b = texelFetch(samples, ivec2(int(p)+1,0), 0).x;
  float db = a.y + (mix(a.x,b,fract(p)) - a.y) * (1. + depth * ear.x) + rise * ear.y;
  return vec2(plot.x + plot.y * (bin - ${splits}.) / ${lastBin - splits}, baseline.x - baseline.y * db);
}
vec4 ink(float x) {
  vec3 c = mix(tones[0], tones[1], min(x/.3, 1.));
  c = mix(c, tones[2], clamp((x-.3)/.2,0.,1.));
  c = mix(c, tones[3], clamp((x-.5)/.18,0.,1.));
  c = mix(c, tones[4], clamp((x-.68)/.16,0.,1.));
  return vec4(c, alpha * min(1., (1.-x)/.16));
}`

const music = `
uniform vec4 amount, opacity;
uniform vec3 away;
uniform vec3 sky, pink;
const int last = ${steps};
float width, alpha, part;
int song;
void setup() {
  song = gl_InstanceID / count;
  int n = gl_InstanceID % count + 1;
  float u = float(n) / float(count);
  width = n == count ? 2.2 : 1.1;
  alpha = amount[song] * opacity[song] <= .01 ? 0. : opacity[song] * (n == count ? 1. : .3 + .3*u);
  part = amount[song] * u;
}
vec2 point(int i) {
  float x = float(i) / float(last);
  vec3 base = texelFetch(samples, ivec2(i,0), 0).xyz;
  float extra = texelFetch(samples, ivec2(i,1), 0)[song];
  float sway = song == 0 ? 1. : 1. + .07 * sin(x*7. - away.z + float(song-1)*2.);
  float heard = dot(base, vec3(1.,away.xy));
  return vec2(plot.x + x*plot.y, plot.z * (.57 - heard - extra * part * sway));
}
vec4 ink(float x) {
  return vec4(song == 0 || song == 3 ? pink : sky, alpha * min(1.,min(x/.12,(1.-x)/.1)));
}`

export const fan = { vertex: header + ears + stroke, points: last + 1 }
export const balance = { vertex: header + music + stroke, points: steps + 1 }
