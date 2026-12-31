import { expect, test } from 'bun:test'
import { quantize } from '../src/biquad'
import { createManualLayer, type ManualFilter } from '../src/manual'
import { response } from '../src/peq'

const bass: ManualFilter = { type: 'LSC', freq: 60, gain: 5.125, q: .7071, enabled: true }
const peak: ManualFilter = { type: 'PK', freq: 1000, gain: -3.2, q: 1, enabled: true }
const high: ManualFilter = { type: 'HSC', freq: 19321.345, gain: -7.01, q: 4.25, enabled: true }

test('dragging a middle filter and cancelling preserves the exact ordered response at each rate', () => {
  const saved = [bass, peak, high, bass]
  const moved = [bass, { ...peak, freq: 10000, gain: 11.3 }, high, bass]
  for (const rate of [44100, 192000]) {
    const layer = createManualLayer(rate)
    const original = layer(saved), preview = layer(moved)
    const reversed = moved.toReversed()
    // As exported, with two decimals for a frequency.
    const exact = (filters: ManualFilter[]) => response(filters.map(quantize), rate)
    expect(layer(reversed).gain).toEqual(exact(reversed))
    expect(layer(saved).gain).toEqual(exact(saved))
    expect(preview.gain).toEqual(exact(moved))
    expect(original.gain).toEqual(exact(saved))
  }
})

test('crossing zero or bypassing the last active filter removes the manual layer', () => {
  const layer = createManualLayer(48000)
  const off = { ...bass, enabled: false }, zero = { ...peak, gain: 0 }
  expect(layer([off, peak])).toEqual({ filters: [peak], gain: response([peak], 48000) })
  expect(layer([off, zero])).toEqual({ filters: [], gain: null })
  expect(layer([off, zero, high]).gain).toEqual(response([quantize(high)], 48000))
  expect(layer([off, zero, { ...high, enabled: false }]).gain).toBeNull()
})
