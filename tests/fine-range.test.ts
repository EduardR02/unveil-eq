import { expect, test } from 'bun:test'
import { drawRange, moveRange, normalizeRange } from '../src/fine-range'

const warmth = { lowHz: 100, highHz: 300 }

test('drawing across the same notes in either direction keeps the exact frequency limits', () => {
  const from = Math.log2(100 / 20) / 10, to = Math.log2(300 / 20) / 10
  expect(drawRange(from, to)).toEqual(warmth)
  expect(drawRange(to, from)).toEqual(warmth)
  expect(drawRange(Math.log2(500) / 10, to)).toEqual({ lowHz: 300, highHz: 10000 })
  expect(drawRange(from, 1.5)).toEqual({ lowHz: 100, highHz: 20480 })
  expect(drawRange(from, -0.5)).toEqual({ lowHz: 20, highHz: 100 })
})

test('crossing the anchor stays audible, even against a frequency stop', () => {
  for (const point of [0, 0.5, 1]) {
    const { lowHz, highHz } = drawRange(point, point)
    expect(lowHz).toBeGreaterThanOrEqual(20)
    expect(highHz).toBeLessThanOrEqual(20480)
    expect(Math.log2(highHz / lowHz)).toBeGreaterThanOrEqual(1 / 6)
    expect(Math.log2(highHz / lowHz)).toBeLessThan(0.21)
  }
})

test('moving a band preserves its octave span, even against either stop', () => {
  expect(moveRange(warmth, 'band', 1)).toEqual({ lowHz: 200, highHz: 600 })
  expect(moveRange(warmth, 'band', -10)).toEqual({ lowHz: 20, highHz: 60 })
  expect(moveRange(warmth, 'band', 10)).toEqual({ lowHz: 6827, highHz: 20480 })
})

test('independent handles stop before crossing and do not move the opposite edge', () => {
  const lower = moveRange(warmth, 'lowHz', 10), upper = moveRange(warmth, 'highHz', -10)
  expect(lower.highHz).toBe(300)
  expect(upper.lowHz).toBe(100)
  for (const { lowHz, highHz } of [lower, upper]) {
    expect(Math.log2(highHz / lowHz)).toBeGreaterThanOrEqual(1 / 6)
    expect(Math.log2(highHz / lowHz)).toBeLessThan(0.18)
  }
})

test('an exact plot selection excludes sub-bass; only narrow selections expand around their center', () => {
  expect(normalizeRange(warmth)).toEqual(warmth)
  const narrow = normalizeRange({ lowHz: 999, highHz: 1001 })
  expect(Math.abs(Math.sqrt(narrow.lowHz * narrow.highHz) - 1000)).toBeLessThan(1)
  for (const band of [narrow, normalizeRange({ lowHz: 20, highHz: 21 }), normalizeRange({ lowHz: 20479, highHz: 20480 })]) {
    expect(band.lowHz).toBeGreaterThanOrEqual(20)
    expect(band.highHz).toBeLessThanOrEqual(20480)
    expect(Math.log2(band.highHz / band.lowHz)).toBeGreaterThanOrEqual(1 / 6)
    expect(moveRange(band, 'band', 0)).toEqual(band)
  }
})
