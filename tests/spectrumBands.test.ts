import { expect, test } from 'bun:test'
import { index, N } from '../src/grid'
import { spectrumBands } from '../src/spectrumBands'

test('isolated notes in either ear line up with the EQ axis from bass to treble', () => {
  for (const rate of [44100, 48000, 96000]) {
    const size = rate === 96000 ? 16384 : 8192
    for (const bin of [6, 51, 179, 2633]) {
      const { levels, update } = spectrumBands(rate, size)
      const left = new Float32Array(size / 2).fill(-Infinity)
      const right = new Float32Array(left)
      if (bin % 2) left[bin] = -36
      else right[bin] = -36
      update(left, right, 1000 / 60)
      const peak = Math.max(...levels)
      expect(peak).toBeGreaterThan(.1)
      const position = levels.indexOf(peak) / (levels.length - 1)
      expect(Math.abs(position - index(bin * rate / size) / (N - 1))).toBeLessThan(.005)
    }
  }
})

test('quiet music stays distinct from silence, with a soft decay and no residual floor', () => {
  const { levels, update } = spectrumBands(48000, 8192)
  const bins = new Float32Array(4096).fill(-Infinity)
  update(bins, bins, 1000 / 60)
  expect(levels.every(v => v === 0)).toBe(true)
  bins.fill(-72)
  update(bins, bins, 1000 / 60)
  const quiet = levels[0]
  expect(quiet).toBeGreaterThan(.05)
  bins.fill(-24)
  update(bins, bins, 1000 / 60)
  const loud = levels[0]
  expect(loud).toBeGreaterThan(quiet)
  bins.fill(-Infinity)
  update(bins, bins, 1000 / 60)
  expect(levels[0]).toBeGreaterThan(quiet)
  expect(levels[0]).toBeLessThan(loud)
  for (let i = 0; i < 32; i++) update(bins, bins, 1000 / 60)
  expect(levels.every(v => v === 0)).toBe(true)
})

test('nearby treble notes stay separate and decay equally across frame rates', () => {
  function response(fps: number) {
    const { levels, update } = spectrumBands(48000, 8192)
    const bins = new Float32Array(4096).fill(-Infinity)
    bins[1700] = bins[1760] = -32
    for (let i = 0; i < fps / 10; i++) update(bins, bins, 1000 / fps)
    const at = (bin: number) => levels[Math.round(index(bin * 48000 / 8192) * (levels.length - 1) / (N - 1))]
    expect(at(1700)).toBeGreaterThan(.5)
    expect(at(1730)).toBe(0)
    expect(at(1760)).toBeGreaterThan(.5)
    bins.fill(-Infinity)
    for (let i = 0; i < fps / 10; i++) update(bins, bins, 1000 / fps)
    return at(1700)
  }
  expect(response(30)).toBeCloseTo(response(60), 5)
})
