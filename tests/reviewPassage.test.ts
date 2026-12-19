import { expect, test } from 'bun:test'
import { flat, hz } from '../src/grid'
import { buildPassages, reviewSelector } from '../src/passage'
import { kWeight } from '../src/playback-dsp'

const rate = 8000
const band = (center: number) => flat().map((_, i) => Math.abs(Math.log2(hz(i) / center)) < 0.125 ? 3 : 0)
const tone = (frequency: number, i: number) => Math.sin(2 * Math.PI * frequency * i / rate)

const weight = kWeight(rate)
const treble = flat().map((_, i) => hz(i) >= 1000 ? 3 : 0)
const dry = flat()

test('a shared loop supports two distinct edits, never a gain-shifted duplicate or two separate song sections', () => {
  const first = band(375), second = band(2000)
  const samples = Float32Array.from({ length: 23 * rate }, (_, i) => 0.1 * (
    tone(950, i) + (i < 6 * rate || i >= 16 * rate ? tone(375, i) : 0) + (i >= 13 * rate ? tone(2000, i) : 0)))
  const review = reviewSelector(buildPassages(rate, samples))
  expect(review(first, dry, null, first.map(x => 2 - x))).toBeNull()
  expect(review(first, dry, { start: 0, end: 6 }, second)).toBeNull()
  expect(review(first, dry, { start: 13, end: 16 }, second)).toBeNull()
  // The two early notes are separated by more than the six-second loop.
  expect(review(first, dry, null, second)!.end).toBeGreaterThan(16)
})
const bassLevel = 0.1 / Math.sqrt(weight(375)), highLevel = 0.1 / Math.sqrt(weight(2000))
const bassNote = (i: number) => bassLevel * tone(375, i)
const highNote = (i: number) => highLevel * tone(2000, i)

test('review finds sustained contrast rather than an isolated hit and repeats it in either direction', () => {
  const song = Float32Array.from({ length: 20 * rate }, (_, i) => {
    const t = i / rate
    return 0.2 * tone(125, i) + (t >= 13 ? 0.1 : t >= 3 && t < 3.2 ? 0.8 : 0) * tone(2000, i)
  })
  const review = reviewSelector(buildPassages(rate, song, song.map(x => -x)))
  const high = band(2000), phrase = review(high, dry)!
  expect(phrase.start).toBeGreaterThan(12.5)
  expect(phrase.end).toBeLessThanOrEqual(20)
  expect(phrase.coverage).toBeGreaterThan(1.2)
  expect(review(high.map(x => -x), dry)).toEqual(phrase)
})

test('a pinned loop cannot borrow a nearby note or the automatic suggestion', () => {
  const song = Float32Array.from({ length: 12 * rate }, (_, i) =>
    i < rate * 4 ? bassNote(i) : i >= rate * 6 ? bassNote(i) + highNote(i) : 0)
  const review = reviewSelector(buildPassages(rate, song))
  expect(review(treble, dry)!.coverage).toBeCloseTo(1.5, 2)
  expect(review(treble, dry, { start: 0, end: 4 })).toBeNull()
  expect(review(treble, dry, { start: 4, end: 6 })).toBeNull()
  expect(review(treble, dry, { start: 6, end: 6.9 })).toBeNull()
  const pin = { start: 6.25, end: 8.75 }
  expect(review(treble, dry, pin)).toMatchObject(pin)
})

test('one sustained pitch is not a timbre comparison, even on a steep EQ edge', () => {
  for (const frequency of [125, 999, 2000]) {
    const note = Float32Array.from({ length: 4 * rate }, (_, i) => 0.2 * tone(frequency, i))
    const review = reviewSelector(buildPassages(rate, note))
    expect(review(band(frequency), dry)).toBeNull()
    expect(review(treble, dry)).toBeNull()
  }
})

test('short stereo captures score the K-weighted residual in dB, not the affected power or peak change', () => {
  const left = Float32Array.from({ length: 2 * rate }, (_, i) => bassNote(i))
  const right = left.map((_, i) => highNote(i))
  const review = reviewSelector(buildPassages(rate, left, right))
  const phrase = review(treble, dry)!
  expect(phrase).toMatchObject({ start: 0, end: 2 })
  // Equal K-weighted powers: deviations of -1.5 and +1.5 dB.
  expect(phrase.coverage).toBeCloseTo(1.5, 2)
  expect(review(treble.map(x => 2 * x - 3), dry)!.coverage).toBeCloseTo(3, 2)
  // A 6.02 dB cut at the midpoint changes the power ratio to 4:1.
  const midpoint = treble.map(x => x ? -10 * Math.log10(4) : 0)
  expect(review(treble, midpoint)!.coverage).toBeCloseTo(1.2, 2)
  // A much quieter second component still gives the listener a reference.
  const faint = reviewSelector(buildPassages(rate, left, right.map(x => x / 10)))
  expect(faint(treble, dry)!.coverage).toBeCloseTo(3 * 0.1 / 1.01, 2)
  expect(review(band(12000), dry)).toBeNull()
  expect(review(flat().fill(2), midpoint)).toBeNull()
  expect(review(flat(), dry)).toBeNull()
})

test('the absolute midpoint can change which phrase reveals the same signed difference', () => {
  const song = Float32Array.from({ length: 14 * rate }, (_, i) =>
    bassNote(i) + (i < 7 * rate ? 1 : 0.25) * highNote(i))
  const review = reviewSelector(buildPassages(rate, song))
  const midpoint = treble.map(x => x ? 20 * Math.log10(4) : 0)
  expect(review(treble, dry)!.end).toBeLessThan(7.5)
  const boosted = review(treble, midpoint)!
  expect(boosted.start).toBeGreaterThan(6.5)
  expect(boosted.coverage).toBeCloseTo(1.5, 2)
  expect(review(treble.map(x => -x), midpoint)).toEqual(boosted)
})

test('common gain and recording level cancel, but silence and a lone attack are ineligible', () => {
  const song = Float32Array.from({ length: 4 * rate }, (_, i) => bassNote(i) + 0.5 * highNote(i))
  const review = reviewSelector(buildPassages(rate, song))
  const score = review(treble, dry)!.coverage
  expect(review(treble.map(x => x - 4), flat().fill(6))!.coverage).toBeCloseTo(score, 10)
  const quiet = reviewSelector(buildPassages(rate, song.map(x => x / 32)))
  expect(quiet(treble, dry)!.coverage).toBeCloseTo(score, 10)
  for (const clip of [new Float32Array(song.length), song.map(x => x * 1e-6),
    song.map((x, i) => i >= rate && i < 1.1 * rate ? x : 0), song.slice(0, rate / 2)]) {
    expect(reviewSelector(buildPassages(rate, clip))(treble, dry)).toBeNull()
  }
})
