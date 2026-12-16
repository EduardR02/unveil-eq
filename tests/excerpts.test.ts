import { expect, test } from 'bun:test'
import { analyze, clipSelector } from '../src/excerpts'
import { flat, index } from '../src/grid'

const sampleRate = 8000

test('direction selects sustained bass or treble, even with opposite stereo polarity', () => {
  const left = new Float32Array(36 * sampleRate), right = new Float32Array(left.length)
  for (let i = 0; i < 12 * sampleRate; i++) {
    left[i] = 0.4 * Math.sin(2 * Math.PI * 55 * i / sampleRate)
    right[i] = -left[i]
    right[i + 24 * sampleRate] = 0.4 * Math.sin(2 * Math.PI * 3000 * i / sampleRate)
  }
  const best = clipSelector(structuredClone(analyze(sampleRate, [left, right])))
  const direction = flat()
  direction[Math.round(index(3000))] = -4
  expect(best(direction)).toBe(24)
  direction.fill(0)
  direction[Math.round(index(55))] = 3
  expect(best(direction)).toBe(0)
})

test('flat EQ skips quiet material and keeps a final partial hop within the song', () => {
  const data = new Float32Array(24.125 * sampleRate)
  for (let i = 0; i < data.length; i++) {
    const level = i < 12 * sampleRate ? 0.0001 : 0.5
    data[i] = level * Math.sin(2 * Math.PI * 440 * i / sampleRate)
  }
  const start = clipSelector(analyze(sampleRate, [data]))(flat())
  expect(start).toBeGreaterThanOrEqual(12)
  expect(start).toBeLessThanOrEqual(12.125)
})

test('short clips keep both endpoints and signed peaks across channels', () => {
  const left = new Float32Array(601), right = new Float32Array(601)
  left[0] = -0.5
  right[0] = 0.25
  right[600] = -1.5
  const analysis = analyze(sampleRate, [left, right])
  const { wave } = analysis, best = clipSelector(analysis)
  expect(best(flat())).toBe(0)
  expect(wave.peaks[0]).toBe(0.5)
  expect(wave.peaks.at(-1)).toBe(1)
  expect(wave.rms[0]).toBeCloseTo(Math.sqrt((0.5 ** 2 + 0.25 ** 2) / 2))
  expect(wave.rms[1]).toBe(0)
  expect(wave.rms.at(-1)).toBe(1)
})

test('the waveform distinguishes a transient from sustained sound at the same peak', () => {
  const data = new Float32Array(sampleRate)
  data[0] = 0.5
  data.fill(-0.5, sampleRate / 2)
  const { peaks, rms } = analyze(sampleRate, [data]).wave
  expect(peaks[0]).toBe(peaks.at(-1))
  expect(rms[0]).toBeLessThan(0.5)
  expect(rms.at(-1)).toBe(0.5)
})
