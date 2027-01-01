import { sizeCanvas } from './canvas'

/** A transparent layer for instanced lines. Keep the 2D picture until the program is actually usable. */
export function graphics(vertex: string, fragment: string, ready: () => void, lost: () => void) {
  const canvas = document.createElement('canvas')
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, powerPreference: 'low-power', failIfMajorPerformanceCaveat: true })
  if (!gl) return null
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  const check = () => {
    if (parallel && !gl.isContextLost() && !gl.getProgramParameter(program, parallel.COMPLETION_STATUS_KHR)) {
      frame = requestAnimationFrame(check)
      return
    }
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return lost()
    gl.useProgram(program)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
    ready()
  }
  let frame = requestAnimationFrame(check)
  canvas.addEventListener('webglcontextlost', lost)
  return {
    canvas, gl, at: (name: string) => gl.getUniformLocation(program, name),
    fit(width: number, height: number, scale: number) {
      sizeCanvas(canvas, width, height, scale)
      gl.viewport(0, 0, gl.drawingBufferWidth, gl.drawingBufferHeight)
    },
    draw(points: number, count: number) {
      gl.clear(gl.COLOR_BUFFER_BIT)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * points, count)
    },
    close() {
      cancelAnimationFrame(frame)
      canvas.removeEventListener('webglcontextlost', lost)
      canvas.remove()
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
  }
}

/** Resolve a CSS color through the canvas so the shader sees the same sRGB values. */
export function rgb(ctx: CanvasRenderingContext2D, color: string) {
  ctx.fillStyle = color
  const value = parseInt(ctx.fillStyle.slice(1), 16)
  return [(value >> 16) / 255, ((value >> 8) & 255) / 255, (value & 255) / 255]
}
