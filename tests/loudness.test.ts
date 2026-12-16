import { expect, test } from 'bun:test'
import { flat, hz, type Curve } from '../src/grid'
import { matchLoop, playbackTrim, type Match } from '../src/loudness'
import { musicTrimDb, type LoopPower } from '../src/playback-dsp'

// Two K-weighted bands, each on one channel. The chorus has more bass
// than the verse, irrespective of how loud the recording is mastered.
function section(bass: number): LoopPower {
  const leftPower = flat(), rightPower = flat()
  leftPower[192] = bass
  rightPower[672] = 1 - bass
  return { leftPower, rightPower, reference: 1 }
}
const chorus = section(0.75), verse = section(0.1)
const shelf = (db: number) => flat().map((_, i) => hz(i) < 200 ? db : 0)

function playing(match: Match, curve: Curve, right?: Curve) {
  return { match, active: { curve, right, trimDb: playbackTrim(match, musicTrimDb(match.power, curve, right)) } }
}

// Independently account for the peak removed when building each filter.
function level(match: Match, db: number, bass: number) {
  return playing(match, shelf(db)).active.trimDb + 10 * Math.log10(bass + (1 - bass) * 10 ** (-db / 10))
}

test('moving the loop holds the current blend while matching both ends and every intermediate position', () => {
  const question = {}, initial = matchLoop(chorus, question)
  const partial = playing(initial, shelf(4))
  const moved = matchLoop(verse, question, partial)
  expect(playing(moved, shelf(4)).active.trimDb).toBeCloseTo(partial.active.trimDb, 8)
  expect(level(moved, 0, 0.1)).toBeLessThan(-1)
  for (const boost of [0, 2, 4, 6, 8]) {
    expect(level(moved, boost, 0.1)).toBeCloseTo(level(moved, 4, 0.1), 8)
  }
  // Seek, switch to B, then move back: it is B that must stay put now.
  const b = playing(moved, shelf(8))
  const seek = matchLoop(verse, question, b)
  const back = matchLoop(chorus, question, playing(seek, shelf(8)))
  expect(playing(back, shelf(8)).active.trimDb).toBeCloseTo(b.active.trimDb, 8)
  expect(level(back, 0, 0.75)).toBeCloseTo(level(back, 8, 0.75), 8)
})

test('pause or a new question clears drift by the same amount on both sides, retaining the local match', () => {
  const question = {}, first = matchLoop(chorus, question)
  const current = playing(first, flat().fill(6), flat())
  const moved = matchLoop(verse, question, current)
  expect(playing(moved, current.active.curve, current.active.right).active.trimDb).toBeCloseTo(current.active.trimDb, 8)
  const seek = matchLoop(verse, question, playing(moved, flat()))
  expect(level(seek, 0, 0.1)).toBeLessThan(-2)
  for (const reset of [matchLoop(verse, question), matchLoop(verse, {}, playing(moved, flat()))]) {
    const shift = level(reset, 0, 0.1) - level(seek, 0, 0.1)
    expect(shift).toBeGreaterThan(2)
    expect(level(reset, 6, 0.1) - level(seek, 6, 0.1)).toBeCloseTo(shift, 8)
    expect(level(reset, 6, 0.1)).toBeCloseTo(0, 8)
  }
})

test('alternating sections and sides cannot ratchet gain indefinitely or exceed peak headroom', () => {
  const question = {}, dry = flat(), bass = shelf(12)
  for (const up of [false, true]) {
    let match = matchLoop(chorus, question)
    for (let n = 0; n < 20; n++) {
      match = matchLoop(verse, question, playing(match, up ? dry : bass))
      match = matchLoop(chorus, question, playing(match, up ? bass : dry))
    }
    expect(Math.abs(level(match, 0, 0.75))).toBeLessThanOrEqual(6)
    expect(level(match, 12, 0.75)).toBeCloseTo(level(match, 0, 0.75), 8)
    const extreme = flat().map((_, i) => hz(i) > 9000 ? 50 : 0)
    expect(playing(match, extreme).active.trimDb).toBeLessThanOrEqual(24)
  }
})
