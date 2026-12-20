import { expect, test } from 'bun:test'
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
    expect(layer(reversed).gain).toEqual(response(reversed, rate))
    expect(layer(saved).gain).toEqual(response(saved, rate))
    expect(preview.gain).toEqual(response(moved, rate))
    expect(original.gain).toEqual(response(saved, rate))
  }
})

test('crossing zero or bypassing the last active filter removes the manual layer', () => {
  const layer = createManualLayer(48000)
  const off = { ...bass, enabled: false }, zero = { ...peak, gain: 0 }
  expect(layer([off, peak])).toEqual({ filters: [peak], gain: response([peak], 48000) })
  expect(layer([off, zero])).toEqual({ filters: [], gain: null })
  expect(layer([off, zero, high]).gain).toEqual(response([high], 48000))
  expect(layer([off, zero, { ...high, enabled: false }]).gain).toBeNull()
})
