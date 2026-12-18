import { expect, test } from 'bun:test'
import { flat, hz } from '../src/grid'
import { buildPassages, reviewSelector } from '../src/passage'

const rate = 8000
const band = (center: number) => flat().map((_, i) => Math.abs(Math.log2(hz(i) / center)) < 0.125 ? 3 : 0)
const tone = (frequency: number, i: number) => Math.sin(2 * Math.PI * frequency * i / rate)

test('review finds a sustained phrase rather than an isolated hit and repeats it in either direction', () => {
  const song = Float32Array.from({ length: 20 * rate }, (_, i) => {
    const t = i / rate
    return 0.2 * tone(125, i) + (t >= 13 ? 0.1 : t >= 3 && t < 3.2 ? 0.8 : 0) * tone(2000, i)
  })
  const review = reviewSelector(buildPassages(rate, song, song.map(x => -x)))
  const high = band(2000), phrase = review(high)!
  expect(phrase.start).toBeGreaterThan(12.5)
  expect(phrase.end).toBeLessThanOrEqual(20)
  expect(phrase.coverage).toBeGreaterThan(0.7)
  expect(phrase.coverage).toBeLessThanOrEqual(1)
  expect(review(band(125))!.end).toBeLessThan(13)
  expect(review(high.map(x => -x / 2))).toEqual(phrase)
})

test('a pinned loop cannot borrow a nearby note or the automatic suggestion', () => {
  const song = Float32Array.from({ length: 12 * rate }, (_, i) =>
    i < rate * 4 ? 0.2 * tone(125, i) : i >= rate * 6 ? 0.2 * tone(2000, i) : 0)
  const review = reviewSelector(buildPassages(rate, song)), high = band(2000)
  expect(review(high)!.coverage).toBeGreaterThan(0.8)
  expect(review(high, { start: 0, end: 4 })).toBeNull()
  expect(review(high, { start: 4, end: 6 })).toBeNull()
  const pin = { start: 6.25, end: 8.75 }
  expect(review(high, pin)).toMatchObject(pin)
})

test('short captured music ranks stronger affected content on either channel and rejects irrelevant changes', () => {
  const left = Float32Array.from({ length: 2 * rate }, (_, i) => 0.3 * tone(375, i))
  const right = left.map((_, i) => 0.02 * tone(2000, i))
  const review = reviewSelector(buildPassages(rate, left, right))
  const voice = review(band(375))!, treble = review(band(2000))!
  expect(voice).toMatchObject({ start: 0, end: 2 })
  expect(voice.coverage).toBeGreaterThan(treble.coverage)
  expect(treble.coverage).toBeGreaterThan(0)
  expect(review(band(12000))).toBeNull()
  expect(review(flat().fill(2))).toBeNull()
  expect(review(flat())).toBeNull()
  expect(reviewSelector(buildPassages(rate, left.map(x => x * 1e-6)))(band(375))).toBeNull()
})
