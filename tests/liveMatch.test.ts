import { expect, test } from 'bun:test'
import { flat, hz } from '../src/grid'
import { matchLoop, playbackTrim, type Comparison } from '../src/loudness'
import { LiveSpectrum } from '../src/liveMatch'
import { LIVE_CLIP_SECONDS, LIVE_SILENCE_RMS, MIN_LIVE_CLIP_SECONDS, trimLiveClip } from '../src/liveRing'
import { measureSpectrum, MusicFilter, musicTrimDb } from '../src/playback-dsp'

const rate = 48000
const tau = 2 * Math.PI
const frameSize = 16384

function sineFrame(freqHz: number, amplitude = 0.25, phaseOffset = 0) {
  return Float32Array.from({ length: frameSize }, (_, i) =>
    amplitude * Math.sin(tau * freqHz * i / rate + phaseOffset))
}

test('LiveSpectrum prior produces finite musicTrimDb matching typical music and 0.5 headroom', () => {
  const meter = new LiveSpectrum(rate)
  const file = measureSpectrum(rate, rate, sineFrame(440))
  expect(meter.base.binHz).toBe(file.binHz)
  expect(meter.base.leftPower.length).toBe(file.leftPower.length)
  expect(meter.base.rightPower.length).toBe(file.rightPower.length)
  expect(meter.base.reference).toBeCloseTo(0.0144, 6)
  expect(meter.power.reference).toBeCloseTo(0.0144, 6)

  // MusicFilter master = min(0.5, 0.06 / sqrt(0.0144)) = 0.5
  const filter = new MusicFilter(meter.base)
  expect(filter.size).toBe(meter.size)
  const impulse = new Float32Array(filter.size)
  expect(filter.impulse(flat(), impulse)).toBeCloseTo(0, 6)
  let dc = 0
  for (let i = 0; i < impulse.length; i++) dc += impulse[i]
  expect(dc).toBeCloseTo(0.5, 4)

  const bassShelf = flat().map((_, i) => hz(i) < 140 ? 6 : 0)
  const trebleShelf = flat().map((_, i) => hz(i) > 4000 ? 6 : 0)
  const midBell = flat().map((_, i) => 4 * Math.exp(-(((Math.log2(hz(i) / 1000)) / 0.5) ** 2)))
  const midCut = flat().map((_, i) => -6 * Math.exp(-(((Math.log2(hz(i) / 2000)) / 0.4) ** 2)))

  expect(musicTrimDb(meter.power, flat())).toBeCloseTo(0, 6)
  for (const curve of [bassShelf, trebleShelf, midBell, midCut]) {
    const trim = musicTrimDb(meter.power, curve)
    expect(Number.isFinite(trim)).toBe(true)
    expect(trim).toBeGreaterThan(0)
    expect(trim).toBeLessThan(6)
  }
})

test('LiveSpectrum.push converges on 80 Hz bass vs 4 kHz treble so musicTrimDb matches accurately', () => {
  const meter = new LiveSpectrum(rate)
  const bassBoost = flat().map((_, i) => hz(i) < 250 ? 6 : 0)
  const trebleBoost = flat().map((_, i) => hz(i) > 1500 ? 6 : 0)

  // Early match within the first 2 seconds (10 frames at 0.2s)
  for (let i = 0; i < 10; i++) {
    const frame = sineFrame(80, 0.25, i * 0.7)
    const res = meter.push(frame, frame, 0.2)
    expect(res.updated).toBe(true)
    expect(res.rms).toBeGreaterThan(0.15)
  }
  expect(musicTrimDb(meter.power, bassBoost)).toBeLessThan(0.6)
  expect(musicTrimDb(meter.power, trebleBoost)).toBeGreaterThan(5.0)

  // Steady convergence on 80 Hz bass
  for (let i = 0; i < 30; i++) {
    const frame = sineFrame(80, 0.25, i * 0.7)
    meter.push(frame, frame, 0.2)
  }
  expect(musicTrimDb(meter.power, bassBoost)).toBeLessThan(0.2)
  expect(musicTrimDb(meter.power, trebleBoost)).toBeGreaterThan(5.8)

  // Reset restores prior cleanly
  const priorBassTrim = musicTrimDb(meter.base, bassBoost)
  meter.reset()
  expect(musicTrimDb(meter.power, bassBoost)).toBeCloseTo(priorBassTrim, 6)

  // Converge on 4 kHz treble
  for (let i = 0; i < 40; i++) {
    const frame = sineFrame(4000, 0.25, i * 0.7)
    meter.push(frame, frame, 0.2)
  }
  expect(musicTrimDb(meter.power, trebleBoost)).toBeLessThan(0.2)
  expect(musicTrimDb(meter.power, bassBoost)).toBeGreaterThan(5.8)
})

test('silence gating ignores frames below 0.0018 RMS without corrupting or zeroing power', () => {
  const meter = new LiveSpectrum(rate)
  const trebleBoost = flat().map((_, i) => hz(i) > 1500 ? 6 : 0)

  for (let i = 0; i < 30; i++) {
    const frame = sineFrame(80, 0.25, i * 0.3)
    meter.push(frame, frame, 0.2)
  }
  const refBefore = meter.power.reference
  const trimBefore = musicTrimDb(meter.power, trebleBoost)
  const leftBefore = new Float64Array(meter.power.leftPower)
  const rightBefore = new Float64Array(meter.power.rightPower)

  const zeros = new Float32Array(frameSize)
  const nearSilence = sineFrame(4000, 0.001) // rms ~= 0.000707 < 0.0018
  for (let i = 0; i < 50; i++) {
    const z = meter.push(zeros, zeros, 0.2)
    expect(z.updated).toBe(false)
    expect(z.rms).toBe(0)

    const q = meter.push(nearSilence, nearSilence, 0.2)
    expect(q.updated).toBe(false)
    expect(q.rms).toBeLessThan(LIVE_SILENCE_RMS)
  }

  expect(meter.power.reference).toBe(refBefore)
  expect(musicTrimDb(meter.power, trebleBoost)).toBe(trimBefore)
  expect(meter.power.leftPower).toEqual(leftBefore)
  expect(meter.power.rightPower).toEqual(rightBefore)
})

test('stereo L/R channels stay independent when L has bass and R has treble', () => {
  const meter = new LiveSpectrum(rate)
  for (let i = 0; i < 40; i++) {
    const left = sineFrame(80, 0.25, i * 0.4)
    const right = sineFrame(4000, 0.25, i * 0.9)
    const res = meter.push(left, right, 0.2)
    expect(res.updated).toBe(true)
  }

  const { leftPower, rightPower } = meter.power
  let leftLow = 0, leftHigh = 0, rightLow = 0, rightHigh = 0
  for (let i = 0; i < leftPower.length; i++) {
    const f = hz(i)
    if (f < 250) { leftLow += leftPower[i]; rightLow += rightPower[i] }
    else if (f > 1500) { leftHigh += leftPower[i]; rightHigh += rightPower[i] }
  }
  expect(leftLow).toBeGreaterThan(leftHigh * 20)
  expect(rightHigh).toBeGreaterThan(rightLow * 20)

  // Boosting only where each channel has no energy requires ~12 dB trim to preserve loudness
  const leftTreble = flat().map((_, i) => hz(i) > 1500 ? 12 : 0)
  const rightBass = flat().map((_, i) => hz(i) < 250 ? 12 : 0)
  expect(musicTrimDb(meter.power, leftTreble, rightBass)).toBeGreaterThan(10.5)

  // Boosting where each channel has its energy requires ~0 dB trim
  const leftBass = flat().map((_, i) => hz(i) < 250 ? 12 : 0)
  const rightTreble = flat().map((_, i) => hz(i) > 1500 ? 12 : 0)
  expect(musicTrimDb(meter.power, leftBass, rightTreble)).toBeLessThan(0.5)
})

test('live trims agree with the captured passage through quiet fills and beat-synchronous attacks', () => {
  const meter = new LiveSpectrum(rate)
  const hop = Math.round(rate * meter.intervalMs / 1000)
  const song = Float32Array.from({ length: 20 * hop }, (_, i) => {
    const t = i / rate
    // A kick in the first 80 ms of every other tick would always fall
    // between 4096-sample snapshots. The quiet treble continues throughout.
    const kick = Math.max(0, 1 - (i % (2 * hop)) / (0.08 * rate))
    return 0.45 * kick * Math.sin(tau * 75 * t) + 0.018 * Math.sin(tau * 6000 * t)
  })
  const file = measureSpectrum(rate, rate, song)
  const input = new Float32Array(meter.size + song.length)
  input.set(song, meter.size)
  let last = 0
  for (let i = 1; i <= 20; i++) {
    const end = i * hop + (i % 2 ? 128 : 0)
    meter.push(input.subarray(end, end + meter.size), undefined, (end - last) / rate)
    last = end
  }
  for (const curve of [flat().map((_, i) => hz(i) < 200 ? 9 : 0), flat().map((_, i) => hz(i) > 4000 ? 9 : 0)]) {
    expect(Math.abs(musicTrimDb(meter.power, curve) - musicTrimDb(file, curve))).toBeLessThan(0.1)
  }
})

test('old music ages out during silence without rewriting a playing comparison', () => {
  const meter = new LiveSpectrum(rate)
  const bass = flat().map((_, i) => hz(i) < 200 ? 8 : 0)
  meter.push(sineFrame(80))
  const playing = meter.power
  // A suspended context hasn't delivered any new PCM.
  meter.push(sineFrame(4000), undefined, 0)
  expect(meter.power).toBe(playing)
  const silence = new Float32Array(meter.size)
  meter.push(silence, silence, LIVE_CLIP_SECONDS)
  expect(meter.power).toBe(playing)
  meter.push(sineFrame(4000, 0.01))
  expect(musicTrimDb(meter.power, bass)).toBeGreaterThan(7.9)
  expect(musicTrimDb(playing, bass)).toBeLessThan(0.1)
})

test('matchLoop keeps the active side steady while updating the alternate EQ trim', () => {
  const meter = new LiveSpectrum(rate)
  const activeCurve = flat().map((_, i) => hz(i) < 250 ? 6 : 0)
  const alternateCurve = flat().map((_, i) => hz(i) > 1500 ? 6 : 0)
  const a = { curve: activeCurve }, b = { curve: alternateCurve }
  const comparison: Comparison = { mode: 'full', center: a, a, b }

  const initialMatch = matchLoop(meter.power, comparison)
  const activeTrimInitial = playbackTrim(initialMatch, activeCurve)
  const altTrimInitial = playbackTrim(initialMatch, alternateCurve)

  // Feed 80 Hz bass so the live spectrum shifts strongly away from the pink-noise prior
  for (let i = 0; i < 40; i++) {
    const frame = sineFrame(80, 0.25, i * 0.5)
    meter.push(frame, frame, 0.2)
  }

  const updatedMatch = matchLoop(meter.power, comparison, {
    match: initialMatch,
    active: { curve: activeCurve, trimDb: activeTrimInitial },
  })
  expect(updatedMatch).not.toBe(initialMatch)

  const activeTrimAfter = playbackTrim(updatedMatch, activeCurve)
  const altTrimAfter = playbackTrim(updatedMatch, alternateCurve)

  // Active side stays steady while alternate shifts upward to match the bass-heavy signal
  expect(activeTrimAfter).toBeCloseTo(activeTrimInitial, 6)
  expect(altTrimAfter - activeTrimAfter).toBeGreaterThan(5.5)
  expect(altTrimAfter).toBeGreaterThan(altTrimInitial + 2)

  // A new comparison resets offsetDb to 0
  const nextComparison = { ...comparison }
  const resetMatch = matchLoop(meter.power, nextComparison, {
    match: updatedMatch,
    active: { curve: activeCurve, trimDb: activeTrimAfter },
  })
  expect(resetMatch.offsetDb).toBe(0)
})

test('live rematching follows a dominant note only in Adaptive, keeping Off and Manual stable', () => {
  const meter = new LiveSpectrum(rate)
  const a = { curve: flat() }, b = { curve: flat().map((_, i) => hz(i) > 60 && hz(i) < 110 ? 2 : 0) }
  const adaptive: Comparison = { mode: 'adaptive', center: a, a, b }
  const off: Comparison = { ...adaptive, mode: 'off' }
  const manual: Comparison = { ...adaptive, mode: 'manual', manualDb: 3 }
  const first = [adaptive, off, manual].map(comparison => {
    const match = matchLoop(meter.power, comparison)
    return { match, active: { curve: b.curve, trimDb: playbackTrim(match, b.curve) }, dry: playbackTrim(match, a.curve) }
  })
  const frame = sineFrame(80)
  for (let n = 0; n < 40; n++) meter.push(frame, frame)
  for (const old of first) {
    const comparison = old.match.comparison
    const next = matchLoop(meter.power, comparison, old)
    expect(playbackTrim(next, b.curve)).toBeCloseTo(old.active.trimDb, 8)
    const shift = playbackTrim(next, a.curve) - old.dry
    if (comparison.mode === 'adaptive') expect(shift).toBeGreaterThan(1.5)
    else expect(shift).toBeCloseTo(0, 8)
  }
})

test('trimLiveClip drops leading and trailing dead silence while preserving attack and release margins', () => {
  const sr = 1000
  const total = 6 * sr
  const left = new Float32Array(total)
  const right = new Float32Array(total)
  // 2s silence, 2s tone on right channel only, 2s silence
  for (let i = 2 * sr; i < 4 * sr; i++) right[i] = 0.2 * Math.sin(tau * 100 * i / sr)

  const trimmed = trimLiveClip(left, right, sr)
  expect(trimmed).not.toBeNull()
  expect(trimmed!.sampleRate).toBe(sr)
  // 2.0s active + 0.15s pad on each side = 2.3s
  expect(trimmed!.left.length).toBeCloseTo(2.3 * sr, -1)
  expect(trimmed!.right.length).toBe(trimmed!.left.length)
  // Tone preserved intact in the middle of the trimmed slice
  let peak = 0
  for (let i = 0; i < trimmed!.right.length; i++) peak = Math.max(peak, Math.abs(trimmed!.right[i]))
  expect(peak).toBeGreaterThan(0.18)
})

test('trimLiveClip rejects silence and clips shorter than the minimum usable loop duration', () => {
  const sr = 1000
  const silent = new Float32Array(5 * sr)
  expect(trimLiveClip(silent, silent, sr)).toBeNull()

  const tooShort = new Float32Array(3 * sr)
  // Only 0.5s of audio (+ 0.3s padding = 0.8s < 1.5s)
  for (let i = sr; i < Math.round(1.5 * sr); i++) tooShort[i] = 0.2
  expect(trimLiveClip(tooShort, tooShort, sr)).toBeNull()

  // Continuous 2s audio passes cleanly at full length
  const continuous = new Float32Array(Math.ceil((MIN_LIVE_CLIP_SECONDS + 0.5) * sr)).fill(0.15)
  const ok = trimLiveClip(continuous, continuous, sr)
  expect(ok).not.toBeNull()
  expect(ok!.left.length).toBe(continuous.length)
})
