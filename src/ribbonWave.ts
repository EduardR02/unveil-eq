import { coefficients, colorStops, fine, gaps, strong } from './ribbonShape'
import type { Sheet } from './Strands'
import { graphics, rgb } from './graphics'
import { clock, drift } from './motion'

/**
 * Lines passed per millisecond. Every point of the ribbon brightens and darkens as the lines go by. Eyes notice that
 * most from about 3 times a second, so a line takes over two seconds to reach the next one's place.
 */
const speed = 0.45 / 1000
/** Straight pieces per Bézier curve. */
const detail = 40
const shape = coefficients(), numbers = shape.length / 4, curves = (numbers - 3) / 6

// The graphics card works out every point, so a frame costs one number and one draw call. The two edges and the
// middle line stay, so the outline does too. The fine lines move across, each to where the next one was, which looks
// like the ribbon turning. A line fades while it leaves or reaches one that stays, so there is always the same
// amount of ribbon, and at phase 0 it is exactly the still drawing.
const vertex = `#version 300 es
precision highp float;
uniform vec4 shape[${numbers}];
uniform vec3 tones[${colorStops.length}];
uniform vec2 size, axis;
uniform float scale, phase;
out vec4 color;
out float across;
flat out float reach;
const float stops[${colorStops.length}] = float[](${colorStops.map(x => x.toFixed(1))});
void main() {
  bool moves = gl_InstanceID < ${gaps};
  float line = moves ? float(gl_InstanceID) + phase : float(gl_InstanceID - ${gaps}) * ${(gaps / 2).toFixed(1)};
  float t = line / ${gaps.toFixed(1)}, turn = 3.14159265 * t;
  vec4 parts = vec4(1, t, sin(turn), sin(2. * turn));
  int at = gl_VertexID / 2, curve = min(at / ${detail}, ${curves - 1});
  vec2 p[4];
  for (int i = 0; i < 4; i++) {
    int n = 2 * (3 * curve + i);
    p[i] = vec2(dot(shape[n], parts), dot(shape[n + 1], parts));
  }
  float q = float(at - curve * ${detail}) / ${detail.toFixed(1)}, r = 1. - q;
  vec2 stretch = scale * vec2(axis.y / 1000., size.y / 200.);
  vec2 point = r*r*r*p[0] + 3.*r*r*q*p[1] + 3.*r*q*q*p[2] + q*q*q*p[3];
  vec2 along = normalize((r*r*(p[1] - p[0]) + 2.*r*q*(p[2] - p[1]) + q*q*(p[3] - p[2])) * stretch);
  reach = scale * (moves ? ${fine.toFixed(1)} : ${strong.toFixed(1)});
  across = gl_VertexID % 2 == 0 ? reach : -reach;
  vec2 place = point * stretch + vec2(scale * axis.x, 0) + across * vec2(-along.y, along.x);
  gl_Position = vec4((place / (scale * size) * 2. - 1.) * vec2(1, -1), 0, 1);
  vec3 tone = tones[0];
  for (int i = 1; i < ${colorStops.length}; i++) tone = mix(tone, tones[i], clamp((point.x - stops[i - 1]) / (stops[i] - stops[i - 1]), 0., 1.));
  float near = abs(line - ${(gaps / 2).toFixed(1)});
  color = vec4(tone, dot(shape[${numbers - 1}], parts) * (moves ? min(1., min(near, ${(gaps / 2).toFixed(1)} - near)) : 1.));
}`
const fragment = `#version 300 es
precision highp float;
in vec4 color;
in float across;
flat in float reach;
out vec4 pixel;
void main() {
  float alpha = color.a * (.5 + .5 * cos(3.14159265 * min(abs(across) / reach, 1.)));
  pixel = vec4(color.rgb * alpha, alpha);
}`

export type Wave = NonNullable<ReturnType<typeof openWave>>

/**
 * The ribbon on a canvas of its own, turning. It can be used once `ready` was called. `lost` means it can't be drawn
 * anymore. Null if this browser has no graphics card for it.
 */
export function openWave(ready: () => void, lost: () => void) {
  let phase = 0, turned: WebGLUniformLocation | null
  const layer = graphics(vertex, fragment, () => {
    gl.uniform4fv(at('shape'), shape)
    turned = at('phase')
    ready()
  }, lost)
  if (!layer) return null
  const { gl, at, canvas, draw } = layer
  function paint() {
    gl.uniform1f(turned, phase)
    draw(curves * detail + 1, gaps + 3)
  }
  const run = clock(seconds => {
    phase = (seconds * 1000 * speed) % 1
    paint()
    return drift
  })
  function fit({ ctx, width, height, left, axis, scale, token }: Sheet) {
    layer!.fit(width, height, scale)
    gl.uniform2f(at('size'), width, height)
    gl.uniform2f(at('axis'), left, axis)
    gl.uniform1f(at('scale'), gl.drawingBufferWidth / width)
    gl.uniform3fv(at('tones'), colorStops.flatMap((_, i) => rgb(ctx, token(`--r${i + 1}`))))
    paint()
  }
  return { canvas, fit, run, close() { run(false); layer.close() } }
}
