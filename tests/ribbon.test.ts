import { expect, test } from 'bun:test'
import { coefficients, gaps, strand } from '../src/ribbonShape'
import { render } from '../src/renderer'

test('the graphics card gets the same strands as the still drawing', () => {
  const shape = coefficients()
  for (let i = 0; i <= gaps; i++) {
    const t = i / gaps, parts = [1, t, Math.sin(Math.PI * t), Math.sin(2 * Math.PI * t)]
    const { points, alpha } = strand(t)
    expect(shape.length).toBe(4 * (points.length + 1))
    for (const [n, value] of [...points, alpha].entries()) {
      expect(parts.reduce((sum, part, k) => sum + part * shape[4 * n + k], 0)).toBeCloseTo(value, 3)
    }
  }
})

test('the worker turns the ribbon at 0.45 lines per second and releases its context', () => {
  const phases: number[] = []
  let releases = 0, draws = 0
  const calls: Record<string, unknown> = {
    getUniformLocation: (_: unknown, name: string) => name,
    uniform1f: (name: string, value: number) => { if (name === 'phase') phases.push(value) },
    drawArraysInstanced: () => { draws++ },
    getExtension: () => ({ loseContext: () => releases++ }),
    getProgramParameter: () => true, drawingBufferWidth: 200, drawingBufferHeight: 100,
  }
  const gl = new Proxy(calls, { get: (own, name: string) => own[name] ?? (() => ({})) })
  const canvas = Object.assign(new EventTarget(), { getContext: () => gl }) as unknown as OffscreenCanvas
  const saved = { requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame, setTimeout, clearTimeout }
  let wake: (() => void) | undefined, frame: FrameRequestCallback | undefined
  Object.assign(globalThis, {
    setTimeout: (run: () => void) => { wake = run; return 1 },
    clearTimeout: () => { wake = undefined },
    requestAnimationFrame: (run: FrameRequestCallback) => { frame = run; return 1 },
    cancelAnimationFrame: () => { frame = undefined },
  })
  try {
    const wave = render(canvas, { kind: 'wave', width: 100, height: 50, scale: 2, left: 10, axis: 80, colors: [1,1,1] }, 0, () => {})!
    expect(phases).toEqual([0])
    wave.run(true)
    const start = performance.now() + 100
    frame!(start)
    for (let i = 1; i <= 30; i++) {
      wake!()
      frame!(start + i * 1000 / 30)
    }
    expect(phases.at(-1)).toBeCloseTo(.45, 6)
    expect(draws).toBe(32)
    wave.run(false)
    expect(wake).toBeUndefined()
    expect(frame).toBeUndefined()
    wave.run(true)
    frame!(start + 60_000)
    expect(phases.at(-1)).toBe(phases.at(-2))
    wave.close()
    expect(frame).toBeUndefined()
    expect(wake).toBeUndefined()
    expect(releases).toBe(1)
  } finally { Object.assign(globalThis, saved) }
})
