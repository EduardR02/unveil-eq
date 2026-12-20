import { expect, test } from 'bun:test'
import { Band, warp } from '../src/biquad'
import { at, flat, hz, N, type Filter } from '../src/grid'
import { compile, emptyLayer, exportPlan, fitLayer, preamp, rememberFit, response } from '../src/peq'
import { fitBands } from '../src/peq-fit'
import { limitEQ } from '../src/upperEQ'

const shelf: Filter = { type: 'HSC', freq: 7000, gain: 2.7, q: 0.707 }

// Evaluate the rounded APO sections, not the tapered target or a plot
// clamped to 20 kHz. Include both the exact cutoff and Nyquist.
function tailPeak(filters: Filter[], rate: number, upperHz: number) {
  const bands = filters.map(filter => new Band(filter, rate))
  let peak = 0
  for (let i = 0; i <= 4096; i++) {
    const x = warp(upperHz + (rate / 2 - upperHz) * i / 4096, rate)
    let gain = 0
    for (const band of bands) gain += band.db(x)
    peak = Math.max(peak, Math.abs(gain))
  }
  return peak
}

function limited(source: Filter[], rate: number, upperHz: number, tolerance: number) {
  const target = limitEQ(response(source, rate), upperHz)
  const layer = fitLayer({ target, rate, tolerance, upperHz })
  let energy = 0, peak = 0
  for (let i = 0; i < N; i++) {
    const error = layer.gain![i] - target[i]
    energy += error * error
    peak = Math.max(peak, Math.abs(error))
  }
  expect(Math.sqrt(energy / N)).toBeLessThanOrEqual(tolerance)
  expect(peak).toBeLessThanOrEqual(3 * tolerance)
  expect(tailPeak(layer.filters, rate, upperHz)).toBeLessThanOrEqual(0.1)
  return layer
}

test('a +2.7 dB upper shelf returns to unity at 17 kHz without hidden boosts', () => {
  for (const rate of [44100, 48000, 96000, 192000]) {
    const { filters } = limited([shelf], rate, 17000, 0.25)
    expect(filters.length).toBeLessThanOrEqual(7)
    expect(preamp(filters, rate)).toBeGreaterThan(-3.5)
  }
})

test('opposing treble layers stay neutral independently while preserving bass and narrow peaks', () => {
  const rate = 192000, upperHz = 17000
  const correction = limited([
    { type: 'LSC', freq: 100, gain: 5, q: 0.7 },
    { type: 'PK', freq: 8300, gain: -6, q: 12 },
    { type: 'PK', freq: 14700, gain: 4, q: 7 },
    shelf,
  ], rate, upperHz, 0.15)
  const preference = limited([
    { type: 'LSC', freq: 120, gain: 2.6, q: 0.68 },
    { type: 'PK', freq: 4000, gain: 1.6, q: 3.1 },
    { type: 'HSC', freq: 7800, gain: -3.6, q: 0.7 },
  ], rate, upperHz, 0.15)
  const { both } = compile(correction, preference, rate)
  const boosted = Math.max(...both.gain!) + both.headroom
  expect(boosted).toBeLessThanOrEqual(0)
  expect(boosted).toBeGreaterThan(-0.1)
})

test('the neutral band extends to Nyquist at both ends of the limit range', () => {
  limited([shelf], 192000, 8000, 0.15)
  limited([shelf], 44100, 20000, 0.5)
  limited([shelf], 192000, 20000, 0.15)
})

test('a ten-section budget keeps the bass and alternating treble peaks of a more complex curve', () => {
  const rate = 48000, upperHz = 17500
  const target = limitEQ(response([
    { type: 'LSC', freq: 90, gain: 5, q: 0.707 },
    { type: 'PK', freq: 165, gain: -3, q: 2 },
    { type: 'PK', freq: 400, gain: 1.3, q: 1 },
    { type: 'PK', freq: 720, gain: -1.7, q: 2 },
    { type: 'PK', freq: 1650, gain: 2.4, q: 1.8 },
    { type: 'PK', freq: 2300, gain: -3.3, q: 4 },
    { type: 'PK', freq: 3500, gain: 2.1, q: 3 },
    { type: 'PK', freq: 5200, gain: -1.2, q: 5 },
    { type: 'PK', freq: 7000, gain: 3.8, q: 7 },
    { type: 'PK', freq: 8100, gain: -6, q: 9 },
    { type: 'PK', freq: 10000, gain: 4, q: 10 },
    { type: 'PK', freq: 14800, gain: -3, q: 7 },
  ], rate), upperHz)
  const filters = fitBands(target, rate, 0.15, upperHz, 10)
  expect(filters.length).toBeLessThanOrEqual(10)
  const gain = response(filters, rate)
  const energy = gain.reduce((sum, db, i) => sum + (db - target[i]) ** 2, 0)
  expect(Math.sqrt(energy / N)).toBeLessThan(0.25)
  for (const f of [40, 7000, 8100, 10000, 14800]) {
    expect(Math.abs(at(gain, f) - at(target, f))).toBeLessThan(0.5)
  }
  expect(tailPeak(filters, rate, upperHz)).toBeLessThanOrEqual(0.1)
})

test('extra slots improve a rounded full fit after three manual filters reserve their places', () => {
  const rate = 48000, upperHz = 17500
  const peaks = [
    [4, 8500, 0.13], [-4, 9200, 0.045], [2, 10000, 0.04],
    [-1, 10800, 0.03], [0.8, 11200, 0.025], [-0.65, 11600, 0.03],
    [2.5, 12500, 0.035], [-3, 14000, 0.07], [3, 15200, 0.055],
  ]
  const target = limitEQ(flat().map((_, i) => {
    let db = 2 * Math.cos(0.013 * i) + 3 * Math.sin(0.024 * i)
    for (const [gain, center, width] of peaks) {
      db += gain * Math.exp(-0.5 * (Math.log2(hz(i) / center) / width) ** 2)
    }
    return db
  }), upperHz)
  let rms = Infinity, peak = Infinity, worst = Infinity
  for (const budget of [10, 15, 20, Infinity]) {
    const filters = fitBands(target, rate, 0.15, upperHz, budget - 3)
    expect(filters.length + 3).toBeLessThanOrEqual(budget)
    expect(tailPeak(filters, rate, upperHz)).toBeLessThanOrEqual(0.1)
    const bands = filters.map(filter => new Band(filter, rate))
    let energy = 0, grid = 0, mid = 0
    for (let i = 0; i < N; i++) {
      let error = target[i]
      for (const band of bands) error -= band.db(warp(hz(i), rate))
      energy += error * error
      grid = Math.max(grid, Math.abs(error))
      if (!i) continue
      let miss = (target[i - 1] + target[i]) / 2
      for (const band of bands) miss -= band.db(warp(hz(i - 0.5), rate))
      mid = Math.max(mid, Math.abs(miss))
    }
    expect(Math.sqrt(energy / N)).toBeLessThanOrEqual(rms)
    expect(grid).toBeLessThanOrEqual(peak)
    expect(Math.max(grid, mid)).toBeLessThanOrEqual(worst)
    rms = Math.sqrt(energy / N)
    peak = grid
    worst = Math.max(grid, mid)
    if (budget >= 20) {
      const curve = response(filters, rate)
      for (const f of [10800, 11600]) {
        expect(at(curve, 11200) - at(curve, f)).toBeGreaterThan((at(target, 11200) - at(target, f)) / 2)
      }
    }
  }
  expect(worst).toBeLessThan(0.15)
  expect(rms).toBeLessThan(0.03)
})

test('custom and adaptive budgets stop at one filter for an isolated bass shelf', () => {
  const rate = 48000
  const target = response([{ type: 'LSC', freq: 115, gain: 4, q: 0.7 }], rate)
  for (const budget of [1, 64, Infinity]) {
    const filters = fitBands(target, rate, 0.15, undefined, budget)
    expect(filters).toHaveLength(1)
    expect(Math.abs(at(response(filters, rate), 40) - at(target, 40))).toBeLessThan(0.01)
  }
})

test('smaller exports reuse the exact cold fit after reserving manual slots, not a truncated bank', () => {
  const rate = 48000, upperHz = 17500
  const correction = limitEQ(response([shelf, { type: 'PK', freq: 1300, gain: -4, q: 4 }], rate), upperHz)
  const preference = response([{ type: 'LSC', freq: 120, gain: 3, q: 0.7 }], rate)
  const filters: Filter[] = [{ type: 'PK', freq: 800, gain: 1, q: 2 }]
  const manual = { filters, gain: response(filters, rate) }
  const plan = (customLimit: number) => exportPlan(correction, preference, manual, 'both',
    { rate, mode: 'custom', customLimit }, upperHz)!
  const request = plan(9).first!
  const prefixes: Filter[][] = []
  const layer = fitLayer(request, prefixes)
  const lookup = rememberFit(request, structuredClone({ ...layer, prefixes }))
  expect(lookup(request)).toEqual(layer)
  for (const limit of [5, 3, 2, 4, 8]) {
    const next = plan(limit)
    const cached = lookup(next.first!)!
    const cold = fitLayer(next.first!)
    expect(cached).toEqual(cold)
    expect(next.finish(cached, emptyLayer)!.both.text).toBe(next.finish(cold, emptyLayer)!.both.text)
  }
  expect(lookup({ ...request, maxFilters: 0 })).toEqual(emptyLayer)
  expect(lookup({ ...request, maxFilters: 9 })).toBeUndefined()
  expect(lookup({ ...request, rate: 44100 })).toBeUndefined()
  expect(lookup({ ...request, upperHz: 17000 })).toBeUndefined()
  expect(lookup({ ...request, tolerance: 0.25 })).toBeUndefined()
  const only = exportPlan(correction, preference, manual, 'correction', { rate, mode: 'custom', customLimit: 3 }, upperHz)!
  expect(lookup(only.first!)).toBeUndefined()
})

test('a worker result without prefixes covers only the requested budget', () => {
  const rate = 48000
  const request = { target: response([shelf], rate), rate, tolerance: 0.15, maxFilters: 2 }
  const layer = fitLayer(request)
  const lookup = rememberFit(request, layer)
  expect(lookup(request)).toEqual(layer)
  expect(lookup({ ...request, maxFilters: 1 })).toBeUndefined()
  expect(lookup({ ...request, maxFilters: 3 })).toBeUndefined()
})

test('adaptive fits reuse a converged bank for larger finite caps but not for zero slots', () => {
  const rate = 48000
  const target = response([{ type: 'LSC', freq: 115, gain: 4, q: 0.7 }], rate)
  const request = { target, rate, tolerance: 0.15 }
  const prefixes: Filter[][] = []
  const layer = fitLayer(request, prefixes)
  const lookup = rememberFit(request, { ...layer, prefixes })
  for (const maxFilters of [0, 1, 64, Infinity]) {
    expect(lookup({ ...request, maxFilters })).toEqual(fitLayer({ ...request, maxFilters }))
  }
})

test('tiny budgets approximate a shelf without spending extra slots to settle the cutoff', () => {
  const rate = 48000, upperHz = 17500
  const target = limitEQ(response([shelf], rate), upperHz)
  expect(fitBands(target, rate, 0.15, upperHz, 0)).toEqual([])
  const one = fitBands(target, rate, 0.15, upperHz, 1)
  expect(one).toHaveLength(1)
  expect(at(response(one, rate), 10000)).toBeGreaterThan(1.5)
  expect(tailPeak(one, rate, upperHz)).toBeLessThanOrEqual(0.1)

  const three = fitBands(target, rate, 0.15, upperHz, 3)
  expect(three.length).toBeLessThanOrEqual(3)
  expect(at(response(three, rate), 15000)).toBeGreaterThan(2)
  expect(tailPeak(three, rate, upperHz)).toBeLessThanOrEqual(0.1)
})
