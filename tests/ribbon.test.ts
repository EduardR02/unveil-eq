import { expect, test } from 'bun:test'
import { coefficients, gaps, strand } from '../src/ribbonShape'
import { openWave } from '../src/ribbonWave'
import type { Sheet } from '../src/Strands'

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

test('the ribbon turns only while it runs and gives its context back', () => {
  const phases: number[] = [], frames = new Map<number, (now: number) => void>()
  let id = 0, draws = 0, contexts = 1, compiled = false, ready = 0
  const calls: Record<string, unknown> = {
    getUniformLocation: (_: unknown, name: string) => name,
    uniform1f: (name: string, value: number) => { if (name === 'phase') phases.push(value) },
    drawArraysInstanced: () => { draws++ },
    getExtension: (name: string) => name === 'WEBGL_lose_context' ? { loseContext: () => { contexts-- } } : { COMPLETION_STATUS_KHR: 'done' },
    getProgramParameter: (_: unknown, name: string) => name === 'done' ? compiled : true,
    isContextLost: () => false, LINK_STATUS: 'linked', drawingBufferWidth: 200, drawingBufferHeight: 100,
  }
  const gl = new Proxy(calls, { get: (own, name: string) => own[name] ?? (() => ({})) })
  const canvas = Object.assign(new EventTarget(), { getContext: () => gl, remove() {} })
  const kept = { document: globalThis.document, requestAnimationFrame: globalThis.requestAnimationFrame, cancelAnimationFrame: globalThis.cancelAnimationFrame }
  Object.assign(globalThis, {
    document: { createElement: () => canvas },
    requestAnimationFrame: (run: (now: number) => void) => { frames.set(++id, run); return id },
    cancelAnimationFrame: (n: number) => { frames.delete(n) },
  })
  function frame(now: number) {
    const due = [...frames.values()]
    frames.clear()
    for (const run of due) run(now)
  }
  try {
    const wave = openWave(() => { ready++ }, () => {})!
    frame(0)
    expect(ready).toBe(0) // Still compiling.
    compiled = true
    frame(0)
    expect(ready).toBe(1)
    expect(frames.size).toBe(0)

    const ctx = { canvas: { width: 200, height: 100 }, fillStyle: '#000000' }
    wave.fit({ ctx, width: 100, height: 50, left: 10, axis: 80, token: () => '#7feac6' } as unknown as Sheet)
    expect(phases).toEqual([0]) // It starts from the still drawing.

    wave.run(true)
    const start = performance.now() + 20
    for (let i = 0; i <= 60; i++) frame(start + i * 1000 / 60)
    expect(draws).toBe(62)
    expect(phases.every(phase => phase >= 0 && phase < 1)).toBe(true)
    // One second takes every line 1.275 places further, however long it was away before.
    expect((phases.at(-1)! - phases[1] + 1) % 1).toBeCloseTo(0.275, 6)

    wave.run(false)
    expect(frames.size).toBe(0)
    wave.run(true)
    frame(start + 60_000)
    expect((phases.at(-1)! - phases.at(-2)! + 1) % 1).toBeLessThan(0.07)

    wave.close()
    expect(frames.size).toBe(0)
    expect(contexts).toBe(0)
  } finally {
    Object.assign(globalThis, kept)
  }
})
