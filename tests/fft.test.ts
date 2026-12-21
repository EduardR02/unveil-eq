import { expect, test } from 'bun:test'
import { analyze } from '../src/excerpts'
import { FFT } from '../src/fft'
import { flat, hz } from '../src/grid'
import { LiveSpectrum } from '../src/liveMatch'
import { LIVE_CLIP_SECONDS } from '../src/liveRing'
import { buildPassages, passagePower } from '../src/passage'
import { measureSpectrum, MusicFilter, musicTrimDb, sweepEnvelope } from '../src/playback-dsp'

// Reference radix-2 Cooley-Tukey FFT matching the original implementation.
function referenceFFT(real: Float64Array, imag: Float64Array, inverse = false) {
  const n = real.length
  const r = new Float64Array(real), im = new Float64Array(imag)
  for (let i = 0, j = 0; i < n; i++) {
    if (j > i) {
      let t = r[i]; r[i] = r[j]; r[j] = t
      t = im[i]; im[i] = im[j]; im[j] = t
    }
    let bit = n >> 1
    while (bit && (j & bit)) { j ^= bit; bit >>= 1 }
    j |= bit
  }
  const sign = inverse ? 1 : -1
  for (let half = 1; half < n; half *= 2) {
    const step = 2 * Math.PI / (2 * half)
    for (let base = 0; base < n; base += 2 * half) {
      for (let k = 0; k < half; k++) {
        const i = base + k, j = i + half
        const angle = step * k
        const c = Math.cos(angle), s = sign * Math.sin(angle)
        const x = r[j] * c - im[j] * s
        const y = r[j] * s + im[j] * c
        r[j] = r[i] - x; im[j] = im[i] - y
        r[i] += x; im[i] += y
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) { r[i] /= n; im[i] /= n }
  }
  return { real: r, imag: im }
}

function seededSignal(length: number, seed: number) {
  let s = seed >>> 0
  const out = new Float64Array(length)
  for (let i = 0; i < length; i++) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    out[i] = (s / 0xffffffff) * 2 - 1
  }
  return out
}

function maxDiff(a: ArrayLike<number>, b: ArrayLike<number>, length = a.length) {
  let peak = 0
  for (let i = 0; i < length; i++) peak = Math.max(peak, Math.abs(a[i] - b[i]))
  return peak
}

test('complex forward and inverse FFT match reference radix-2 within 1e-12 across power-of-two sizes', () => {
  for (const size of [2, 4, 8, 16, 32, 64, 128, 1024, 2048, 4096, 16384]) {
    const srcR = seededSignal(size, size * 17 + 1)
    const srcI = seededSignal(size, size * 31 + 7)
    const fft = new FFT(size)

    // Forward
    fft.real.set(srcR)
    fft.imag.set(srcI)
    fft.transform()
    const refFwd = referenceFFT(srcR, srcI, false)
    expect(maxDiff(fft.real, refFwd.real)).toBeLessThan(1e-12)
    expect(maxDiff(fft.imag, refFwd.imag)).toBeLessThan(1e-12)

    // Inverse from transformed spectrum (round-trip)
    fft.transform(true)
    const refInv = referenceFFT(refFwd.real, refFwd.imag, true)
    expect(maxDiff(fft.real, refInv.real)).toBeLessThan(1e-12)
    expect(maxDiff(fft.imag, refInv.imag)).toBeLessThan(1e-12)
    expect(maxDiff(fft.real, srcR)).toBeLessThan(1e-12)
    expect(maxDiff(fft.imag, srcI)).toBeLessThan(1e-12)
  }
})

test('transformReal and inverseReal match full complex FFT within 1e-12', () => {
  for (const size of [2, 4, 8, 16, 32, 64, 1024, 2048, 4096, 16384]) {
    const input = seededSignal(size, size * 53 + 11)
    const zeros = new Float64Array(size)
    const refFwd = referenceFFT(input, zeros, false)

    const fft = new FFT(size)
    fft.real.set(input)
    // Pre-fill imag with garbage to verify transformReal ignores input imag.
    fft.imag.fill(123.456)
    fft.transformReal()

    const half = size / 2
    expect(fft.imag[0]).toBe(0)
    expect(fft.imag[half]).toBe(0)
    expect(maxDiff(fft.real, refFwd.real, half + 1)).toBeLessThan(1e-12)
    expect(maxDiff(fft.imag, refFwd.imag, half + 1)).toBeLessThan(1e-12)

    // Corrupt upper half and DC/Nyquist imag to confirm inverseReal uses only bins 0..N/2.
    fft.real.fill(999, half + 1)
    fft.imag.fill(-999, half + 1)
    fft.imag[0] = 42
    fft.imag[half] = -42
    fft.inverseReal()
    expect(maxDiff(fft.real, input)).toBeLessThan(1e-12)
  }
})

test('MusicFilter.impulse produces identical mono and stereo impulses to full-complex reference within 1e-12', () => {
  const rate = 48000
  const tau = 2 * Math.PI
  const left = Float32Array.from({ length: 16384 }, (_, i) =>
    0.25 * Math.sin(tau * 375 * i / rate) + 0.1 * Math.sin(tau * 4500 * i / rate))
  const right = Float32Array.from({ length: 16384 }, (_, i) =>
    0.18 * Math.sin(tau * 120 * i / rate) + 0.15 * Math.sin(tau * 8000 * i / rate))
  const power = measureSpectrum(rate, rate, left, right)
  const filter = new MusicFilter(power)
  const size = filter.size
  const curveA = flat().map((_, i) => 6 * Math.sin(i / 17) - 3 * Math.cos(i / 41))
  const curveB = flat().map((_, i) => -5 * Math.cos(i / 23) + 4 * Math.sin(i / 37))

  // Reference minimum-phase impulse using referenceFFT directly in Float64.
  const DB = Math.LN10 / 20
  const master = Math.min(0.5, 0.06 / Math.sqrt(power.reference))
  function referenceImpulse(curveL: Float64Array, curveR?: Float64Array) {
    let peak = -Infinity
    for (let i = 0; i < curveL.length; i++) peak = Math.max(peak, curveL[i])
    if (curveR) for (let i = 0; i < curveR.length; i++) peak = Math.max(peak, curveR[i])
    const trim = musicTrimDb(power, curveL, curveR)
    const scale = master * Math.exp(DB * trim)
    const build = (c: Float64Array) => {
      const r = new Float64Array(size), im = new Float64Array(size)
      for (let i = 0; i <= size / 2; i++) {
        const f = i * power.binHz
        const p = Math.max(0, Math.min(c.length - 1, 96 * Math.log2(f / 20)))
        const j = Math.floor(p)
        const db = f > 0 ? c[j] + (p - j) * (c[Math.min(j + 1, c.length - 1)] - c[j]) : c[0]
        const lg = DB * (db - peak)
        r[i] = r[i ? size - i : 0] = lg
      }
      const cep = referenceFFT(r, im, true)
      for (let i = 1; i < size / 2; i++) cep.real[i] *= 2
      cep.real.fill(0, size / 2 + 1)
      cep.imag.fill(0)
      const logH = referenceFFT(cep.real, cep.imag, false)
      for (let i = 0; i < size; i++) {
        const g = scale * Math.exp(logH.real[i])
        const ph = logH.imag[i]
        logH.real[i] = g * Math.cos(ph)
        logH.imag[i] = g * Math.sin(ph)
      }
      return Float32Array.from(referenceFFT(logH.real, logH.imag, true).real)
    }
    return { trim, left: build(curveL), right: curveR ? build(curveR) : undefined }
  }

  // Mono path (uses transformReal / inverseReal)
  const monoOut = new Float32Array(size)
  const monoTrim = filter.impulse(curveA, monoOut)
  const refMono = referenceImpulse(curveA)
  expect(Math.abs(monoTrim - refMono.trim)).toBeLessThan(1e-12)
  expect(maxDiff(monoOut, refMono.left)).toBeLessThan(1e-12)

  // Stereo path (uses radix-4 complex transform)
  const stereoL = new Float32Array(size), stereoR = new Float32Array(size)
  const stereoTrim = filter.impulse(curveA, stereoL, { curve: curveB, out: stereoR })
  const refStereo = referenceImpulse(curveA, curveB)
  expect(Math.abs(stereoTrim - refStereo.trim)).toBeLessThan(1e-12)
  expect(maxDiff(stereoL, refStereo.left)).toBeLessThan(1e-12)
  expect(maxDiff(stereoR, refStereo.right!)).toBeLessThan(1e-12)

  // Mono called after stereo must not retain stale imag state
  const monoOut2 = new Float32Array(size)
  filter.impulse(curveA, monoOut2)
  expect(maxDiff(monoOut2, monoOut)).toBe(0)
})

test('mono real-FFT paths in measureSpectrum, buildPassages, analyze and LiveSpectrum match stereo L=R', () => {
  const rate = 8000
  const tau = 2 * Math.PI
  const mono = Float32Array.from({ length: 16 * rate }, (_, i) =>
    0.2 * Math.sin(tau * 180 * i / rate) + 0.12 * Math.sin(tau * 1750 * i / rate) + 0.05 * Math.cos(tau * 3100 * i / rate))

  const specMono = measureSpectrum(rate, rate, mono)
  const specStereo = measureSpectrum(rate, rate, mono, mono)
  expect(Math.abs(specMono.reference - specStereo.reference)).toBeLessThan(1e-12)
  expect(maxDiff(specMono.leftPower, specStereo.leftPower)).toBeLessThan(1e-12)

  const passMono = passagePower(buildPassages(rate, mono), 1, 10)
  const passStereo = passagePower(buildPassages(rate, mono, mono), 1, 10)
  expect(Math.abs(passMono.reference - passStereo.reference)).toBeLessThan(1e-12)
  expect(maxDiff(passMono.leftPower, passStereo.leftPower)).toBeLessThan(1e-12)

  const exMono = analyze(rate, [mono])
  const exStereo = analyze(rate, [mono, mono])
  expect(exMono.coverage).toBeDefined()
  expect(maxDiff(exMono.coverage!.powers, exStereo.coverage!.powers)).toBeLessThan(1e-5)

  const liveMono = new LiveSpectrum(rate)
  const liveStereo = new LiveSpectrum(rate)
  const frame = mono.subarray(0, liveMono.size)
  liveMono.push(frame, undefined, 0.2)
  liveStereo.push(frame, frame, 0.2)
  expect(maxDiff(liveMono.power.leftPower, liveStereo.power.leftPower)).toBeLessThan(1e-12)
  expect(maxDiff(liveMono.power.rightPower, liveStereo.power.rightPower)).toBeLessThan(1e-12)
})

test('LiveSpectrum.power never produces NaN after spike eviction or DC-only input', () => {
  const rate = 48000
  const curve = flat().map((_, i) => hz(i) < 300 ? 6 : -3)

  // 1. Huge spike followed by quiet tone until spike is evicted from the rolling window.
  const spikeMeter = new LiveSpectrum(rate)
  const spike = Float32Array.from({ length: spikeMeter.size }, (_, i) =>
    1e5 * Math.sin(2 * Math.PI * 1000 * i / rate))
  const quiet = Float32Array.from({ length: spikeMeter.size }, (_, i) =>
    0.01 * Math.sin(2 * Math.PI * 200 * i / rate))

  spikeMeter.push(spike, spike, 0.2)
  expect(Number.isFinite(musicTrimDb(spikeMeter.power, curve))).toBe(true)

  const steps = Math.ceil((LIVE_CLIP_SECONDS + 2) / 0.2)
  for (let i = 0; i < steps; i++) {
    spikeMeter.push(quiet, quiet, 0.2)
    const p = spikeMeter.power
    expect(Number.isFinite(p.reference)).toBe(true)
    for (let b = 0; b < p.leftPower.length; b++) {
      expect(Number.isFinite(p.leftPower[b])).toBe(true)
      expect(Number.isFinite(p.rightPower[b])).toBe(true)
      expect(p.leftPower[b]).toBeGreaterThanOrEqual(0)
      expect(p.rightPower[b]).toBeGreaterThanOrEqual(0)
    }
    expect(Number.isFinite(musicTrimDb(p, curve))).toBe(true)
  }

  // 2. Pure DC-only input (passes RMS silence gate while DC has zero K-weight).
  const dcMeter = new LiveSpectrum(rate)
  const dc = new Float32Array(dcMeter.size).fill(0.5)
  for (let i = 0; i < 5; i++) {
    dcMeter.push(dc, dc, 0.2)
    const p = dcMeter.power
    expect(Number.isFinite(p.reference)).toBe(true)
    expect(p.reference).toBeGreaterThan(0)
    for (let b = 0; b < p.leftPower.length; b++) {
      expect(Number.isFinite(p.leftPower[b])).toBe(true)
      expect(Number.isFinite(p.rightPower[b])).toBe(true)
    }
    expect(Number.isFinite(musicTrimDb(p, curve))).toBe(true)
  }
})

test('sweepEnvelope produces no NaN when frequencies exceed 20480 Hz', () => {
  const curve = flat().map((_, i) => 6 * Math.sin(i / 15))
  for (const [from, to] of [[1000, 22000], [20000, 24000], [24000, 1000], [22000, 20000]]) {
    for (const linear of [false, true]) {
      const points: { time: number; gain: number; fading: boolean }[] = []
      sweepEnvelope(from, to, 3, linear, curve, 6, (time, gain, fading) => points.push({ time, gain, fading }))
      expect(points.length).toBeGreaterThanOrEqual(3)
      for (const p of points) {
        expect(Number.isFinite(p.time)).toBe(true)
        expect(Number.isFinite(p.gain)).toBe(true)
        expect(p.gain).toBeGreaterThanOrEqual(0)
      }
    }
  }
})
