import { expect, test } from 'bun:test'
import { SweepBuffers } from '../src/audio'
import { FFT } from '../src/fft'
import { at, flat, hz } from '../src/grid'
import { pinkTable } from '../src/pink'
import { renderPink, sweepLevel } from '../src/playback-dsp'

const table = pinkTable(), curve = flat(), level = sweepLevel(curve)

function spectrum(samples: Float32Array, rate: number, center: number) {
  const fft = new FFT(samples.length)
  for (let i = 0; i < samples.length; i++) fft.real[i] = samples[i] * (1 - Math.cos(2 * Math.PI * i / samples.length))
  fft.transformReal()
  let total = 0, weighted = 0, outside = 0, lower = 0, upper = 0, largest = 0
  for (let i = 1; i <= samples.length / 2; i++) {
    const power = fft.real[i] ** 2 + fft.imag[i] ** 2
    const octaves = Math.log2(i * rate / samples.length / center)
    weighted += power * octaves
    total += power
    largest = Math.max(largest, power)
    if (Math.abs(octaves) > 0.18) outside += power
    if (octaves < 0) lower += power
    else upper += power
  }
  return { center: center * 2 ** (weighted / total), leakage: outside / total, balance: upper / lower, line: largest / total }
}

function rms(samples: Float32Array) {
  let power = 0
  for (const sample of samples) power += sample * sample
  return Math.sqrt(power / samples.length)
}

test('pink has equal power in equal log bands, with no dominant tone or wideband hiss', () => {
  const out = new Float32Array(65536)
  renderPink(out, table, 48000, 12000, 12000, curve)
  const band = spectrum(out, 48000, 12000)
  // White noise would put 12% more energy in the upper half.
  expect(Math.abs(band.balance - 1)).toBeLessThan(0.035)
  expect(band.leakage).toBeLessThan(0.00001)
  expect(band.line).toBeLessThan(0.002)
})

test('pink retains level and crest headroom from slow bass through the output limit', () => {
  for (const [rate, center] of [[192000, 20], [48000, 80], [48000, 800], [44100, 20000], [32000, 15999]]) {
    const out = new Float32Array(rate)
    renderPink(out, table, rate, center, center, curve)
    const ratio = rms(out) / level
    expect(ratio).toBeGreaterThan(0.34)
    expect(ratio).toBeLessThan(0.48)
    expect(out.every((sample, i) => Math.abs(sample) <= level * Math.min(1, i / (rate * 0.01), (out.length - 1 - i) / (rate * 0.01)) + 1e-8)).toBe(true)
  }
})

test('the top band moves up to Nyquist without folding its upper half back down', () => {
  for (const [rate, end] of [[44100, 20000], [32000, 15999]]) {
    const out = new Float32Array(65536)
    let lastCenter = 0
    for (const f of [end * 0.95, end]) {
      renderPink(out, table, rate, f, f, curve)
      const center = Math.min(f, rate / 2 / 2 ** (1 / 6))
      const band = spectrum(out, rate, center)
      expect(band.center).toBeGreaterThan(lastCenter)
      expect(band.center).toBeGreaterThan(f * 0.885)
      expect(band.center).toBeLessThanOrEqual(f * 1.005)
      lastCenter = band.center
    }
    const top = spectrum(out, rate, rate / 2 / 2 ** (1 / 6))
    expect(top.leakage).toBeLessThan(0.00001)
    expect(Math.abs(top.balance - 1)).toBeLessThan(0.05)
  }
})

test('the moving band follows the cursor through linear and logarithmic travel in both directions', () => {
  const rate = 48000, out = new Float32Array(4 * rate)
  for (const linear of [false, true]) for (const [from, to] of [[1800, 18000], [18000, 1800]]) {
    renderPink(out, table, rate, from, to, curve, 0, linear)
    // A noise centroid fluctuates between individual 85 ms windows. Track
    // local drift over three overlapping windows, each at its own pitch.
    for (const t of [0.125, 0.5, 0.875]) {
      let error = 0, leakage = 0
      for (const delta of [-2048, 0, 2048]) {
        const middle = t * out.length + delta, u = middle / out.length
        const f = linear ? from + (to - from) * u : from * (to / from) ** u
        const band = spectrum(out.subarray(middle - 2048, middle + 2048), rate, f)
        error += Math.abs(band.center / f - 1)
        leakage += band.leakage
      }
      expect(error / 3).toBeLessThan(0.025)
      expect(leakage / 3).toBeLessThan(0.025)
    }
  }
})

test('guide and review EQ change only the requested gain, never the noise texture or phase', () => {
  const rate = 44100, length = rate * 4.5
  const buffers = new SweepBuffers((length, sampleRate) => {
    const samples = new Float32Array(length)
    return { length, sampleRate, getChannelData: () => samples }
  })
  const guide = curve.map((_, i) => 6 * Math.exp(-0.5 * (Math.log2(hz(i) / 800) / 0.055) ** 2))
  const sine = buffers.render(length, rate, 640, 1000, curve, true, 6).getChannelData()
  const before = buffers.render(length, rate, 640, 1000, curve, true, 6, false, table).getChannelData()
  const after = buffers.render(length, rate, 640, 1000, guide, true, 6, false, table).getChannelData()
  expect(rms(before)).toBeLessThan(0.75 * rms(sine))
  let maxError = 0
  for (let i = 0; i < length; i++) {
    const db = at(guide, 640 * (1000 / 640) ** (i / length))
    maxError = Math.max(maxError, Math.abs(after[i] - before[i] * 10 ** (db / 20)))
  }
  expect(maxError).toBeLessThan(1e-7)
  // Random surges can masquerade as an example or a mark even on flat EQ.
  const block = Math.round(rate * 0.15)
  for (let i = block; i <= length - 2 * block; i += block) {
    expect(Math.abs(20 * Math.log10(rms(before.subarray(i, i + block)) / (0.4 * level)))).toBeLessThan(1)
  }
})
