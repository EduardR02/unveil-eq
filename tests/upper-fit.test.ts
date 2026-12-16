import { expect, test } from 'bun:test'
import { Band, warp } from '../src/biquad'
import { N, type Filter } from '../src/grid'
import { compile, fitLayer, preamp, response } from '../src/peq'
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
