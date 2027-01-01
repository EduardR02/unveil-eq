import type { Picture } from './graphics'
import { clock } from './motion'
import * as ribbon from './ribbonWave'
import { balance, fan, fragment } from './sheets'
import { awayAt, ease, elsewhere, playlist, sharp, songsAt, songStoryTimes as T, steps, you } from './songStoryShapes'

// There is only one program per surface. Compiling it and waiting for the driver never blocks the audio UI.
export function render(canvas: OffscreenCanvas, picture: Picture, start: number, lost: () => void) {
  const context = canvas.getContext('webgl2', { antialias: false, depth: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true })
  if (!context) return null
  const gl = context, program = gl.createProgram()
  const wave = picture.kind === 'wave', shape = picture.kind === 'fan' ? fan : balance
  for (const [type, source] of [[gl.VERTEX_SHADER, wave ? ribbon.vertex : shape.vertex], [gl.FRAGMENT_SHADER, wave ? ribbon.fragment : fragment]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  const release = () => gl.getExtension('WEBGL_lose_context')?.loseContext()
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) { release(); return null }
  canvas.addEventListener('webglcontextlost', lost)
  gl.useProgram(program)
  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  const at = (name: string) => gl.getUniformLocation(program, name)
  const pose = at(wave ? 'phase' : picture.kind === 'fan' ? 'pose' : 'away')
  const amount = picture.kind === 'balance' ? at('amount') : null
  const opacity = picture.kind === 'balance' ? at('opacity') : null
  const points = wave ? ribbon.wave.points : shape.points
  let lines = ribbon.wave.lines, time = start, spread = picture.kind === 'fan' ? picture.spread : 1
  function draw() {
    if (wave) gl.uniform1f(pose, time * 1000 * ribbon.speed % 1)
    else if (picture.kind === 'fan') {
      const on = Math.min(1, time / 3)
      gl.uniform3f(pose, spread, 2 * Math.PI * time / 7, on * on * (3 - 2 * on))
    } else if (time === start) {
      const [first, second, third] = songsAt(time), [a, b] = awayAt(time)
      gl.uniform4f(amount, 1 - ease(time, T.move + 0.8, T.move + 2.3), first.amount, second.amount, third.amount)
      gl.uniform4f(opacity, ease(time, T.headphones + 1, T.headphones + 1.5), first.level, second.level, third.level)
      gl.uniform3f(pose, a, b, time * 1.5)
    } else gl.uniform3f(pose, 0, 0, time * 1.5)
    gl.clear(gl.COLOR_BUFFER_BIT)
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * points, lines)
  }
  if (wave) gl.uniform4fv(at('shape'), ribbon.wave.shape)
  else {
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    if (picture.kind === 'balance') {
      const row = 4 * (steps + 1), data = new Float32Array(row * 2)
      for (let i = 0; i <= steps; i++) {
        const j = 4 * i, k = row + j
        data[j] = you[i]; data[j + 1] = elsewhere[0][i]; data[j + 2] = elsewhere[1][i]
        data[k] = sharp[i]
        for (let n = 0; n < playlist.length; n++) data[k + 1 + n] = playlist[n].shape[i]
      }
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, steps + 1, 2, 0, gl.RGBA, gl.FLOAT, data)
    }
  }
  function fit(p: Picture) {
    const { width, height, left, scale, colors } = p
    const w = Math.round(width * scale), h = Math.round(height * scale)
    if (canvas.width !== w) canvas.width = w
    if (canvas.height !== h) canvas.height = h
    gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    if (p.kind === 'wave') {
      gl.uniform2f(at('size'), width, height)
      gl.uniform2f(at('axis'), left, p.axis)
      gl.uniform1f(at('scale'), gl.drawingBufferWidth / width)
      gl.uniform3fv(at('tones'), colors)
    } else {
      gl.uniform4f(at('plot'), left, width - left, height, scale)
      gl.uniform1i(at('count'), p.count)
      if (p.kind === 'fan') {
        spread = p.spread
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, p.samples.length / 4, 1, 0, gl.RGBA, gl.FLOAT, p.samples)
        gl.uniform3fv(at('tones'), colors)
        gl.uniform2f(at('baseline'), p.y, p.perDb)
        lines = p.count + 2
      } else {
        gl.uniform3fv(at('sky'), colors, 0, 3)
        gl.uniform3fv(at('pink'), colors, 3, 3)
        lines = p.count * 4
      }
    }
    draw()
  }
  fit(picture)
  const play = clock(seconds => { time = start + seconds; draw(); return 1000 / 30 })
  let active = false
  const drifting = () => spread === 1 && (picture.kind !== 'balance' || time >= T.rest)
  return {
    run(on: boolean) { active = on; play(active && drifting()) },
    fit(next: Picture | number) {
      if (typeof next === 'number') {
        if (picture.kind === 'balance') start = time = next
        else spread = next
        draw()
      } else fit(next)
      play(active && drifting())
    },
    close() { play(false); canvas.removeEventListener('webglcontextlost', lost); release() },
  }
}
