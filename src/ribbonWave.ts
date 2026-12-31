import { coefficients, colorStops, fine, gaps, strong } from './ribbonShape'
import type { Sheet } from './Strands'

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
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('webgl2', { antialias: false, depth: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true })
  if (!context) return null
  const gl = context
  let phase = 0, last = 0, frame = 0
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  const at = (name: string) => gl.getUniformLocation(program, name)
  let tones: WebGLUniformLocation | null, size: typeof tones, axis: typeof tones, scale: typeof tones, turned: typeof tones
  // Asking for anything before the shaders are compiled would hold up the page.
  function check() {
    if (parallel && !gl.isContextLost() && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
      frame = requestAnimationFrame(check)
      return
    }
    frame = 0
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return lost()
    gl.useProgram(program)
    gl.uniform4fv(at('shape'), shape)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    tones = at('tones'); size = at('size'); axis = at('axis'); scale = at('scale'); turned = at('phase')
    ready()
  }
  canvas.addEventListener('webglcontextlost', lost)
  frame = requestAnimationFrame(check)

  function draw() {
    gl.uniform1f(turned, phase)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (curves * detail + 1), gaps + 3)
  }
  function tick(now: number) {
    frame = requestAnimationFrame(tick)
    // Every frame up to 100 Hz, every second or third one on faster screens, so the steps stay even.
    if (now - last < 9) return
    phase = (phase + Math.min(now - last, 50) * speed) % 1
    last = now
    draw()
  }
  function run(on: boolean) {
    if (on === !!frame) return
    cancelAnimationFrame(frame)
    frame = 0
    if (!on) return
    last = performance.now()
    frame = requestAnimationFrame(tick)
  }
  /** Take over the still drawing's size and colors. */
  function fit(sheet: Sheet) {
    const { ctx, width, height, left, token } = sheet
    if (canvas.width !== ctx.canvas.width) canvas.width = ctx.canvas.width
    if (canvas.height !== ctx.canvas.height) canvas.height = ctx.canvas.height
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    gl.uniform2f(size, width, height)
    gl.uniform2f(axis, left, sheet.axis)
    gl.uniform1f(scale, gl.drawingBufferWidth / width)
    gl.uniform3fv(tones, colorStops.flatMap((_, i) => {
      ctx.fillStyle = token(`--r${i + 1}`) // Reads back as #rrggbb.
      return [1, 3, 5].map(n => parseInt(String(ctx.fillStyle).slice(n, n + 2), 16) / 255)
    }))
    draw()
  }
  function close() {
    cancelAnimationFrame(frame)
    canvas.removeEventListener('webglcontextlost', lost)
    canvas.remove()
    // Browsers only allow a few of these at once and are slow to notice that one is gone.
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
  return { canvas, fit, run, close }
}
