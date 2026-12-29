import { expect, test } from 'bun:test'
import { at, clamp, flat, hz, index } from '../src/grid'
import { musicOffset, musicWindow, playbackStart, Player, profileFade, SweepBuffers, sweepEndpoint, sweepFrame, sweepHandoff, sweepResume } from '../src/audio'
import { matchLoop, playbackTrim } from '../src/loudness'
import { measureSpectrum, MusicFilter, musicTrimDb, outputGain, renderSweep, soloSections, spliceLoop, sweepEnvelope, sweepLevel, toneGain } from '../src/playback-dsp'

const rate = 48000
const tau = 2 * Math.PI

test('opening a music graph before playback needs no audio device and reports no signal', () => {
  const watch = new Player().watchSpectrum()
  expect(watch.sampleRate).toBe(0)
  expect(watch.fftSize).toBe(0)
  const left = new Float32Array(0), right = new Float32Array(0)
  expect(watch.read(left, right)).toBe(false)
  watch.close()
  expect(watch.read(left, right)).toBe(false)
})

test('master gain preserves quiet settings and smoothly extends usable output by 6 dB', () => {
  for (let i = 0; i <= 18; i++) expect(outputGain(i / 100)).toBe(i / 100)
  for (let i = 19; i <= 100; i++) {
    const step = 20 * Math.log10(outputGain(i / 100) / outputGain((i - 1) / 100))
    expect(step).toBeGreaterThan(0)
    expect(step).toBeLessThan(0.5)
  }
  expect(20 * Math.log10(outputGain(1))).toBeCloseTo(6, 6)
  expect(outputGain(2)).toBe(outputGain(1))
  expect(outputGain(-1)).toBe(0)
})

test('sweep endpoints are not silently shifted or aliased at low output rates', () => {
  expect(sweepEndpoint(20000, 44100)).toBe(20000)
  expect(sweepEndpoint(15000, 32000)).toBe(15000)
  for (const rate of [32000, 40000]) {
    expect(() => sweepEndpoint(20000, rate)).toThrow(RangeError)
  }
})

test('seeking into a review loop plays its tail once, then wraps over the full frame-aligned period', () => {
  for (const rate of [44100, 48000, 96000]) {
    const length = 3 * rate - 119
    const offset = sweepFrame((length - 512.3) / rate, rate, length, true) / rate
    const head = (frames: number, repeat = true) => sweepFrame(offset + frames / rate, rate, length, repeat)
    expect(head(511)).toBe(length - 1)
    expect(head(512)).toBe(0)
    expect(head(512 + 57 * length + 111)).toBe(111)
    expect(head(512, false)).toBe(length)
    expect(head(513, false)).toBe(length)
  }
})

test('releasing a drag keeps the held level and follows EQ to the next boundary in either direction', () => {
  const curve = flat().map((_, i) => 11 * Math.sin(i / 10))
  const ctx = { currentTime: 128 / rate, sampleRate: rate }
  const length = 3 * rate - 119
  for (const [from, to] of [[250, 15000], [15000, 250]]) {
    for (const linear of [false, true]) for (const seek of [0, 75671]) {
      const { clock, start, remaining, until } = sweepResume(ctx, from, to, linear, length, seek)
      const frequency = (t: number) => linear ? from + (to - from) * t : from * (to / from) ** t
      expect(start).toBeCloseTo(frequency(seek / length), 8)
      expect(sweepFrame(clock.offset + until - clock.started, rate, length, true)).toBe(0)
      const points: { time: number; gain: number; fading: boolean }[] = []
      sweepEnvelope(start, to, remaining, linear, curve, 17, (time, gain, fading) => points.push({ time, gain, fading }))
      expect(points[0].time).toBe(0)
      expect(points[0].gain).toBeCloseTo(toneGain(curve, start, sweepLevel(curve, 17)), 8)
      expect(points.at(-1)).toEqual({ time: remaining, gain: 0, fading: true })
      // Evaluate actual Web Audio ramps between knots, not just at the EQ samples.
      for (let i = 1; i < points.length; i++) {
        const a = points[i - 1], b = points[i]
        expect(b.time).toBeGreaterThan(a.time)
        const t = (a.time + b.time) / 2
        const hz = frequency((seek + t * rate) / length)
        const expected = 0.13 * 10 ** ((at(curve, hz) - 17) / 20) * Math.min(1, (remaining - t) / 0.01)
        const gain = b.fading ? (a.gain + b.gain) / 2 : Math.sqrt(a.gain * b.gain)
        expect(Math.abs(gain - expected)).toBeLessThan(b.fading ? 0.003 : 0.00002)
      }
    }
  }
})

test('drops in the final taper still release smoothly and wrap on the original PCM frame', () => {
  const sampleRate = 44100, length = 3 * sampleRate - 31
  const ctx = { sampleRate, currentTime: 13312 / sampleRate }
  for (const frames of [0, 1, 200]) {
    const { clock, start, remaining, until } = sweepResume(ctx, 6000, 2000, false, length, length - frames)
    const points: number[][] = []
    sweepEnvelope(start, 2000, remaining, false, flat(), 0, (time, gain) => points.push([clock.started + time, gain]))
    expect(points[0][0]).toBeGreaterThan(ctx.currentTime)
    expect(points[0][1]).toBeCloseTo(0.055, 8)
    expect(until - points[0][0]).toBeCloseTo(0.01, 8)
    expect(points.at(-1)).toEqual([until, 0])
    expect(until * sampleRate).toBeCloseTo(Math.round(until * sampleRate), 7)
    expect(sweepFrame(clock.offset + until - clock.started - 1 / sampleRate, sampleRate, length, true)).toBe(length - 1)
    expect(sweepFrame(clock.offset + until - clock.started, sampleRate, length, true)).toBe(0)
  }
})

test('changing sweep strength follows the original phase and audible clock even at the wrap', () => {
  for (const rate of [44100, 48000, 96000]) {
    const length = rate - 119
    const clock = { from: 6100, to: 12100, linear: false, length, offset: (length - 101) / rate, started: 0.5 }
    for (const elapsed of [99, 101, 102, 127 * length + 173]) {
      const next = sweepHandoff(clock, clock.from, clock.to, false, length, clock.started + elapsed / rate, rate)
      expect(next.frame).toBe((length - 101 + elapsed) % length)
      expect(next.clock.started).toBe(clock.started)
      expect(next.clock.offset).toBe(clock.offset)
    }
  }
})

test('reversing or resizing a review keeps its pitch unless it falls outside the new loop', () => {
  const clock = { from: 2000, to: 8000, linear: false, length: rate, offset: 0, started: 1 }
  const reverse = sweepHandoff(clock, 8000, 2000, false, rate, 1.25, rate)
  expect(reverse.frame).toBe(3 * rate / 4)
  const linear = sweepHandoff(clock, 3000, 5000, true, rate, 1.5, rate)
  expect(linear.frame).toBe(rate / 2)
  expect(sweepHandoff(linear.clock, 2000, 8000, false, rate, 1.5, rate).frame).toBe(rate / 2)
  expect(sweepHandoff(clock, 5000, 6000, false, rate, 1.5, rate).frame).toBe(0)
})

test('sweep and music starts preserve 20 kHz through fractional seeks and loop handoffs', () => {
  for (const sampleRate of [44100, 48000, 96000]) {
    const at = (frame: number) => playbackStart({ currentTime: frame / sampleRate, sampleRate })
    const clip = { first: sampleRate, last: 2 * sampleRate }
    const started = at(128)
    const offset = musicOffset(clip, sampleRate, started, 2 - 511.7 / sampleRate)
    expect(offset * sampleRate).toBeCloseTo(sampleRate - 512, 7)
    const old = { from: 1, duration: 1, started, offset }
    for (const elapsed of [0, 128, 512, 640]) {
      const when = at(128 + elapsed)
      const next = { first: sampleRate - 123, last: 2 * sampleRate }
      const seek = musicOffset(next, sampleRate, when, old)
      expect(seek * sampleRate).toBeCloseTo(123 + (sampleRate - 512 + elapsed) % sampleRate, 7)
      // The response of the two-sample interpolator applied at a sub-frame start.
      const fraction = Math.abs(when * sampleRate - Math.round(when * sampleRate))
      const omega = tau * 20000 / sampleRate
      const gain = Math.hypot(1 - fraction + fraction * Math.cos(omega), fraction * Math.sin(omega))
      expect(gain).toBeCloseTo(1, 7)
    }
  }
})

test('long, non-round loops keep 20 kHz sample-aligned across repeated handoffs', () => {
  for (const sampleRate of [44100, 48000, 96000]) {
    const first = 41 * sampleRate + 59, period = 12 * sampleRate - 157
    const clip = { first, last: first + period }
    const now = 3601 * sampleRate
    const started = playbackStart({ currentTime: now / sampleRate, sampleRate })
    const offset = musicOffset(clip, sampleRate, started, (first + period - 0.6) / sampleRate)
    const voice = { from: first / sampleRate, duration: period / sampleRate, started, offset }
    for (const frames of [1, period + 1, 237 * period + 32, 800 * period + 127]) {
      const when = playbackStart({ currentTime: (now + frames) / sampleRate, sampleRate })
      const seek = musicOffset(clip, sampleRate, when, voice)
      const frame = (frames - 1) % period
      expect(seek * sampleRate).toBeCloseTo(frame, 6)
      const phase = tau * 20000 * (seek - frame / sampleRate)
      expect(Math.abs(phase)).toBeLessThan(1e-6)
    }
  }
})

test('a blind redraw leaves the previous EQ identically whether the next label repeats it or switches', () => {
  const start = 2
  const repeat = profileFade(start, false, true), swap = profileFade(start, true, true)
  expect(repeat.center).toBeGreaterThan(start)
  expect(swap.center).toBe(repeat.center)
  expect(swap.end).toBe(repeat.end)
  // Interrupting at any point in the first leg must hear the same old EQ
  // share, even though the two draws have opposite destinations.
  const center = repeat.center!
  for (const fraction of [0, 0.25, 0.5, 1]) {
    const at = start + (center - start) * fraction
    const old = 1 - fraction / 2
    expect(profileFade(at, false, true, repeat).from).toBeCloseTo(old, 9)
    expect(profileFade(at, true, true, swap).from).toBeCloseTo(old, 9)
  }
  const mid = (center + repeat.end) / 2
  expect(profileFade(mid, false, true, repeat).from).toBe(0.5)
  expect(profileFade(mid, true, true, swap).from).toBe(0.5)
  expect(profileFade(repeat.end, false, true, repeat).from).toBe(1)
  expect(profileFade(swap.end, true, true, swap).from).toBe(0)
})

test('rapid A/B/X switches start from the running blend on both sides of the blind passage', () => {
  const listen = profileFade(1, true, false)
  const blind = profileFade(1 + (listen.end - 1) / 4, true, true, listen)
  expect(blind.from).toBeCloseTo(0.75, 9)
  const halfLeg = (blind.center! - blind.start) / 2
  expect(profileFade(blind.start + halfLeg, true, true, blind).from).toBeCloseTo(0.375, 9)
  expect(profileFade(blind.end - halfLeg, false, true, blind).from).toBeCloseTo(0.75, 9)
  expect(profileFade(blind.end - halfLeg, true, false, blind).from).toBeCloseTo(0.25, 9)
})

test('resizing a loop keeps the source aligned through preparation time and wraparound', () => {
  const old = { from: 6, duration: 12, started: 0.4, offset: 4 }
  const position = (when: number, from: number, duration: number) =>
    musicOffset({ first: from * rate, last: (from + duration) * rate }, rate, when, old)
  expect(position(1.65, 8, 10)).toBeCloseTo(3.25)
  expect(position(8.5, 5, 13)).toBeCloseTo(1.1)
  expect(position(8.5, 7, 11)).toBe(0)
  expect(position(6.4, 6, 10)).toBe(0)
})

test('successive edits keep both spliced sources sample-aligned throughout the fade', () => {
  const song = Float32Array.from({ length: 3 * rate }, (_, i) => Math.sin(0.000015 * i * i))
  function splice(from: number, duration: number) {
    const loop = new Float32Array(Math.round(duration * rate))
    spliceLoop(song, Math.round(from * rate), loop, rate)
    return loop
  }
  let voice = { from: 0.5, duration: 1, started: 0, offset: 0.9 }
  let previous = splice(voice.from, voice.duration)
  // The first handoff follows a wrap, the next is within the first fade.
  for (const [frame, from, duration] of [[12000, 0.4, 1.1], [12128, 0.4, 2], [18528, 0.7, 1.7]]) {
    const when = frame / rate
    const offset = musicOffset({ first: Math.round(from * rate), last: Math.round((from + duration) * rate) }, rate, when, voice)
    const next = splice(from, duration)
    const a = Math.round(((voice.offset + when - voice.started) % voice.duration) * rate)
    const b = Math.round(offset * rate)
    expect(next.subarray(b, b + 480)).toEqual(previous.subarray(a, a + 480))
    voice = { from, duration, started: when, offset }
    previous = next
  }
})

test('review reuses Before and Preview without replaying stale samples after edits', () => {
  const buffers = new SweepBuffers((length, sampleRate) => {
    const samples = new Float32Array(length)
    return { length, sampleRate, getChannelData: () => samples }
  })
  const curve = flat()
  const before = buffers.render(2048, rate, 100, 8000, curve, true, 12)
  curve.fill(-4)
  const preview = buffers.render(2048, rate, 100, 8000, curve, true, 12)
  expect(preview.getChannelData()).not.toEqual(before.getChannelData())
  expect(buffers.render(2048, rate, 100, 8000, flat(), true, 12)).toBe(before)
  expect(buffers.render(2048, rate, 100, 8000, curve.slice(), true, 12)).toBe(preview)

  function check(length: number, sampleRate: number, from: number, to: number, ceiling: number, linear: boolean) {
    const expected = new Float32Array(length)
    renderSweep(expected, sampleRate, from, to, curve, ceiling, linear)
    const buffer = buffers.render(length, sampleRate, from, to, curve, true, ceiling, linear)
    expect(buffer.getChannelData()).toEqual(expected)
  }
  check(2048, rate, 100, 8000, 15, false)
  check(2048, rate, 100, 8000, 15, true)
  check(2048, rate, 150, 8000, 15, true)
  check(2048, rate, 150, 7000, 15, true)
  check(2048, 44100, 150, 7000, 15, true)
  check(2049, 44100, 150, 7000, 15, true)
})

test('sine edits preserve integrated phase, taper and sample-accurate EQ across grid crossings', () => {
  const buffers = new SweepBuffers((length, sampleRate, channels) => {
    const data = Array.from({ length: channels }, () => new Float32Array(length))
    return { length, sampleRate, getChannelData: (channel: number) => data[channel] }
  })
  const length = 9137, sampleRate = 44100, headroom = 0.13 * 10 ** (-18 / 20)
  const left = flat().map((_, i) => 7 * Math.sin(i / 13))
  const right = flat().map((_, i) => i % 2 ? 18 : -36)
  for (const linear of [false, true]) {
    for (const [from, to] of [[20, 21400], [21400, 20], [hz(700), hz(701)], [hz(701), hz(700)], [2351, 2351]]) {
      const before = buffers.render(length, sampleRate, from, to, left, true, 0, linear)
      const edited = buffers.render(length, sampleRate, from, to, left, true, 0, linear, undefined, right)
      const once = buffers.render(length, sampleRate, from, to, left, false, 0, linear, undefined, right)
      const log = Math.log(to / from)
      let error = 0
      for (let i = 0; i < length; i++) {
        const t = i / length, x = t * log
        const f = linear ? from + t * (to - from) : from * Math.exp(x)
        const mean = linear ? (from + f) / 2 : x ? from * Math.expm1(x) / x : from
        const dry = Math.sin(tau * mean * i / sampleRate) * Math.min(1, i / 441, (length - 1 - i) / 441)
        const a = dry * 10 ** (at(left, f) / 20), b = dry * 10 ** (at(right, f) / 20)
        error = Math.max(error, Math.abs(before.getChannelData(0)[i] - 0.055 * a),
          Math.abs(edited.getChannelData(0)[i] - headroom * a), Math.abs(edited.getChannelData(1)[i] - headroom * b))
      }
      expect(error).toBeLessThan(2.5e-8)
      for (const side of [0, 1]) expect(once.getChannelData(side)).toEqual(edited.getChannelData(side))
    }
  }
})

test('ascending and descending sweeps apply dB correction at the audible instantaneous frequency', () => {
  const samples = new Float32Array(rate)
  const curve = flat().map((_, i) => clamp(6 * Math.log2(hz(i) / 1000), -6, 6))
  renderSweep(samples, rate, 1000, 1000, flat())
  const level = samples[rate / 4 + 12] // quarter cycle after a whole number of cycles
  expect(level).toBeGreaterThan(0)
  for (const [from, to] of [[500, 2000], [2000, 500]]) {
    renderSweep(samples, rate, from, to, curve)
    const slope = Math.log(to / from)
    for (let i = 601; i < samples.length - 600; i += 937) {
      const x = slope * i / rate
      const phase = tau * from * Math.expm1(x) / slope
      const gain = 10 ** (at(curve, from * Math.exp(x)) / 20)
      expect(samples[i]).toBeCloseTo(level * gain * Math.sin(phase), 5)
    }
  }
  renderSweep(samples, rate, 1000, 1000, flat().fill(30))
  expect(Math.abs(samples[0]) + Math.abs(samples.at(-1)!)).toBe(0)
  expect(samples.reduce((peak, x) => Math.max(peak, Math.abs(x)), 0)).toBeLessThan(0.14)

  // Shared ceilingPeak keeps untouched frequencies at identical level between Before and Preview.
  const before = flat().map((_, i) => hz(i) < 200 ? 9 : 0)
  const preview = flat().map((_, i) => hz(i) < 200 ? 9 : hz(i) > 3500 && hz(i) < 4500 ? 12 : 0)
  const a = new Float32Array(rate), b = new Float32Array(rate)
  renderSweep(a, rate, 2000, 2000, before, 12)
  renderSweep(b, rate, 2000, 2000, preview, 12)
  expect(a[rate / 4 + 12]).toBeCloseTo(b[rate / 4 + 12], 6)
})

test('linear sweeps integrate Hz in both directions while EQ stays logarithmic and the ends fade', () => {
  const out = new Float32Array(rate - 117)
  const curve = flat().map((_, i) => 7 * Math.sin(i / 11))
  const peak = 14
  for (const [from, to] of [[20, 20000], [20000, 20]]) {
    renderSweep(out, rate, from, to, curve, peak, true)
    expect(Math.abs(out[0]) + Math.abs(out.at(-1)!)).toBe(0)
    for (let i = 1; i < out.length; i += 157) {
      const hz = from + (to - from) * i / out.length
      const phase = tau * (from + hz) / 2 * i / rate
      const gain = 0.13 * 10 ** ((at(curve, hz) - peak) / 20)
      const fade = Math.min(1, i / 480, (out.length - 1 - i) / 480)
      expect(out[i]).toBeCloseTo(gain * Math.sin(phase) * fade, 7)
    }
  }
})

test('manual tones match the audible log sweep level between EQ bins, with and without shared headroom', () => {
  const curve = flat().map((_, i) => 11 * Math.sin(i / 10))
  const out = new Float32Array(rate / 4)
  for (const peak of [0, 17]) {
    const level = sweepLevel(curve, peak)
    for (const frequency of [125, 1000, 3000]) {
      renderSweep(out, rate, frequency, frequency, curve, peak)
      const quarterCycle = rate / (4 * frequency)
      expect(toneGain(curve, frequency, level)).toBeCloseTo(out[rate / 5 + quarterCycle], 7)
    }
  }
})

// Evaluate the actual synthesized impulse independently of the FFT implementation.
function response(impulse: Float32Array | Float64Array, frequency: number, sampleRate = rate) {
  let re = 0, im = 0
  for (let i = 0; i < impulse.length; i++) {
    const phase = tau * frequency * i / sampleRate
    re += impulse[i] * Math.cos(phase)
    im -= impulse[i] * Math.sin(phase)
  }
  return 20 * Math.log10(Math.hypot(re, im))
}

// Render an impulse through the standard Web Audio low/high-pass difference
// equations, independent of the Butterworth pole construction.
function isolate(lowHz: number, highHz: number, sampleRate: number) {
  const band = { lowHz, highHz }
  const data = new Float64Array(sampleRate / 2)
  data[0] = 1
  for (const { type, edge, qDb } of soloSections) {
    const omega = tau * band[edge] / sampleRate
    const alpha = Math.sin(omega) / (2 * 10 ** (qDb / 20))
    const sign = type === 'lowpass' ? 1 : -1
    const b = (1 - sign * Math.cos(omega)) / (2 * (1 + alpha))
    const a1 = -2 * Math.cos(omega) / (1 + alpha), a2 = (1 - alpha) / (1 + alpha)
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0
    for (let i = 0; i < data.length; i++) {
      const x = data[i]
      const y = b * (x + 2 * sign * x1 + x2) - a1 * y1 - a2 * y2
      data[i] = y
      x2 = x1; x1 = x; y2 = y1; y1 = y
    }
  }
  return (hz: number) => response(data, hz, sampleRate)
}

test('100–300 Hz solo rejects sub bass and upper harmonics without boosting the selected music', () => {
  for (const sampleRate of [44100, 48000, 96000]) {
    const db = isolate(100, 300, sampleRate)
    expect(db(60)).toBeLessThan(-68)
    expect(db(80)).toBeLessThan(-29)
    for (const f of [100, 300]) expect(db(f)).toBeCloseTo(-3.01, 2)
    for (const f of [130, 180, 230]) expect(db(f)).toBeCloseTo(0, 2)
    expect(db(500)).toBeLessThan(-68)
  }
  const narrow = isolate(1000, 1000 * 2 ** (1 / 6), rate)
  expect(narrow(1000 * 2 ** (1 / 12))).toBeGreaterThan(-1.5)
  expect(narrow(800)).toBeLessThan(-29)
})

test('stereo EQ and rematches use exact log interpolation when FFT spacing or length changes', () => {
  const a = flat().map((_, i) => 4 * Math.sin(i / 11))
  const b = flat().map((_, i) => 7 * Math.cos(i / 13))
  const peak = 7, db = Math.LN10 / 20
  for (const [size, binHz] of [[64, 750], [64, 44100 / 64], [128, 44100 / 64]]) {
    const leftPower = new Float64Array(size / 2 + 1), rightPower = new Float64Array(leftPower.length)
    let reference = 0, equalized = 0
    for (let i = 0; i < leftPower.length; i++) {
      leftPower[i] = i + 1
      rightPower[i] = size - i
      reference += leftPower[i] + rightPower[i]
      const l = db * (at(a, i * binHz) - peak), r = db * (at(b, i * binHz) - peak)
      equalized += leftPower[i] * Math.exp(2 * l) + rightPower[i] * Math.exp(2 * r)
    }
    const power = { leftPower, rightPower, reference, binHz }
    const trim = 10 * Math.log10(reference / equalized)
    expect(musicTrimDb(power, a, b)).toBe(trim)
    const filter = new MusicFilter(power)
    expect(filter.impulse(a, new Float32Array(size), { curve: b, out: new Float32Array(size) })).toBe(trim)
  }
})

test('without a passage, every window uses the full-song reference for EQ', () => {
  const sourceRate = 44100
  const left = Float32Array.from({ length: sourceRate * 4 }, (_, i) =>
    i < sourceRate * 2 ? 0.025 * Math.sin(tau * 375 * i / sourceRate) : 0.45 * Math.sin(tau * 6000 * i / sourceRate))
  const right = left.map((x, i) => i < sourceRate * 2 ? -2 * x : -0.5 * x)
  const a = flat().map((_, i) => hz(i) < 1000 ? 8 : -6)
  const b = flat().map((_, i) => hz(i) < 1000 ? 2 : 4)
  for (const channels of [[left], [left, right]]) {
    const recording = { sampleRate: sourceRate, length: left.length, numberOfChannels: channels.length,
      getChannelData: (i: number) => channels[i], power: measureSpectrum(rate, sourceRate, left, channels[1]) }
    function levels(eq: MusicFilter) {
      const l = new Float32Array(eq.size), r = new Float32Array(eq.size)
      eq.impulse(a, l, { curve: b, out: r })
      return [response(l, 375), response(r, 6000)]
    }
    const song = levels(new MusicFilter(recording.power))
    let clip = musicWindow(recording, 0, 1)
    for (const [start, end] of [[0, 1], [0, 3], [2, 3], [2, 4], [0, 4], [0, 1]]) {
      clip = musicWindow(recording, start, end, clip)
      const actual = levels(clip.eq)
      expect(actual[0]).toBeCloseTo(song[0], 5)
      expect(actual[1]).toBeCloseTo(song[1], 5)
    }
  }
})

test('reusing a verse spectrum keeps the same match across windows without turning up the verse', () => {
  const verse = 3 * 16384
  const samples = Float32Array.from({ length: 3 * verse }, (_, i) =>
    i < verse ? 0.04 * Math.sin(tau * 187.5 * i / rate) : 0.6 * Math.sin(tau * 6000 * i / rate))
  const recording = { sampleRate: rate, length: samples.length, numberOfChannels: 1,
    getChannelData: () => samples, power: measureSpectrum(rate, rate, samples) }
  const passage = measureSpectrum(rate, rate, samples.subarray(0, verse))
  let clip = musicWindow(recording, 0, verse / rate)
  const impulse = new Float32Array(clip.eq.size)
  clip.eq.impulse(flat(), impulse)
  const master = response(impulse, 187.5)
  for (const [start, end] of [[0, 1], [0, 2], [1, 3], [0, 3]]) {
    clip = musicWindow(recording, start * verse / rate, end * verse / rate, clip)
    for (const tilt of [-6, -2, 0, 2, 6]) {
      const curve = flat().map((_, i) => hz(i) < 1000 ? tilt : -tilt)
      clip.eq.impulse(curve, impulse, undefined, passage)
      expect(response(impulse, 187.5)).toBeCloseTo(master, 2)
      expect(response(impulse, 6000)).toBeCloseTo(master - 2 * tilt, 2)
    }
  }
})

test('matching a quiet bass loop instead of the treble-heavy song changes only EQ trim', () => {
  const song = Float32Array.from({ length: 3 * 16384 }, (_, i) => i < 16384
    ? 0.02 * Math.sin(tau * 375 * i / rate) : 0.6 * Math.sin(tau * 6000 * i / rate))
  const power = measureSpectrum(rate, rate, song)
  const filter = new MusicFilter(power), impulse = new Float32Array(filter.size)
  filter.impulse(flat(), impulse)
  const master = response(impulse, 375)
  const shelf = flat().map((_, i) => hz(i) < 1000 ? -6 : 6)
  const full = filter.impulse(shelf, impulse)
  expect(full).toBeLessThan(0.01)
  expect(response(impulse, 375)).toBeCloseTo(master - 12 + full, 4)

  // The same mono passage at two levels must retain its original dynamics.
  for (const energy of [0.0001, 0.1]) {
    const mono = flat()
    mono[Math.round(index(375))] = energy
    const loop = { leftPower: mono, rightPower: mono, reference: 2 * energy }
    const trim = filter.impulse(shelf, impulse, undefined, loop)
    expect(trim).toBeCloseTo(12, 6)
    expect(response(impulse, 375)).toBeCloseTo(master, 4)
    expect(response(impulse, 6000)).toBeCloseTo(master + 12, 4)
  }
})

function testTone(frequency: number) {
  return Float32Array.from({ length: 16384 }, (_, i) => 0.25 * Math.sin(tau * frequency * i / rate))
}

test('a running convolver and a fresh start deliver the same band levels after changing matching mode', () => {
  const low = 375, vocal = 6000
  const signal = testTone(vocal).map((sample, i) => sample + 0.05 * Math.sin(tau * low * i / rate))
  const power = measureSpectrum(rate, rate, signal), eq = new MusicFilter(power)
  const a = { curve: flat() }, b = { curve: flat().map((_, i) => hz(i) > 300 && hz(i) < 450 ? -10 : -12) }
  const original = new Float32Array(eq.size), rebuilt = new Float32Array(eq.size)
  const baked = eq.impulse(b.curve, original)
  for (const mode of ['full', 'adaptive', 'off', 'manual'] as const) {
    const manualDb = mode === 'manual' ? -2.5 : 0
    const match = matchLoop(power, { mode, center: a, a, b, manualDb })
    const trim = playbackTrim(match, b.curve)
    const fresh = eq.impulse(b.curve, rebuilt, undefined, mode === 'off' || mode === 'manual' ? null : power)
    const adjustment = playbackTrim(match, b.curve, undefined, fresh) - fresh
    for (const f of [low, vocal]) {
      expect(response(original, f) + trim - baked).toBeCloseTo(response(rebuilt, f) + adjustment, 5)
    }
    const dry = new Float32Array(eq.size)
    eq.impulse(a.curve, dry)
    const change = response(rebuilt, vocal) + adjustment - response(dry, vocal) - playbackTrim(match, a.curve)
    if (mode === 'full') expect(change).toBeLessThan(-0.02)
    else expect(change).toBeCloseTo(manualDb, 4)
    expect(response(rebuilt, low) - response(rebuilt, vocal)).toBeCloseTo(2, 4)
  }
})

test('retuning both stereo impulses by the trim difference reproduces a rebuild for the loop', () => {
  const power = measureSpectrum(rate, rate, testTone(6000), testTone(375))
  const filter = new MusicFilter(power)
  const a = flat().map((_, i) => hz(i) < 1000 ? -3 : 9)
  const b = flat().map((_, i) => hz(i) < 1000 ? -9 : 3)
  const left = new Float32Array(filter.size), right = new Float32Array(filter.size)
  const initial = filter.impulse(a, left, { curve: b, out: right })
  expect(initial).toBeCloseTo(musicTrimDb(power, a, b), 6)

  const leftPower = flat(), rightPower = flat()
  leftPower[Math.round(index(375))] = 4
  rightPower[Math.round(index(6000))] = 1
  const loop = { leftPower, rightPower, reference: 5 }
  const target = musicTrimDb(loop, a, b)
  expect(target).toBeCloseTo(10 * Math.log10(5 / (4 * 10 ** (-12 / 10) + 10 ** (-6 / 10))), 6)
  const gain = 10 ** ((target - initial) / 20)
  const l = new Float32Array(filter.size), r = new Float32Array(filter.size)
  expect(filter.impulse(a, l, { curve: b, out: r }, loop)).toBeCloseTo(target, 6)
  let error = 0
  for (let i = 0; i < filter.size; i++) {
    error = Math.max(error, Math.abs(l[i] - gain * left[i]), Math.abs(r[i] - gain * right[i]))
  }
  expect(error).toBeLessThan(1e-7)
})

test('mixed bass and treble stay matched under the BS.1770 reference biquads', () => {
  // Independent 48 kHz coefficients, ITU-R BS.1770 Annex 1, tables 1 and 2.
  function kPower(f: number) {
    const w = tau * f / rate
    const p = (a: number, b: number, c: number) =>
      (a + b * Math.cos(w) + c * Math.cos(2 * w)) ** 2 + (b * Math.sin(w) + c * Math.sin(2 * w)) ** 2
    return p(1.53512485958697, -2.69169618940638, 1.19839281085285) / p(1, -1.69065929318241, 0.73248077421585)
      * p(1, -2, 1) / p(1, -1.99004745483398, 0.99007225036621)
  }
  const low = 93.75, high = 19968.75
  const source = Float32Array.from({ length: 4 * 16384 }, (_, i) =>
    0.2 * Math.sin(tau * low * i / rate) + 0.1 * Math.sin(tau * high * i / rate))
  const power = measureSpectrum(rate, rate, source)
  const reference = (0.2 ** 2 * kPower(low) + 0.1 ** 2 * kPower(high)) / 2
  expect(Math.abs(10 * Math.log10(power.reference / reference))).toBeLessThan(0.01)
  const filter = new MusicFilter(power), impulse = new Float32Array(filter.size)
  filter.impulse(flat(), impulse)
  const original = response(impulse, high)
  const shelf = flat().map((_, i) => hz(i) < 250 ? 8 : -4)
  filter.impulse(shelf, impulse)
  const bass = 10 ** ((response(impulse, low) - original) / 10)
  const treble = 10 ** ((response(impulse, high) - original) / 10)
  const adjusted = (0.2 ** 2 * kPower(low) * bass + 0.1 ** 2 * kPower(high) * treble) / 2
  expect(Math.abs(10 * Math.log10(adjusted / reference))).toBeLessThan(0.01)
})

test('opposite-phase stereo stays level-matched while bass and narrow treble features survive', () => {
  const tone = 937.5
  const left = testTone(tone)
  const filter = new MusicFilter(measureSpectrum(rate, rate, left, left.map(x => -x)))
  const impulse = new Float32Array(filter.size)
  filter.impulse(flat(), impulse)
  const baseline = response(impulse, tone)
  const curve = flat().map((_, i) => {
    const f = hz(i)
    if (f < 120) return 7
    if (f > 700 && f < 1200) return 9
    return -12 * Math.exp(-(((f - 9375) / 100) ** 2))
  })
  filter.impulse(curve, impulse)
  const matched = response(impulse, tone)
  expect(matched).toBeCloseTo(baseline, 2)
  for (const f of [46.875, 9375, 9609.375]) {
    expect(response(impulse, f) - matched).toBeCloseTo(at(curve, f) - at(curve, tone), 2)
  }
})

test('stereo matching weighs each curve against the audio on its own side', () => {
  const low = 375, high = 6000
  const filter = new MusicFilter(measureSpectrum(rate, rate, testTone(low), testTone(high)))
  const left = new Float32Array(filter.size), right = new Float32Array(filter.size)
  filter.impulse(flat(), left)
  const baseline = response(left, low)
  // Large boosts only where the corresponding input has no energy.
  const a = flat().map((_, i) => hz(i) > 2000 ? 15 : -3)
  const b = flat().map((_, i) => hz(i) < 800 ? 9 : -3)
  filter.impulse(a, left, { curve: b, out: right })
  expect(response(left, low)).toBeCloseTo(baseline, 2)
  expect(response(right, high)).toBeCloseTo(baseline, 2)
  expect(response(left, high)).toBeCloseTo(baseline + 18, 2)
  expect(response(right, low)).toBeCloseTo(baseline + 12, 2)
  filter.impulse(flat(), left)
  expect(response(left, high)).toBeCloseTo(baseline, 4)
})

test('one common match keeps channel offsets on mono and unbalanced stereo sources', () => {
  const f = 937.5
  const source = Float32Array.from({ length: 16384 }, (_, i) => 0.3 * Math.sin(tau * f * i / rate))
  for (const ratio of [1, 0.25, 0]) {
    const filter = new MusicFilter(measureSpectrum(rate, rate, source, ratio === 1 ? undefined : source.map(x => -ratio * x)))
    const left = new Float32Array(filter.size), right = new Float32Array(filter.size)
    filter.impulse(flat(), left)
    const baseline = response(left, f)
    filter.impulse(flat().fill(-15), left, { curve: flat().fill(-3), out: right })
    const l = response(left, f), r = response(right, f)
    expect(r - l).toBeCloseTo(12, 4)
    const power = 10 ** ((l - baseline) / 10) + ratio ** 2 * 10 ** ((r - baseline) / 10)
    expect(power).toBeCloseTo(1 + ratio ** 2, 4)
  }
})

test('common preamp and large shelves on bass-heavy music do not bias loudness', () => {
  const bass = Float32Array.from({ length: 16384 }, (_, i) =>
    0.2 * Math.sin(tau * 187.5 * i / rate) + 0.15 * Math.sin(tau * 375 * i / rate))
  const treble = Float32Array.from(bass, (_, i) => 0.01 * Math.sin(tau * 3000 * i / rate))
  const filter = new MusicFilter(measureSpectrum(rate, rate, bass, treble))
  const impulse = new Float32Array(filter.size)
  filter.impulse(flat(), impulse)
  const baseline = response(impulse, 375)
  filter.impulse(flat().fill(-15), impulse)
  expect(response(impulse, 375)).toBeCloseTo(baseline, 4)
  for (const boost of [18, 24]) {
    const shelf = flat().map((_, i) => hz(i) < 800 ? boost : 0)
    filter.impulse(shelf, impulse)
    const low = response(impulse, 375)
    expect(Math.abs(low - baseline)).toBeLessThan(0.03)
    expect(low - response(impulse, 3000)).toBeCloseTo(boost, 2)
  }
})

test('silence and an extreme boost outside the signal band cannot cause runaway gain', () => {
  const extreme = flat().map((_, i) => hz(i) > 5000 ? 60 : 0)
  for (const signal of [new Float32Array(400), Float32Array.from({ length: 16384 },
    (_, i) => 0.001 * Math.sin(tau * 375 * i / rate))]) {
    const power = measureSpectrum(rate, rate, signal)
    const filter = new MusicFilter(power)
    const impulse = new Float32Array(filter.size)
    const trim = filter.impulse(extreme, impulse)
    expect(trim).toBe(power.reference ? 24 : 0)
    expect(musicTrimDb(power, extreme)).toBe(trim)
    const gain = response(impulse, 9000)
    expect(Number.isFinite(gain)).toBe(true)
    expect(gain).toBeLessThan(18)
  }
})

test('loop splice removes a hard cut without shifting the interior or shortening the period', () => {
  const source = Float32Array.from({ length: 4000 }, (_, i) => i / 4000 - 0.5)
  for (const [start, length] of [[0, 4000], [0, 2000], [1000, 2000]]) {
    const loop = new Float32Array(length)
    spliceLoop(source, start, loop, rate)
    expect(Math.abs(loop[0] - loop[length - 1])).toBeLessThan(0.001)
    expect(loop[length / 2]).toBe(source[start + length / 2])
  }
})
