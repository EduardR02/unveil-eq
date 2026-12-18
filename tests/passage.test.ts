import { expect, test } from 'bun:test'
import { flat, hz } from '../src/grid'
import { buildPassages, contrastStart, passagePower } from '../src/passage'
import { measureSpectrum, musicTrimDb, type LoopPower } from '../src/playback-dsp'

const rate = 8000
const tau = 2 * Math.PI
const bass = flat().map((_, i) => hz(i) < 500 ? 6 : 0)

test('auto clip finds sustained A/B contrast in either order, not a louder single note', () => {
  const song = Float32Array.from({ length: 32 * rate }, (_, i) => {
    const t = i / rate
    const low = (t < 16 ? 0.6 : 0.1) * Math.sin(tau * 125 * t)
    return low + (t >= 18 ? 0.04 : 0) * Math.sin(tau * 2000 * t)
  })
  const track = buildPassages(rate, song, song.map(x => -x))
  const dry = flat()
  const start = contrastStart(track, bass, dry)!
  expect(start).toBeGreaterThan(17)
  expect(start).toBeLessThanOrEqual(20)
  expect(contrastStart(track, dry, bass)).toBe(start)
  expect(contrastStart(track, dry, flat().fill(6))).toBeNull()
})

test('auto clip falls back when a single hit or silence cannot show tonal contrast', () => {
  const hit = Float32Array.from({ length: 18 * rate }, (_, i) => i >= rate && i < 1.1 * rate
    ? 0.2 * (Math.sin(tau * 125 * i / rate) + Math.sin(tau * 2000 * i / rate)) : 0)
  expect(contrastStart(buildPassages(rate, hit), bass, flat())).toBeNull()
  expect(contrastStart(buildPassages(rate, hit.fill(0)), bass, flat())).toBeNull()
})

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
