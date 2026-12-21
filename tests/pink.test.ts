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
  let total = 0, weighted = 0, lower = 0, upper = 0, largest = 0
  let core = 0, tails = 0, distant = 0, nyquist = 0
  for (let i = 1; i <= samples.length / 2; i++) {
    const power = fft.real[i] ** 2 + fft.imag[i] ** 2
    const octaves = Math.log2(i * rate / samples.length / center)
    weighted += power * octaves
    total += power
    largest = Math.max(largest, power)
    const distance = Math.abs(octaves)
    if (distance < 1 / 12) core += power
    if (distance > 1 / 6) tails += power
    if (distance > 0.5) distant += power
    if (i > 0.99 * samples.length / 2) nyquist += power
    if (octaves < 0) lower += power
    else upper += power
  }
  return {
    center: center * 2 ** (weighted / total), balance: upper / lower, line: largest / total,
    core: core / total, tails: tails / total, distant: distant / total, nyquist: nyquist / total,
  }
}

function rms(samples: Float32Array, start = 0, end = samples.length) {
  let power = 0
  for (let i = start; i < end; i++) power += samples[i] * samples[i]
  return Math.sqrt(power / (end - start))
}

// Standard deviation relative to mean RMS, excluding the attack and release.
function envelopeVariation(samples: Float32Array, block: number, fade: number) {
  let sum = 0, squares = 0, count = 0
  for (let i = fade; i + block <= samples.length - fade; i += block) {
    const value = rms(samples, i, i + block)
    sum += value
    squares += value * value
    count++
  }
  return Math.sqrt(count * squares / (sum * sum) - 1)
}

test('pink has the rapid dips and swells of filtered noise, not a wavering sine', () => {
  const rate = 48000, out = new Float32Array(4 * rate)
  renderPink(out, table, rate, 1000, 1000, curve)
  // One cycle smooths out the carrier. Narrowband Gaussian noise has a
  // roughly Rayleigh envelope (relative deviation 0.52); FM barely varies.
  const fast = envelopeVariation(out, rate / 1000, rate * 0.01)
  expect(fast).toBeGreaterThan(0.38)
  expect(fast).toBeLessThan(0.65)
  // Over listening windows those fluctuations should largely average out.
  expect(envelopeVariation(out, rate * 0.15, rate * 0.01)).toBeLessThan(0.18)
})

test('the third-octave band has a rounded center and fading shoulders on pink noise', () => {
  const rate = 48000, out = new Float32Array(131072)
  renderPink(out, table, rate, 1000, 1000, curve)
  const band = spectrum(out, rate, 1000)
  // Two cascaded third-octave bandpasses put about 55% of the power
  // within ±1/12 octave, 18% outside ±1/6, and only 1% beyond ±1/2.
  expect(band.core).toBeGreaterThan(0.45)
  expect(band.core).toBeLessThan(0.66)
  expect(band.tails).toBeGreaterThan(0.10)
  expect(band.tails).toBeLessThan(0.25)
  expect(band.distant).toBeLessThan(0.03)
  expect(Math.abs(band.center / 1000 - 1)).toBeLessThan(0.02)
  expect(band.line).toBeLessThan(0.03)
})

test('treble stays balanced in log frequency without a dominant tone', () => {
  const out = new Float32Array(65536)
  renderPink(out, table, 48000, 12000, 12000, curve)
  const band = spectrum(out, 48000, 12000)
  expect(Math.abs(band.balance - 1)).toBeLessThan(0.12)
  expect(band.line).toBeLessThan(0.006)
  expect(band.distant).toBeLessThan(0.03)
})

test('pink retains level and crest headroom from slow bass through the output limit', () => {
  const mid = new Float32Array(48000)
  renderPink(mid, table, 48000, 1000, 1000, curve)
  const reference = rms(mid)
  expect(reference / level).toBeGreaterThan(0.16)
  expect(reference / level).toBeLessThan(0.33)
  for (const [rate, center] of [[192000, 20], [48000, 80], [48000, 800], [44100, 20000], [32000, 15999]]) {
    // At 20 Hz a third of an octave spans only a few Hz. Even four
    // seconds contain far fewer independent swells than in the midrange.
    const out = new Float32Array(rate * (center < 100 ? 4 : 1))
    renderPink(out, table, rate, center, center, curve)
    const drift = 20 * Math.log10(rms(out) / reference)
    expect(Math.abs(drift)).toBeLessThan(center < 100 ? 3.5 : 1)
    expect(out.every((sample, i) => Math.abs(sample) <= level * Math.min(1, i / (rate * 0.01), (out.length - 1 - i) / (rate * 0.01)) + 1e-8)).toBe(true)
  }
})

test('the top band moves up to Nyquist without folding its upper half back down', () => {
  for (const [rate, end] of [[44100, 20000], [32000, 15999]]) {
    const out = new Float32Array(65536)
    let lastCenter = 0
    for (const f of [end * 0.95, end]) {
      renderPink(out, table, rate, f, f, curve)
      const band = spectrum(out, rate, f)
      // Allow compression near the limit, but not a parked band or
      // a center more than a full third of an octave below the cursor.
      expect(band.center).toBeGreaterThan(lastCenter * 1.01)
      expect(band.center).toBeGreaterThan(f / 2 ** (1 / 3))
      expect(band.center).toBeLessThanOrEqual(f * 1.005)
      // A folded upper shoulder piles up energy at the output limit.
      expect(band.nyquist).toBeLessThan(0.01)
      expect(band.line).toBeLessThan(0.006)
      lastCenter = band.center
    }
  }
})

test('the moving band follows the cursor through linear and logarithmic travel in both directions', () => {
  const rate = 48000, out = new Float32Array(4 * rate)
  for (const linear of [false, true]) for (const [from, to] of [[1800, 18000], [18000, 1800]]) {
    renderPink(out, table, rate, from, to, curve, 0, linear)
    // A noise centroid fluctuates between individual 85 ms windows. Track
    // local drift over three overlapping windows, each at its own pitch.
    for (const t of [0.125, 0.5, 0.875]) {
      let error = 0, distant = 0
      for (const delta of [-2048, 0, 2048]) {
        const middle = t * out.length + delta, u = middle / out.length
        const f = linear ? from + (to - from) * u : from * (to / from) ** u
        const band = spectrum(out.subarray(middle - 2048, middle + 2048), rate, f)
        error += Math.abs(band.center / f - 1)
        distant += band.distant
      }
      expect(error / 3).toBeLessThan(0.035)
      expect(distant / 3).toBeLessThan(0.04)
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
  expect(envelopeVariation(before, Math.round(rate * 0.15), rate * 0.01)).toBeLessThan(0.2)
})
