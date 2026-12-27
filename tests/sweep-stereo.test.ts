import { expect, test } from 'bun:test'
import { SweepBuffers } from '../src/audio'
import { at, flat, hz } from '../src/grid'
import { channels } from '../src/musicProfile'
import { commonPeak, PinkFilter, sweepEnvelope, sweepLevel, toneGain } from '../src/playback-dsp'

const rate = 48000

function allocate(length: number, sampleRate: number, channels: number) {
  const data = Array.from({ length: channels }, () => new Float32Array(length))
  return { length, sampleRate, getChannelData: (channel: number) => data[channel] }
}

test('tone previews follow the imported balance at each pitch, with one gain change on both sides', () => {
  const buffers = new SweepBuffers(allocate)
  const stereo = flat().map((_, i) => 8 * Math.sin(i / 17))
  const mid = flat().fill(6)
  const mark = flat().map((_, i) => 5 * Math.exp(-((i - 550) ** 2) / 400))
  const before = channels(mid, stereo), preview = channels(mid.map((db, i) => db + mark[i]), stereo)
  const peak = Math.max(commonPeak(before.curve, before.right), commonPeak(preview.curve, preview.right))
  const length = 12000
  for (const linear of [false, true]) {
    const from = linear ? 3200 : 500, to = linear ? 500 : 3200
    const a = buffers.render(length, rate, from, to, before.curve, true, peak, linear, undefined, before.right)
    const b = buffers.render(length, rate, from, to, preview.curve, true, peak, linear, undefined, preview.right)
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

test('pink filters the center and both shoulders independently, preserving imported balance and shared headroom', () => {
  const eq = new PinkFilter(rate)
  const left = new Float32Array(eq.size), right = new Float32Array(eq.size)
  // Three frequencies inside the same sixth-octave band. Only the upper
  // shoulder has imported channel EQ; the new mark cuts just the center.
  const center = hz(640), upper = hz(646), lower = hz(634)
  const stereo = flat().map((_, i) => Math.abs(i - 646) <= 1 ? -10 : 0)
  const mid = flat().fill(4)
  const mark = flat().map((_, i) => Math.abs(i - 640) <= 1 ? -12 : 0)
  const before = channels(mid, stereo), preview = channels(mid.map((db, i) => db + mark[i]), stereo)
  const level = 0.13 * 10 ** (-14 / 20)

  // Measure the impulse sent to Web Audio independently of its FFT synthesis.
  function gain(out: Float32Array, frequency: number) {
    const step = 2 * Math.PI * frequency / rate
    let x = 0, y = 0
    for (let i = 0; i < out.length; i++) {
      x += out[i] * Math.cos(step * i)
      y += out[i] * Math.sin(step * i)
    }
    return 20 * Math.log10(Math.hypot(x, y) / level)
  }

  for (const profile of [before, preview]) {
    eq.impulse(profile.curve, left, 0, { curve: profile.right!, out: right })
    for (const f of [lower, center, upper]) {
      expect(gain(left, f)).toBeCloseTo(at(profile.curve, f), 1)
      expect(gain(right, f)).toBeCloseTo(at(profile.right!, f), 1)
    }
  }

  // Removing the imported EQ must not make the remaining mark louder.
  eq.impulse(mark, left, 14)
  expect(gain(left, center)).toBeCloseTo(-12, 1)
  expect(gain(left, upper)).toBeCloseTo(0, 1)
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
