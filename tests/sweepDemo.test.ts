import { expect, test } from 'bun:test'
import { length, lines, loudness, moment, spot } from '../src/demoScript'

const times = Array.from({ length: length * 60 + 1 }, (_, i) => i / 60)

test('the demo marks the jump, loops it and evens it out', () => {
  let before = moment(0)
  for (const t of times) {
    const now = moment(t)
    // The tone only ever rises until the spot repeats, and never jumps on the way.
    if (!now.looping) {
      expect(now.x).toBeGreaterThanOrEqual(before.x)
      expect(now.x - before.x).toBeLessThan(0.01)
    }
    expect(now.jump).toBeLessThanOrEqual(before.jump)
    before = now
  }
  expect(moment(9.69).x).toBeGreaterThan(spot.hi)
  const middle = (spot.lo + spot.hi) / 2, end = moment(length)
  expect(loudness(middle, 1) - loudness(0.385, 1)).toBeGreaterThan(0.35)
  // The rise is gradual, stays up around the spot and is still there at the end.
  for (const x of [0.385, 0.5, spot.lo - 0.03, spot.hi + 0.03]) expect(loudness(x, end.jump) - loudness(0, 0)).toBeGreaterThan(0.12)
  expect(loudness(1, 0)).toBeLessThan(loudness(0.5, 0) - 0.15)
  expect(Math.abs(loudness(middle, end.jump) - loudness(spot.hi + 0.025, end.jump))).toBeLessThan(0.02)
})

test('every sentence gets its turn, and its still picture belongs to it', () => {
  expect([...new Set(times.map(t => moment(t).line))]).toEqual(lines.map((_, i) => i))
  for (const [i, { still }] of lines.entries()) expect(moment(still).line).toBe(i)
})
