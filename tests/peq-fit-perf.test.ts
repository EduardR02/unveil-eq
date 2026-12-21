import { expect, test } from 'bun:test'
import { Band, warp } from '../src/biquad'
import { flat, hz, N, type Curve, type Filter } from '../src/grid'
import { response } from '../src/peq'
import { fitBands } from '../src/peq-fit'
import { limitEQ } from '../src/upperEQ'

function makeComplexCurve(bandCount: number, rate: number): Curve {
  const filters: Filter[] = [
    { type: 'LSC', freq: 70, gain: 5.2, q: 1.25 },
    { type: 'HSC', freq: 15500, gain: -4.1, q: 1.3 },
  ]
  const pkCount = bandCount - 2
  const baseQ = Math.max(6, Math.min(32, pkCount * 0.55))
  const decay = 0.05 ** (1 / Math.max(1, pkCount - 1))
  for (let i = 0; i < pkCount; i++) {
    const frac = (i + 0.5) / pkCount
    const freq = 35 * (14000 / 35) ** frac
    const sign = i % 2 === 0 ? 1 : -1
    const order = (i * 17 + 3) % pkCount
    const mag = 12 * decay ** order
    const q = Math.min(36, baseQ + ((i * 5) % 4) * 0.7)
    filters.push({ type: 'PK', freq, gain: sign * mag, q })
  }
  return response(filters, rate)
}

function measureError(target: Curve, filters: Filter[], rate: number) {
  const bands = filters.map(f => new Band(f, rate))
  let sse = 0, peak = 0, midPeak = 0
  for (let i = 0; i < N; i++) {
    const x = warp(hz(i), rate)
    let db = 0
    for (const band of bands) db += band.db(x)
    const e = Math.abs(target[i] - db)
    sse += e * e
    if (e > peak) peak = e
    if (i > 0) {
      const midX = warp(hz(i - 0.5), rate)
      let midDb = 0
      for (const band of bands) midDb += band.db(midX)
      const me = Math.abs((target[i - 1] + target[i]) * 0.5 - midDb)
      if (me > midPeak) midPeak = me
    }
  }
  return { rms: Math.sqrt(sse / N), peak, midPeak }
}

function assertValidFilters(filters: Filter[], upperHz?: number) {
  const ceiling = upperHz === undefined ? hz(N - 1) : hz(Math.ceil(96 * Math.log2(upperHz / 20)) - 1)
  for (const f of filters) {
    expect(Number.isFinite(f.freq)).toBe(true)
    expect(Number.isFinite(f.gain)).toBe(true)
    expect(Number.isFinite(f.q)).toBe(true)
    expect(Math.abs(f.gain)).toBeLessThanOrEqual(15)
    expect(f.freq).toBeGreaterThanOrEqual(hz(0) - 1e-3)
    expect(f.freq).toBeLessThanOrEqual(ceiling + 1e-2)
    if (f.type === 'PK') {
      expect(f.q).toBeGreaterThanOrEqual(0.2)
      expect(f.q).toBeLessThanOrEqual(40)
    } else {
      expect(f.q).toBeGreaterThanOrEqual(0.3)
      expect(f.q).toBeLessThanOrEqual(1.5)
    }
  }
}

test('Band analytical Jacobian and constant-sign invariants match finite differences', () => {
  const cases: Filter[] = [
    { type: 'PK', freq: 1200, gain: 6.5, q: 4.2 },
    { type: 'PK', freq: 9400, gain: -11.3, q: 22 },
    { type: 'PK', freq: 500, gain: 0, q: 2 },
    { type: 'LSC', freq: 110, gain: 5.5, q: 0.55 },   // non-resonant (b >= 0)
    { type: 'LSC', freq: 110, gain: -6.2, q: 1.35 },  // resonant (b < 0)
    { type: 'HSC', freq: 11500, gain: 4.8, q: 0.65 }, // non-resonant (b >= 0)
    { type: 'HSC', freq: 11500, gain: -7.4, q: 1.45 }, // resonant (b < 0)
    { type: 'LSC', freq: 200, gain: 0, q: 1.4 },      // zero-gain resonant shelf
  ]
  const eps = 1e-6
  const jac = new Float64Array(3)
  for (const rate of [44100, 96000, 192000]) {
    for (const f of cases) {
      const band = new Band(f, rate)
      expect(band.db(0)).toBe(f.type === 'LSC' ? f.gain : 0)
      expect(band.db(Infinity)).toBe(f.type === 'HSC' ? f.gain : 0)

      for (const idx of [0, 96, 320, 640, 880, N - 1]) {
        const x = warp(hz(idx), rate)
        const db = band.db(x, jac, 0)
        expect(Number.isFinite(db)).toBe(true)
        if (band.constantSign) {
          if (f.gain > 0) expect(db).toBeGreaterThanOrEqual(-1e-12)
          else if (f.gain < 0) expect(db).toBeLessThanOrEqual(1e-12)
          else expect(db).toBe(0)
        }

        const dGain = (new Band({ ...f, gain: f.gain + eps }, rate).db(x)
          - new Band({ ...f, gain: f.gain - eps }, rate).db(x)) / (2 * eps)
        const k0 = Math.tan(Math.PI * f.freq / rate)
        const freqPlus = rate / Math.PI * Math.atan(k0 * Math.exp(eps))
        const freqMinus = rate / Math.PI * Math.atan(k0 * Math.exp(-eps))
        const dFreq = (new Band({ ...f, freq: freqPlus }, rate).db(x)
          - new Band({ ...f, freq: freqMinus }, rate).db(x)) / (2 * eps)
        const dQ = (new Band({ ...f, q: f.q * Math.exp(eps) }, rate).db(x)
          - new Band({ ...f, q: f.q * Math.exp(-eps) }, rate).db(x)) / (2 * eps)

        expect(jac[0]).toBeCloseTo(dGain, 6)
        expect(jac[1]).toBeCloseTo(dFreq, 5)
        expect(jac[2]).toBeCloseTo(dQ, 5)
      }
    }
  }
})

test('20-band and 40-band complex fits match baseline accuracy at 48 kHz and 96 kHz', () => {
  const specs = [
    { bands: 20, rate: 48000, maxFilters: 24, maxRms: 0.0023, maxPeak: 0.014, maxMidPeak: 0.15 },
    { bands: 20, rate: 96000, maxFilters: 24, maxRms: 0.0023, maxPeak: 0.014, maxMidPeak: 0.15 },
    { bands: 40, rate: 48000, maxFilters: 44, maxRms: 0.025, maxPeak: 0.12, maxMidPeak: 0.45 },
    { bands: 40, rate: 96000, maxFilters: 44, maxRms: 0.0023, maxPeak: 0.02, maxMidPeak: 0.45 },
  ]
  for (const s of specs) {
    const target = makeComplexCurve(s.bands, s.rate)
    const filters = fitBands(target, s.rate, 0.15, undefined, s.maxFilters)
    expect(filters.length).toBeGreaterThan(0)
    expect(filters.length).toBeLessThanOrEqual(s.maxFilters)
    assertValidFilters(filters)
    const err = measureError(target, filters, s.rate)
    expect(err.rms).toBeLessThanOrEqual(s.maxRms)
    expect(err.peak).toBeLessThanOrEqual(s.maxPeak)
    expect(err.midPeak).toBeLessThanOrEqual(s.maxMidPeak)
  }
}, 10000)

test('upperHz-limited 20-band complex fit keeps accuracy and neutral tail to Nyquist', () => {
  const rate = 48000, upperHz = 17000
  const target = limitEQ(makeComplexCurve(20, rate), upperHz)
  const filters = fitBands(target, rate, 0.15, upperHz, 24)
  assertValidFilters(filters, upperHz)
  const err = measureError(target, filters, rate)
  expect(err.rms).toBeLessThanOrEqual(0.008)
  expect(err.peak).toBeLessThanOrEqual(0.055)

  const bands = filters.map(f => new Band(f, rate))
  let tailPeak = 0
  for (let i = 0; i <= 2048; i++) {
    const x = warp(upperHz + (rate / 2 - upperHz) * i / 2048, rate)
    let gain = 0
    for (const band of bands) gain += band.db(x)
    tailPeak = Math.max(tailPeak, Math.abs(gain))
  }
  expect(tailPeak).toBeLessThanOrEqual(0.1)
}, 5000)

test('opposing resonant shelves and overlapping peaks are handled cleanly under overlap penalty', () => {
  const rate = 48000
  const source: Filter[] = [
    { type: 'LSC', freq: 120, gain: 9.5, q: 1.45 },
    { type: 'LSC', freq: 260, gain: -7.5, q: 1.4 },
    { type: 'HSC', freq: 8500, gain: -8.5, q: 1.45 },
    { type: 'HSC', freq: 14000, gain: 6.5, q: 1.38 },
    { type: 'PK', freq: 1400, gain: 11, q: 1.8 },
    { type: 'PK', freq: 1650, gain: -9.5, q: 2.1 },
    { type: 'PK', freq: 5200, gain: -6.5, q: 9 },
    { type: 'PK', freq: 6000, gain: 5.5, q: 11 },
  ]
  const target = response(source, rate)
  const filters = fitBands(target, rate, 0.15, undefined, 20)
  assertValidFilters(filters)
  const err = measureError(target, filters, rate)
  expect(err.rms).toBeLessThanOrEqual(0.03)
  expect(err.peak).toBeLessThanOrEqual(0.15)
  expect(err.midPeak).toBeLessThanOrEqual(0.15)
}, 5000)

test('extreme gains and 64-band fit produce no NaN or float overflow/underflow', () => {
  const rate = 48000
  const source: Filter[] = [
    { type: 'LSC', freq: 45, gain: 14.5, q: 1.45 },
    { type: 'HSC', freq: 17500, gain: -14.5, q: 1.45 },
  ]
  // 62 extreme alternating peaks + shelves to stress product accumulation and 64-band budget.
  for (let i = 0; i < 62; i++) {
    const freq = 28 * (16500 / 28) ** ((i + 0.5) / 62)
    const sign = i % 2 === 0 ? 1 : -1
    const order = (i * 23 + 5) % 62
    const gain = sign * (14.5 * 0.06 ** (order / 61))
    source.push({ type: 'PK', freq, gain, q: 24 + (i % 5) * 2.5 })
  }
  const target = response(source, rate)
  const filters = fitBands(target, rate, 0.15, undefined, 64)
  expect(filters.length).toBeGreaterThan(0)
  expect(filters.length).toBeLessThanOrEqual(64)
  assertValidFilters(filters)
  const actual = response(filters, rate)
  for (let i = 0; i < N; i++) {
    expect(Number.isFinite(actual[i])).toBe(true)
  }

  // Also test all-positive and all-negative 64-band extreme-gain responses so
  // prodPos / prodNeg overflow and underflow flush paths are exercised directly.
  for (const sign of [1, -1]) {
    const extreme = flat().fill(sign * 14.5)
    const fitted = fitBands(extreme, 44100, 0.25, undefined, 64)
    assertValidFilters(fitted)
    const out = response(fitted, 44100)
    for (let i = 0; i < N; i++) expect(Number.isFinite(out[i])).toBe(true)
  }
}, 15000)

test('20-band fit completes swiftly after warmup', () => {
  const target = makeComplexCurve(20, 48000)
  fitBands(target, 48000, 0.15, undefined, 24)
  const t0 = performance.now()
  const filters = fitBands(target, 48000, 0.15, undefined, 24)
  const elapsed = performance.now() - t0
  expect(filters.length).toBeLessThanOrEqual(24)
  expect(elapsed).toBeLessThan(1000)
}, 5000)
