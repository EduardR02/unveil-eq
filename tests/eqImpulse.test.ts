import { expect, test } from 'bun:test'
import { preparePink, renderImpulses } from '../src/eqImpulse'
import { flat } from '../src/grid'
import { matchLoop, playbackTrim } from '../src/loudness'
import { pinkTable } from '../src/pink'
import { measureSpectrum, MusicFilter, PinkFilter } from '../src/playback-dsp'

const rate = 48000
const signal = Float32Array.from({ length: 16384 }, (_, i) => 0.2 * Math.sin(i / 9) + 0.1 * Math.sin(i / 2))
const power = measureSpectrum(rate, rate, signal)
const curve = flat().map((_, i) => 4 * Math.sin(i / 20)), right = flat().map((_, i) => 3 * Math.cos(i / 30))

test('the worker makes the same filters as the page, at the same level', () => {
  const eq = new MusicFilter(power)
  const [mono, stereo] = renderImpulses({
    binHz: power.binHz, bins: power.leftPower.length, reference: power.reference, settings: [{ curve }, { curve, right }],
  })
  for (const mode of ['off', 'full', 'adaptive'] as const) {
    const match = matchLoop(power, { mode, center: { curve: flat() }, a: { curve: flat() }, b: { curve } })
    for (const [made, other] of [[mono, undefined], [stereo, right]] as const) {
      const left = new Float32Array(eq.size), second = new Float32Array(eq.size)
      const baked = eq.impulse(curve, left, other && { curve: other, out: second }, mode === 'off' ? null : power)
      const page = 10 ** ((playbackTrim(match, curve, other, baked) - baked) / 20)
      const worker = 10 ** (playbackTrim(match, curve, other) / 20)
      const furthest = (a: Float32Array, b: Float32Array) => a.reduce((most, x, i) => Math.max(most, Math.abs(x * page - b[i] * worker)), 0)
      expect(furthest(left, made.left)).toBeLessThan(1e-7)
      expect(made.right === undefined).toBe(other === undefined)
      if (made.right) expect(furthest(second, made.right)).toBeLessThan(1e-7)
    }
  }
})

test('the worker prepares the same pink noise and filters as the page', () => {
  const page = new PinkFilter(rate), setting = { curve, right, ceilingPeak: 3 }
  const { impulses: [made], table } = preparePink({ rate, table: true, pink: setting })
  const left = new Float32Array(page.size), other = new Float32Array(page.size)
  page.impulse(curve, left, 3, { curve: right, out: other })
  expect(made.left).toEqual(left)
  expect(made.right).toEqual(other)
  expect(table).toEqual(pinkTable())
  expect(preparePink({ rate, table: false, pink: { curve, ceilingPeak: 0 } }).table).toBeUndefined()
})
