import { expect, test } from 'bun:test'
import { SweepBuffers } from '../src/audio'
import { at, flat, hz } from '../src/grid'
import { channels } from '../src/musicProfile'
import { pinkTable } from '../src/pink'
import { commonPeak, sweepEnvelope, sweepLevel, toneGain } from '../src/playback-dsp'

const rate = 48000

function allocate(length: number, sampleRate: number, channels: number) {
  const data = Array.from({ length: channels }, () => new Float32Array(length))
  return { length, sampleRate, getChannelData: (channel: number) => data[channel] }
}

test('tone and pink previews follow the imported balance at each pitch, with one gain change on both sides', () => {
  const buffers = new SweepBuffers(allocate)
  const stereo = flat().map((_, i) => 8 * Math.sin(i / 17))
  const mid = flat().fill(6)
  const mark = flat().map((_, i) => 5 * Math.exp(-((i - 550) ** 2) / 400))
  const before = channels(mid, stereo), preview = channels(mid.map((db, i) => db + mark[i]), stereo)
  const peak = Math.max(commonPeak(before.curve, before.right), commonPeak(preview.curve, preview.right))
  const length = 12000
  for (const noise of [undefined, pinkTable()]) for (const linear of [false, true]) {
    const from = linear ? 3200 : 500, to = linear ? 500 : 3200
    const a = buffers.render(length, rate, from, to, before.curve, true, peak, linear, noise, before.right)
    const b = buffers.render(length, rate, from, to, preview.curve, true, peak, linear, noise, preview.right)
    const left = a.getChannelData(0), right = a.getChannelData(1)
    const afterLeft = b.getChannelData(0), afterRight = b.getChannelData(1)
    let error = 0, loudest = 0
    for (let i = 0; i < length; i += 13) {
      const t = i / length, f = linear ? from + (to - from) * t : from * (to / from) ** t
      const ratio = 10 ** (at(stereo, f) / 10), gain = 10 ** (at(mark, f) / 20)
      error = Math.max(error, Math.abs(left[i] - right[i] * ratio),
        Math.abs(afterLeft[i] - left[i] * gain), Math.abs(afterRight[i] - right[i] * gain))
      loudest = Math.max(loudest, Math.abs(afterLeft[i]), Math.abs(afterRight[i]))
    }
    expect(error).toBeLessThan(1e-7)
    expect(loudest).toBeGreaterThan(0.01)
    expect(loudest).toBeLessThanOrEqual(0.130001)
  }
})

test('a peak only on the right sets headroom for both the held tone and its resumed sweep', () => {
  const left = flat(), right = flat()
  right[540] = 18
  const level = sweepLevel(left, 0, right)
  const quiet = 0.13 * 10 ** (-18 / 20)
  expect(toneGain(left, hz(540), level)).toBeCloseTo(quiet, 10)
  expect(toneGain(right, hz(540), level)).toBeCloseTo(0.13, 10)
  for (const linear of [false, true]) for (const direction of [-1, 1]) {
    let peak = 0, last = 0
    sweepEnvelope(hz(540 - 8 * direction), hz(540 + 8 * direction), 1, linear, left, 0,
      (time, gain, fading, rightGain) => {
        if (!fading) expect(gain).toBeCloseTo(quiet, 10)
        peak = Math.max(peak, rightGain)
        if (time === 1) expect([gain, rightGain]).toEqual([0, 0])
        last = time
      }, right)
    expect(peak).toBeCloseTo(0.13, 10)
    expect(last).toBe(1)
  }
})

test('review cache distinguishes mono and right-only edits even when the left curve never changes', () => {
  const buffers = new SweepBuffers(allocate)
  const left = flat(), right = flat().fill(18)
  const mono = buffers.render(2048, rate, 1000, 1000, left, true)
  const initial = buffers.render(2048, rate, 1000, 1000, left, true, 0, false, undefined, right)
  const frame = 48 * 20 + 12
  expect(mono.getChannelData(0)[frame]).toBeCloseTo(0.055, 7)
  expect(initial.getChannelData(0)[frame]).toBeCloseTo(0.13 * 10 ** (-18 / 20), 7)
  expect(initial.getChannelData(1)[frame]).toBeCloseTo(0.13, 7)
  right.fill(-6)
  const edited = buffers.render(2048, rate, 1000, 1000, left, true, 0, false, undefined, right)
  expect(edited.getChannelData(0)[frame]).toBeCloseTo(0.055, 7)
  expect(edited.getChannelData(1)[frame]).toBeCloseTo(0.055 * 10 ** (-6 / 20), 7)
})
