import { expect, test } from 'bun:test'
import { Band, warp } from '../src/biquad'
import { at, N, type Filter } from '../src/grid'
import { compile, fitLayer, preamp, response } from '../src/peq'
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
