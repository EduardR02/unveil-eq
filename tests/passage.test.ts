import { expect, test } from 'bun:test'
import { flat, hz } from '../src/grid'
import { widen } from '../src/inference'
import { balanceSeconds, balanceSelector, buildPassages, passagePower, reviewSelector } from '../src/passage'
import { measureSpectrum, musicTrimDb, type LoopPower } from '../src/playback-dsp'

const rate = 8000
const tau = 2 * Math.PI
const bass = flat().map((_, i) => hz(i) < 500 ? 6 : 0)

function trebleShare({ leftPower, rightPower, reference }: LoopPower) {
  let treble = 0, total = 0
  for (let i = 0; i < leftPower.length; i++) {
    const power = leftPower[i] + rightPower[i]
    total += power
    if (hz(i) > 1000) treble += power
  }
  expect(total / reference).toBeCloseTo(1, 10)
  return treble / reference
}

test('cuts at a quiet verse exclude the loud attacks outside both edges without normalizing the verse', () => {
  const song = Float32Array.from({ length: 12 * rate }, (_, i) => i >= 4 * rate && i < 8 * rate
    ? 0.0025 * Math.sin(tau * 125 * i / rate) : 0.5 * Math.sin(tau * 2000 * i / rate))
  const index = buildPassages(rate, song)
  const verse = passagePower(index, 4, 8), chorus = passagePower(index, 0, 3)
  expect(verse.reference).toBeLessThan(chorus.reference / 10000)
  expect(verse.reference).toBeGreaterThan(1e-6)
  expect(musicTrimDb(verse, bass)).toBeLessThan(0.5)
  expect(musicTrimDb(chorus, bass)).toBeGreaterThan(5.9)
  // Deliberately keeping a second of the chorus must count its real energy.
  expect(musicTrimDb(passagePower(index, 4, 9), bass)).toBeGreaterThan(5.5)
})

test('short or spectrally sparse cuts borrow progressively less of the neighboring music', () => {
  const song = Float32Array.from({ length: 31 * rate }, (_, i) => {
    const t = i / rate
    const low = (t >= 2 && t < 3) || (t >= 7 && t < 13) || (t >= 17 && t < 29)
    return low ? 0.005 * Math.sin(tau * 125 * t) : 0.5 * Math.sin(tau * 2000 * t)
  })
  const index = buildPassages(rate, song)
  const short = trebleShare(passagePower(index, 2, 3))
  const phrase = trebleShare(passagePower(index, 7, 13))
  const long = trebleShare(passagePower(index, 17, 29))
  expect(short).toBeGreaterThan(0.12)
  expect(short).toBeLessThan(0.4)
  expect(phrase).toBeLessThan(short / 2)
  expect(phrase).toBeGreaterThan(long)
  expect(long).toBeGreaterThan(0.01)
})

test('a deep bass note on one ear and a tone above the EQ grid on the other retain their K-weighted balance', () => {
  const hzRate = 48000
  const left = Float32Array.from({ length: hzRate * 2 }, (_, i) => 0.3 * Math.sin(tau * 46.875 * i / hzRate))
  const right = left.map((_, i) => 0.1 * Math.sin(tau * 22500 * i / hzRate))
  const selected = passagePower(buildPassages(hzRate, left, right), -1, 3)
  const expected = measureSpectrum(hzRate, hzRate, left, right)
  expect(Math.abs(10 * Math.log10(selected.reference / expected.reference))).toBeLessThan(0.1)
  const high = flat().map((_, i) => hz(i) > 18000 ? -6 : 6)
  expect(musicTrimDb(selected, bass, high)).toBeCloseTo(musicTrimDb(expected, bass, high), 1)
})

test('mono plays on both ears and opposite-phase stereo keeps its level difference', () => {
  const song = Float32Array.from({ length: 5 * rate }, (_, i) => Math.sin(tau * 375 * i / rate))
  for (const ratio of [1, 0.5, 0]) {
    const right = ratio === 1 ? undefined : song.map(x => -ratio * x)
    const selected = passagePower(buildPassages(rate, song, right), 1.1, 2.3)
    const trim = musicTrimDb(selected, flat().fill(-12), flat())
    const expected = 10 * Math.log10((1 + ratio ** 2) / (10 ** -1.2 + ratio ** 2))
    expect(trim).toBeCloseTo(expected, 6)
  }
})

test('silence borrows only nearby music, and a recording shorter than a transform retains both edges', () => {
  const song = new Float32Array(10 * rate)
  for (let i = rate * 2; i < rate * 3; i++) song[i] = Math.sin(tau * 2000 * i / rate)
  const index = buildPassages(rate, song)
  expect(trebleShare(passagePower(index, 0, 1))).toBeGreaterThan(0.99)
  const silence = passagePower(index, 7, 10)
  expect(silence.reference).toBe(0)
  expect(musicTrimDb(silence, bass)).toBe(0)
  const first = new Float32Array(13), last = new Float32Array(13)
  first[0] = 1; last[12] = 1
  const tiny = passagePower(buildPassages(rate, first, last), 0, 1)
  expect(tiny.reference).toBeGreaterThan(0)
  expect(musicTrimDb(tiny, flat(), flat().fill(-6))).toBeCloseTo(10 * Math.log10(2 / (1 + 10 ** -0.6)), 6)
})

test('Balance plays the revealing phrase but never borrows it for a pinned note or gap', () => {
  const song = Float32Array.from({ length: 19 * rate }, (_, i) =>
    i < 6 * rate ? 0.2 * Math.sin(tau * 125 * i / rate) : i < 12 * rate ? 0 :
      0.1 * (Math.sin(tau * 125 * i / rate) + Math.sin(tau * 2000 * i / rate)))
  const review = reviewSelector(buildPassages(rate, song))
  const direction = Array.from(bass)
  const pair = { center: { curve: flat() }, a: { curve: bass.map(x => -x) }, b: { curve: bass } }
  const fallback = () => ({ start: 0, end: 6 })
  const auto = balanceSelector(review, direction, pair, null, 19, fallback)
  expect(auto.loop.end).toBeGreaterThan(12)
  expect(auto.support(direction)).toBeGreaterThan(0.9)
  expect(auto.support(direction.map(x => 3 - x))).toBeCloseTo(auto.support(direction), 10)
  expect(auto.support(direction.map(() => 4))).toBe(0)
  for (const start of [0, 6]) {
    const pin = { start, end: start + 6 }
    const selected = balanceSelector(review, direction, pair, pin, 19, fallback)
    expect(selected.loop).toEqual(pin)
    expect(selected.support(direction)).toBe(0)
    expect(selected.support(direction.map(x => -x))).toBe(0)
  }
  // With the audible endpoints collapsed, fall back to lively music.
  // This doesn't make a different candidate inaudible too.
  const limited = balanceSelector(review, direction, { ...pair, b: pair.a }, null, 19, fallback)
  expect(limited.loop).toEqual(fallback())
  expect(limited.support(direction)).toBe(0)
  expect(limited.support([...direction])).toBe(0)
  expect(limited.support(direction.map(x => -x))).toBeGreaterThan(0.9)
})

// Two notes with a weak or strong upper one, by the second.
const notes = (seconds: number, high: (t: number) => number, low: (t: number) => number = () => 0.1) =>
  Float32Array.from({ length: seconds * rate }, (_, i) =>
    low(i / rate) * Math.sin(tau * 125 * i / rate) + high(i / rate) * Math.sin(tau * 2000 * i / rate))
const flatPair = { center: { curve: flat() }, a: { curve: bass.map(x => -x) }, b: { curve: bass } }
const unused = () => { throw Error('A revealing passage needs no fallback') }

test('Balance loops 16 seconds around the revealing phrase, or the whole of a shorter song, scored as played', () => {
  const direction = Array.from(bass)
  // Bass alone dilutes the rest of the loop.
  for (const at of [0, 23, 54]) {
    const song = notes(60, t => t >= at && t < at + 6 ? 0.06 : 0)
    const review = reviewSelector(buildPassages(rate, song))
    const { loop, support } = balanceSelector(review, direction, flatPair, null, 60, unused)
    expect(loop.end - loop.start).toBeCloseTo(balanceSeconds, 6)
    expect(loop.start).toBeGreaterThanOrEqual(0)
    expect(loop.end).toBeLessThanOrEqual(60)
    expect(loop.start).toBeLessThan(at + 0.5)
    expect(loop.end).toBeGreaterThan(at + 5.5)
    const phrase = review(bass, flat())!, played = review(bass, flat(), loop)!
    expect(phrase.end - phrase.start).toBeCloseTo(6, 6)
    expect(played.coverage).toBeLessThan(phrase.coverage)
    expect(support(direction)).toBeCloseTo(played.coverage ** 2 / (played.coverage ** 2 + 0.25), 10)
  }
  for (const seconds of [4, 10, 15.5, 16]) {
    const { loop, support } = balanceSelector(reviewSelector(buildPassages(rate, notes(seconds, () => 0.1))), direction, flatPair, null, seconds, unused)
    expect(loop).toEqual({ start: 0, end: seconds })
    expect(support(direction)).toBeGreaterThan(0.9)
  }
})

test('Balance keeps the previous passage while it is about as revealing, and leaves a dull or silent one', () => {
  const direction = Array.from(bass)
  const select = (song: Float32Array<ArrayBuffer>, previous?: { start: number; end: number }) =>
    balanceSelector(reviewSelector(buildPassages(rate, song)), direction, flatPair, null, song.length / rate, unused, previous)
  // Slightly better balanced after 0:40, but not enough to move.
  const steady = notes(80, t => t < 40 ? 0.014 : 0.06)
  const best = select(steady), previous = { start: 7, end: 23 }
  expect(best.loop.start).toBeGreaterThan(35)
  const kept = select(steady, previous)
  expect(kept.loop).toBe(previous)
  expect(kept.support(direction)).toBeLessThan(best.support(direction))
  // Asking again, as after a render, can't start a chain of moves.
  expect(select(steady, best.loop).loop).toBe(best.loop)
  // Other candidates are judged where they'd play: here again.
  expect(kept.support(direction.map(x => 2 * x))).toBeLessThan(best.support(direction.map(x => 2 * x)))
  for (const song of [notes(80, t => t < 40 ? 0.004 : 0.06), notes(80, t => t < 40 ? 0 : 0.06, t => t < 40 ? 0 : 0.1)]) {
    const moved = select(song, previous)
    expect(moved.loop.start).toBeGreaterThan(34)
    expect(moved.support(direction)).toBeGreaterThan(0.9)
  }
  // Nothing in the song tells: no reason to move.
  const dull = select(notes(80, () => 0), previous)
  expect(dull.loop).toBe(previous)
  expect(dull.support(direction)).toBe(0)
})

test('Stronger contrast records the rendered span on the played loop, not a better passage for the original axis', () => {
  // Simulate a clipped upper band. Only the opening bass and midrange
  // duet reveals the widened comparison as played.
  const song = notes(48, () => 0.1, t => t < 24 ? 0.1 : 0)
  for (let i = 24 * rate; i < song.length; i++) song[i] += 0.1 * Math.sin(tau * 3000 * i / rate)
  const review = reviewSelector(buildPassages(rate, song))
  const original = Array.from(bass, (x, i) => hz(i) > 2500 ? 4 : x / 12)
  const wider = widen(original)
  const rendered = flat().map((_, i) => hz(i) > 2500 ? 0 : wider[i])
  const pair = { center: { curve: flat() }, a: { curve: rendered.map(x => -x) }, b: { curve: rendered } }
  const { loop, support } = balanceSelector(review, wider, pair, null, 48, unused)
  expect(loop.start).toBeLessThan(24)
  const played = review(rendered, flat(), loop)!
  expect(support()).toBeCloseTo(played.coverage ** 2 / (played.coverage ** 2 + 0.25), 10)
  expect(support(original)).toBeGreaterThan(0.9)
  expect(support()).toBeLessThan(0.4)
})

test('Balance measures the stable center mix in each ear before removing common gain', () => {
  const left = Float32Array.from({ length: 3 * rate }, (_, i) => 0.1 * Math.sin(tau * 125 * i / rate))
  const right = left.map((_, i) => 0.1 * Math.sin(tau * 2000 * i / rate))
  const review = reviewSelector(buildPassages(rate, left, right))
  const direction = Array.from(bass)
  const support = (l: number, r: number) => {
    const center = { curve: flat().fill(l), right: flat().fill(r) }
    const a = { curve: bass.map(x => l - x), right: bass.map(x => r - x) }
    const b = { curve: bass.map(x => l + x), right: bass.map(x => r + x) }
    return balanceSelector(review, direction, { center, a, b }, null, 3,
      () => ({ start: 0, end: 3 })).support(direction)
  }
  expect(support(0, 0)).toBeGreaterThan(0.9)
  expect(support(9, 9)).toBeCloseTo(support(0, 0), 10)
  expect(support(-24, 12)).toBeLessThan(0.1)
})

test('a long recording still indexes its tail and does not smear the opening into a silent middle', () => {
  const sampleRate = 4000, duration = 512
  const song = new Float32Array(duration * sampleRate)
  for (let i = 0; i < 4 * sampleRate; i++) {
    song[i] = Math.sin(tau * 125 * i / sampleRate)
    song[song.length - 1 - i] = Math.sin(tau * 1500 * i / sampleRate)
  }
  const index = buildPassages(sampleRate, song)
  expect(trebleShare(passagePower(index, 0, 2))).toBeLessThan(0.01)
  expect(passagePower(index, 250, 260).reference).toBe(0)
  expect(trebleShare(passagePower(index, duration - 2, duration))).toBeGreaterThan(0.99)
})
