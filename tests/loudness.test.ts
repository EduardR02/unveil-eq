import { expect, test } from 'bun:test'
import { flat, hz, type Curve } from '../src/grid'
import { linearPeak, matchLoop, playbackTrim, volumeLimit, type Comparison, type Match, type MatchMode, type Setting } from '../src/loudness'
import { LiveSpectrum } from '../src/liveMatch'
import { outputGain, type LoopPower } from '../src/playback-dsp'
import { rangeDirection, widen } from '../src/inference'
import { previewEQ } from '../src/upperEQ'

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

function pair(mode: MatchMode, a: Setting, b: Setting): Comparison {
  return { mode, center: a, a, b }
}

function playing(match: Match, curve: Curve, right?: Curve) {
  return { match, active: { curve, right, trimDb: playbackTrim(match, curve, right) } }
}

// The two test bands are 80 Hz in L and 2560 Hz in R. Account for the
// actual peak subtracted from both channels before applying the common trim.
function heard(match: Match, { curve, right }: Setting, bass: number) {
  const peak = right ? Math.max(...curve, ...right) : Math.max(...curve)
  const gain = playbackTrim(match, curve, right) - peak
  const low = curve[192] + gain, vocal = (right ?? curve)[672] + gain
  const level = 10 * Math.log10(bass * 10 ** (low / 10) + (1 - bass) * 10 ** (vocal / 10))
  return { low, vocal, level }
}

const local = (db: number) => flat().fill(db, 180, 205)

test('Off plays the saved EQ as loud as Adaptive, and limits how much louder a boost gets', () => {
  for (const boost of [0, 5, 9]) {
    const center = { curve: shelf(boost) }, a = { curve: shelf(boost - 5) }
    for (const size of [2, 5, 14]) {
      const b = { curve: shelf(boost + size) }
      const off = matchLoop(chorus, { mode: 'off', center, a, b })
      const saved = heard(off, center, 0.75), louder = heard(off, b, 0.75)
      if (size < 14) expect(saved.level).toBeCloseTo(0, 8)
      else expect(saved.level).toBeLessThan(-3)
      expect(louder.level).toBeLessThanOrEqual(6 + 1e-8)
      expect(louder.vocal).toBeCloseTo(saved.vocal, 8)
    }
  }
})

test('Off turns the volume down only as far as its loudest setting needs, Adaptive never', () => {
  const center = { curve: shelf(5) }, a = { curve: shelf(0) }
  const limit = (mode: MatchMode, boost: number, peak: number) =>
    volumeLimit(matchLoop(chorus, { mode, center, a, b: { curve: shelf(5 + boost) } }), { power: chorus, peak })
  for (const mode of ['adaptive', 'full'] as const) expect(limit(mode, 5, 0.5)).toBe(Infinity)
  for (const mode of ['off', 'manual'] as const) {
    // The default volume, 40%, is never touched.
    for (const boost of [0, 5, 14]) expect(limit(mode, boost, 0.5)).toBeGreaterThan(outputGain(0.4))
    expect(limit(mode, 5, 0.4)).toBeLessThan(limit(mode, 1, 0.4))
    expect(limit(mode, 5, 0.5)).toBeLessThan(limit(mode, 5, 0.4))
  }
  // Moving the loop doesn't change it, and neither does the side that plays.
  const comparison: Comparison = { mode: 'off', center, a, b: { curve: shelf(10) } }
  const first = matchLoop(chorus, comparison), moved = matchLoop(verse, comparison, playing(first, a.curve))
  const song = { power: chorus, peak: 0.4 }
  expect(volumeLimit(moved, song)).toBe(volumeLimit(first, song))
  // A gain in a band that hardly plays doesn't cost any volume.
  const airy = matchLoop(verse, { ...comparison, a: center, b: { curve: center.curve.map((db, i) => i > 800 ? db + 9 : db) } })
  expect(volumeLimit(airy, { power: verse, peak: 0.4 })).toBeGreaterThan(outputGain(0.6))
})

test('a bass-free verse reserves headroom for the chorus even without a new loop or a new match', () => {
  const a = { curve: flat() }, b = { curve: shelf(20) }
  for (const mode of ['off', 'manual'] as const) {
    const comparison = { ...pair(mode, a, b), manualDb: 3 }
    const first = matchLoop(section(0), comparison)
    const moved = matchLoop(section(1), comparison, playing(first, b.curve))
    for (const match of [first, moved]) {
      const dry = heard(match, a, 1), wet = heard(match, b, 1)
      const manual = mode === 'manual' ? 3 : 0
      expect(wet.low - dry.low).toBeCloseTo(20 + manual, 8)
      expect(wet.vocal - dry.vocal).toBeCloseTo(manual, 8)
      for (const peak of [0.25, 0.4, 0.5]) {
        const song = { power: section(1), peak }, cap = volumeLimit(match, song)
        expect(cap).toBe(volumeLimit(first, song))
        for (const volume of [0.4, 1]) {
          const output = peak * Math.min(outputGain(volume), cap) * 10 ** (wet.low / 20)
          expect(output).toBeLessThanOrEqual(linearPeak)
        }
      }
    }
  }
})

test('live Off and Manual keep a right-only bass boost at one level when the first bass note comes', () => {
  const meter = new LiveSpectrum(48000)
  const tone = (hz: number) => Float32Array.from({ length: meter.size }, (_, i) => Math.sin(2 * Math.PI * hz * i / 48000))
  meter.push(tone(2560))
  const opening = meter.power
  meter.reset()
  meter.push(tone(80))
  const a = { curve: flat() }, b = { curve: a.curve, right: shelf(20) }
  for (const mode of ['off', 'manual'] as const) {
    const comparison = pair(mode, a, b)
    const first = matchLoop(opening, comparison)
    const later = matchLoop(meter.power, comparison, playing(first, a.curve))
    const wet = playbackTrim(first, b.curve, b.right)
    expect(wet - playbackTrim(first, a.curve)).toBeCloseTo(20, 8)
    expect(playbackTrim(later, b.curve, b.right)).toBeCloseTo(wet, 8)
    const song = { power: opening, peak: 0.5 }
    expect(volumeLimit(later, song)).toBe(volumeLimit(first, song))
  }
})

test('a silent break does not reset a fixed level or borrow the next passage for a new anchor', () => {
  const a = { curve: flat() }, b = { curve: shelf(12) }
  const silence = { leftPower: flat(), rightPower: flat(), reference: 0 }
  for (const mode of ['off', 'manual'] as const) {
    const comparison = pair(mode, a, b)
    const first = matchLoop(section(0), comparison)
    const quiet = matchLoop(silence, comparison, playing(first, b.curve))
    const returnToMusic = matchLoop(chorus, comparison, playing(quiet, a.curve))
    for (const match of [quiet, returnToMusic]) {
      expect(playbackTrim(match, a.curve)).toBeCloseTo(playbackTrim(first, a.curve), 8)
      expect(playbackTrim(match, b.curve)).toBeCloseTo(playbackTrim(first, b.curve), 8)
      const song = { power: chorus, peak: 0.5 }
      expect(volumeLimit(match, song)).toBe(volumeLimit(first, song))
    }
  }
})

test('a boost opposed by a cut needs one shared level at the other two corners of a listening pad', () => {
  const base = { curve: flat() }, boost = { curve: local(6) }, cut = { curve: local(-6) }
  const comparison = { ...pair('off', base, base), corners: [boost, cut] }
  const match = matchLoop(verse, comparison)
  const dry = heard(match, base, 0.1)
  for (const setting of [boost, cut, { curve: local(3.2) }]) {
    const next = heard(match, setting, 0.1)
    expect(next.low - dry.low).toBeCloseTo(setting.curve[192], 8)
    expect(next.vocal).toBeCloseTo(dry.vocal, 8)
  }
})

test('a small local boost leaves the vocal alone unless the boosted note dominates the passage', () => {
  const a = { curve: flat() }, b = { curve: local(2) }
  for (const bass of [0.05, 0.5]) {
    const difference = (mode: MatchMode) => {
      const match = matchLoop(section(bass), pair(mode, a, b))
      const dry = heard(match, a, bass), wet = heard(match, b, bass)
      return { level: wet.level - dry.level, vocal: wet.vocal - dry.vocal, low: wet.low - dry.low }
    }
    const full = difference('full'), off = difference('off'), adaptive = difference('adaptive')
    expect(off.low).toBeCloseTo(2, 8)
    expect(off.vocal).toBeCloseTo(0, 8)
    expect(full.level).toBeCloseTo(0, 8)
    expect(full.vocal).toBeCloseTo(-off.level, 8)
    if (bass === 0.05) {
      expect(off.level).toBeCloseTo(0.125, 2)
      expect(adaptive.vocal).toBeCloseTo(0, 8)
      expect(adaptive.low).toBeCloseTo(2, 8)
    } else {
      expect(off.level).toBeCloseTo(1.11, 2)
      expect(adaptive.level).toBeGreaterThan(0)
      expect(adaptive.level).toBeLessThan(0.2)
      expect(adaptive.vocal).toBeLessThan(-0.9)
    }
  }
})

test('broad shelves stay fully matched even for a quiet bass part', () => {
  const a = { curve: flat() }, b = { curve: shelf(2) }
  const match = matchLoop(verse, pair('adaptive', a, b))
  expect(heard(match, a, 0.1).level).toBeCloseTo(heard(match, b, 0.1).level, 8)
})

test('common preamp, A/B order and channel order cannot change a stereo comparison', () => {
  const a = { curve: shelf(2), right: flat().fill(-3) }
  const b = { curve: a.curve.map((v, i) => v + (i >= 180 && i < 205 ? 1 : 0)), right: a.right }
  const shifted = { curve: b.curve.map(v => v - 17), right: b.right.map(v => v - 17) }
  const swap = (s: typeof a) => ({ curve: s.right, right: s.curve })
  const reversed = { leftPower: chorus.rightPower, rightPower: chorus.leftPower, reference: 1 }
  for (const mode of ['full', 'adaptive', 'off'] as const) {
    const match = matchLoop(chorus, pair(mode, a, b))
    const flipped = matchLoop(chorus, pair(mode, shifted, a))
    const ears = matchLoop(reversed, pair(mode, swap(a), swap(b)))
    for (const setting of [a, b]) {
      const db = playbackTrim(match, setting.curve, setting.right)
      const other = setting === b ? shifted : a
      expect(playbackTrim(flipped, other.curve, other.right)).toBeCloseTo(db, 8)
      expect(playbackTrim(ears, setting.right, setting.curve)).toBeCloseTo(db, 8)
    }
    const identical = matchLoop(verse, pair(mode, b, shifted))
    const original = heard(identical, b, 0.1), copy = heard(identical, shifted, 0.1)
    expect(copy.low).toBeCloseTo(original.low, 8)
    expect(copy.vocal).toBeCloseTo(original.vocal, 8)
    expect(copy.low - copy.vocal).toBeCloseTo(6, 8)
  }
})

test('Off splits a channel-only level change equally and remains stable across a half-grid shelf', () => {
  const a = { curve: flat() }, b = { curve: flat().fill(6), right: flat().fill(-4) }
  const match = matchLoop(verse, pair('off', a, b))
  const dry = heard(match, a, 0.1), wet = heard(match, b, 0.1)
  expect(wet.low - dry.low).toBeCloseTo(5, 8)
  expect(wet.vocal - dry.vocal).toBeCloseTo(-5, 8)
  const half = Math.floor(a.curve.length / 2)
  const before = { curve: flat().fill(6, 0, half) }, after = { curve: flat().fill(6, 0, half + 1) }
  const first = matchLoop(verse, pair('off', a, before))
  const next = matchLoop(verse, pair('off', a, after))
  expect(Math.abs(heard(first, a, 0.1).vocal - heard(next, a, 0.1).vocal)).toBeLessThan(0.05)
})

test('Manual attenuates only the chosen profile even when the EQs differ in just the right ear', () => {
  const left = flat(), a = { curve: left, right: shelf(4) }, b = { curve: left, right: local(-3) }
  const off = matchLoop(chorus, pair('off', a, b))
  const offA = playbackTrim(off, left, a.right), offB = playbackTrim(off, left, b.right)
  for (const manualDb of [-12, -0.1, 0, 2.5, 12]) {
    const comparison = { ...pair('manual', a, b), manualDb }
    const initial = matchLoop(chorus, comparison)
    const moved = matchLoop(verse, comparison, playing(initial, b.curve, b.right))
    for (const match of [initial, moved]) {
      expect(playbackTrim(match, left, b.right) - offB).toBeCloseTo(Math.min(0, manualDb), 8)
      expect(playbackTrim(match, left, a.right) - offA).toBeCloseTo(Math.min(0, -manualDb), 8)
    }
  }
})

test('Manual blends the endpoint trims in dB through the saved center', () => {
  const center = { curve: flat() }, a = { curve: local(-4) }, b = { curve: local(4) }
  const off = matchLoop(verse, { mode: 'off', center, a, b })
  for (const position of [-1, -0.5, 0, 0.5, 1]) {
    const curve = position === -1 ? a.curve : position === 1 ? b.curve : position ? local(position * 4) : center.curve
    const match = matchLoop(verse, { mode: 'manual', center, a, b, position, manualDb: -6 })
    expect(playbackTrim(match, curve) - playbackTrim(off, curve)).toBeCloseTo(-3 * (1 + position), 8)
  }
})

test('Off keeps one level across a widened and upper-limited Fine tune slider, including loop edits', () => {
  const center = { curve: shelf(3) }, raw = flat(), direction = widen(rangeDirection(70, 90, 0))
  const preview = (value: number) => ({ curve: previewEQ(center.curve, raw, direction, value, 8000) })
  const a = preview(-1), b = preview(1)
  const comparison: Comparison = { mode: 'off', center, a, b }
  const initial = matchLoop(chorus, comparison)
  const moved = matchLoop(verse, comparison, playing(initial, preview(0.4).curve))
  expect(Math.abs(heard(initial, center, 0.75).level)).toBeLessThan(1)
  for (let i = -10; i <= 10; i++) {
    const setting = preview(i / 10)
    // A fresh start may pick another level for its passage, but only one.
    for (const match of [initial, moved, matchLoop(verse, comparison)]) {
      const { vocal } = heard(match, center, 0.1)
      const output = heard(match, setting, 0.1)
      if (match === moved) expect(vocal).toBeCloseTo(heard(initial, center, 0.1).vocal, 8)
      expect(output.vocal).toBeCloseTo(vocal, 8)
      expect(output.low - vocal).toBeCloseTo(setting.curve[192] - setting.curve[672], 8)
    }
  }
})

test('Adaptive residual rises continuously through center and both knees without a louder middle', () => {
  const center = { curve: flat() }, a = { curve: local(-4) }, b = { curve: local(4) }
  const match = matchLoop(section(0.5), { mode: 'adaptive', center, a, b })
  let previous = -0.1
  for (let i = -100; i <= 100; i++) {
    const { level, vocal } = heard(match, { curve: local(i * 0.04) }, 0.5)
    expect(level).toBeGreaterThanOrEqual(previous)
    expect(level - previous).toBeLessThan(0.025)
    expect(Math.abs(level)).toBeLessThan(0.1)
    if (Math.abs(i) < 3) expect(vocal).toBeCloseTo(0, 8)
    previous = level
  }
})

test('Adaptive loop edits pin the audible blend, update the other side and bound accumulated gain', () => {
  const a = { curve: flat() }, b = { curve: local(5) }
  const comparison = pair('adaptive', a, b)
  const initial = matchLoop(chorus, comparison)
  const partial = playing(initial, local(2))
  let match = matchLoop(verse, comparison, partial)
  expect(playbackTrim(match, partial.active.curve)).toBeCloseTo(partial.active.trimDb, 8)
  expect(playbackTrim(match, b.curve)).toBeGreaterThan(playbackTrim(initial, b.curve) + 1)
  for (let i = 0; i < 20; i++) {
    match = matchLoop(chorus, comparison, playing(match, b.curve))
    match = matchLoop(verse, comparison, playing(match, a.curve))
  }
  expect(Math.abs(heard(match, a, 0.1).level)).toBeLessThanOrEqual(6.1)
  expect(heard(match, b, 0.1).level - heard(match, a, 0.1).level).toBeLessThan(0.2)
  const dry = matchLoop(verse, pair('off', a, b), playing(match, a.curve))
  // Turning matching off starts from the matched level, halfway between both sides.
  expect(heard(dry, a, 0.1).level + heard(dry, b, 0.1).level).toBeCloseTo(0, 8)
})

test('silent passages and extreme out-of-band boosts retain the gain limits in every mode', () => {
  const a = { curve: flat() }, b = { curve: flat().fill(60, 800, 810) }
  const silence = { leftPower: flat(), rightPower: flat(), reference: 0 }
  for (const mode of ['adaptive', 'full', 'off', 'manual'] as const) {
    for (const power of [silence, chorus]) {
      const match = matchLoop(power, pair(mode, a, b))
      const db = playbackTrim(match, b.curve)
      expect(Number.isFinite(db)).toBe(true)
      const fixed = mode === 'off' || mode === 'manual'
      expect(db).toBeLessThanOrEqual(power.reference ? 24 : 0)
      if (fixed) expect(heard(match, a, 0.75).vocal).toBeCloseTo(heard(match, b, 0.75).vocal, 8)
    }
  }
})

// Independently account for the peak removed when building each filter.
function level(match: Match, db: number, bass: number) {
  return playing(match, shelf(db)).active.trimDb + 10 * Math.log10(bass + (1 - bass) * 10 ** (-db / 10))
}

test('moving the loop holds the current blend while matching both ends and every intermediate position', () => {
  const question = pair('full', { curve: flat() }, { curve: shelf(8) }), initial = matchLoop(chorus, question)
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
  const question = pair('full', { curve: flat() }, { curve: flat().fill(6), right: flat() })
  const first = matchLoop(chorus, question)
  const current = playing(first, flat().fill(6), flat())
  const moved = matchLoop(verse, question, current)
  expect(playing(moved, current.active.curve, current.active.right).active.trimDb).toBeCloseTo(current.active.trimDb, 8)
  const seek = matchLoop(verse, question, playing(moved, flat()))
  expect(level(seek, 0, 0.1)).toBeLessThan(-2)
  for (const reset of [matchLoop(verse, question), matchLoop(verse, { ...question }, playing(moved, flat()))]) {
    const shift = level(reset, 0, 0.1) - level(seek, 0, 0.1)
    expect(shift).toBeGreaterThan(2)
    expect(level(reset, 6, 0.1) - level(seek, 6, 0.1)).toBeCloseTo(shift, 8)
    expect(level(reset, 6, 0.1)).toBeCloseTo(0, 8)
  }
})

test('alternating sections and sides cannot ratchet gain indefinitely or exceed peak headroom', () => {
  const dry = flat(), bass = shelf(12), question = pair('full', { curve: dry }, { curve: bass })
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
