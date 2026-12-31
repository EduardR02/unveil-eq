import { expect, test } from 'bun:test'
import { at, flat } from '../src/grid'
import { center, correction, held, region, width, type Settings } from '../src/session'
import { capture, context, describe, guarded, loopOffset, move, nudge, observe, passEndGuard, refine, resize, reviewMark } from '../src/sweep-model'
import { remember, undo, validUndo } from '../src/sweep-history'
import { duration, fraction, linearDefault, pitch } from '../src/sweep-time'

const settings: Settings = { low: 1000, high: 16000, delay: 250, pace: 5 }
const peak = { ...region(4000, 0.25, settings), db: -3, pass: 1, excluded: false }

test('a late press as a pass ends is ignored however long it is held, and later ones work', () => {
  const guard = passEndGuard(600)
  // Start sweep, long before the pass ends.
  guard.press(100)
  expect(guard.blocks(180)).toBe(false)
  guard.finish(5000)
  guard.press(5100)
  expect(guard.blocks(5200)).toBe(true)
  // Pressed too late, then held past the pause, with the key repeating.
  guard.press(5500)
  guard.press(6100, true)
  expect(guard.blocks(6200)).toBe(true)
  // Deliberate use, including a click with no press from assistive technology.
  expect(guard.blocks(6250)).toBe(false)
  guard.press(6300)
  expect(guard.blocks(6350)).toBe(false)
})

test('partial sweeps use full-pass speed and map playback time to pitch in either direction', () => {
  const linear = { ...settings, linearSeconds: 15 }
  for (const [from, to] of [[2000, 8000], [8000, 2000]]) {
    expect(duration(from, to, settings)).toBeCloseTo(10)
    expect(duration(from, to, linear)).toBeCloseTo(6)
    expect(pitch(from, to, 0.5, false)).toBeCloseTo(4000)
    expect(pitch(from, to, 0.5, true)).toBeCloseTo(5000)
    for (const mode of [false, true]) {
      const hz = pitch(from, to, 0.25, mode)
      expect(fraction(from, to, hz, mode)).toBeCloseTo(0.25, 8)
      expect(duration(from, hz, mode ? linear : settings)).toBeCloseTo(mode ? 1.5 : 2.5, 8)
    }
  }
})

test('review edits follow the moving loop rather than repeating an earlier seek; pause and reverse preserve pitch', () => {
  const hz = 3600, seconds = 2.2
  for (const [from, to] of [[3000, 5000], [5000, 3000]]) {
    for (const linear of [false, true]) {
      expect(loopOffset(from, to, seconds, linear, undefined, false)).toBe(0)
      const seek = loopOffset(from, to, seconds, linear, hz, false)!
      expect(pitch(from, to, seek / seconds, linear)).toBeCloseTo(hz, 6)
      expect(loopOffset(from, to, seconds, linear, hz, true)).toBeUndefined()
    }
  }
})

test('panning a paused review past its cursor keeps the next seek inside the new loop', () => {
  expect(loopOffset(4000, 5000, 3, false, 3500, false)).toBe(0)
  expect(loopOffset(5000, 4000, 3, true, 6000, false)).toBe(0)
  expect(loopOffset(5000, 4000, 3, false, 3500, false)).toBe(3)
})

test('switching to linear rounds the current log pass to an available duration', () => {
  expect(linearDefault({ ...settings, high: 20000, pace: 6 })).toBe(26)
  expect(linearDefault({ ...settings, high: 1500, pace: 2 })).toBe(2)
})

test('linear taps and holds use elapsed seconds and compensate reaction time at both edges', () => {
  const timing = { ...settings, linearSeconds: 15 }
  for (const reverse of [false, true]) {
    const sign = reverse ? -1 : 1
    const press = 4000 + sign * 250
    const tap = { ...capture(press, press + sign * 200, timing, reverse), pass: 1 }
    expect(center(tap)).toBeCloseTo(4000, 6)
    expect(tap.hi - tap.lo).toBeCloseTo(250, 6)
    const hold = capture(press, press + sign * 900, timing, reverse)
    expect(hold[reverse ? 'hi' : 'lo']).toBeCloseTo(4000, 6)
    expect(hold[reverse ? 'lo' : 'hi']).toBeCloseTo(4000 + sign * 900, 6)
    const earlier = nudge(peak, true, timing, reverse)
    expect(center(earlier)).toBeCloseTo(4000 - sign * 100, 6)
    expect(width(earlier)).toBeCloseTo(width(peak), 6)
    expect(center(nudge(earlier, false, timing, reverse))).toBeCloseTo(4000, 6)
  }
})

test('fast linear marks stop at the low boundary even when reaction time exceeds the elapsed pass', () => {
  const timing = { ...settings, low: 20, high: 20000, delay: 1000, linearSeconds: 2 }
  for (const release of [20, 4000, 10020]) {
    const mark = { ...capture(20, release, timing, false), pass: 1 }
    expect(mark.lo).toBeCloseTo(20, 6)
    expect(mark.hi).toBeGreaterThan(mark.lo)
    expect(mark.hi).toBeLessThanOrEqual(40 + 1e-6)
    expect(nudge(mark, true, timing, false).lo).toBeCloseTo(20, 6)
  }
})

test('linear fade protection follows actual reaction distance without excluding a recovered dip', () => {
  const timing = { ...settings, delay: 1000, linearSeconds: 2 }
  for (const reverse of [false, true]) {
    const tap = capture(timing.high, timing.high, timing, reverse)
    const review = reviewMark({ ...tap, db: 2.5, pass: 1 }, 0)
    expect(guarded({ ...review, override: true }, timing).excluded).toBe(true)
  }
  const recovered = { ...peak, ...held(13000, 15000, timing, false), db: 2.5 }
  expect(guarded(reviewMark(recovered, 0), timing).excluded).toBe(false)
})

test('delay compensation maps the same audible spot to the same interval in either direction', () => {
  const lag = 2 ** (settings.delay / 1000 / settings.pace)
  const up = held(3700 * lag, 4300 * lag, settings, false)
  const down = held(4300 / lag, 3700 / lag, settings, true)
  for (const mark of [up, down]) {
    expect(mark.lo).toBeCloseTo(3700, 6)
    expect(mark.hi).toBeCloseTo(4300, 6)
  }
})

test('a tap follows the sound at press minus reaction time, not the speed of release', () => {
  for (const reverse of [false, true]) {
    for (const pace of [2, 6, 20]) {
      const timing = { ...settings, pace }
      const heard = 4000
      const at = (seconds: number) => heard * 2 ** ((reverse ? -1 : 1) * seconds / pace)
      const press = at(timing.delay / 1000)
      const tap = { ...capture(press, press, timing, reverse), pass: 1 }
      expect(center(tap)).toBeCloseTo(heard, 6)
      expect(capture(press, at(timing.delay / 1000 + 0.2), timing, reverse)).toEqual({ lo: tap.lo, hi: tap.hi, db: 0, excluded: false })
      const hold = { ...capture(press, at(timing.delay / 1000 + 0.9), timing, reverse), pass: 1 }
      expect(hold[reverse ? 'hi' : 'lo']).toBeCloseTo(heard, 6)
      expect(hold[reverse ? 'lo' : 'hi']).toBeCloseTo(at(0.9), 6)
      expect(width(hold)).toBeGreaterThan(width(tap))
    }
  }
})

test('taps near either stop stay inside the range and inside their preview', () => {
  for (const reverse of [false, true]) for (const f of [settings.low, settings.high]) {
    const mark = { ...capture(f, f, settings, reverse), pass: 1 }
    const loop = context(mark, settings)
    expect(width(mark)).toBeCloseTo(0.25 / settings.pace, 6)
    expect(mark.lo).toBeGreaterThanOrEqual(settings.low - 1e-6)
    expect(mark.hi).toBeLessThanOrEqual(settings.high + 1e-6)
    expect(loop.low).toBeGreaterThanOrEqual(settings.low - 1e-6)
    expect(loop.high).toBeLessThanOrEqual(settings.high + 1e-6)
    expect(loop.low).toBeLessThanOrEqual(mark.lo + 1e-6)
    expect(loop.high).toBeGreaterThanOrEqual(mark.hi - 1e-6)
  }
})

test('earlier follows the direction of playback and shifts only the mark until the loop needs to pan', () => {
  for (const reverse of [false, true]) {
    const earlier = nudge(peak, true, settings, reverse)
    expect(Math.log2(center(earlier) / center(peak)) * settings.pace).toBeCloseTo(reverse ? 0.1 : -0.1, 6)
    expect(context(earlier, settings, peak).low).toBeCloseTo(context(peak, settings).low, 6)
    expect(center(nudge(earlier, false, settings, reverse))).toBeCloseTo(center(peak), 6)
    const edge = move(peak, 'center', reverse ? 10 : -10, settings)
    const last = nudge(edge, true, settings, reverse)
    expect(center(last)).toBeCloseTo(center(edge), 6)
    expect(width(last)).toBeCloseTo(width(peak), 6)
    const loop = context(last, settings, peak)
    expect(loop.low).toBeLessThanOrEqual(last.lo + 1e-6)
    expect(loop.high).toBeGreaterThanOrEqual(last.hi - 1e-6)
  }
})

test('resizing either edge keeps the frequency axis fixed until the loop needs more room', () => {
  const view = context(peak, settings)
  for (const edge of ['lo', 'hi'] as const) {
    const sign = edge === 'lo' ? -1 : 1
    const near = move(peak, edge, sign * 0.1, settings)
    expect(context(near, settings, peak)).toEqual(view)
    const wide = move(peak, edge, sign * 0.6, settings)
    const loop = context(wide, settings, peak)
    expect(loop.low).toBeLessThan(wide.lo)
    expect(loop.high).toBeGreaterThan(wide.hi)
  }
})

test('upper-limit marks stay inside a 20 kHz sweep in both directions and cannot amplify a fade', () => {
  const timing = { ...settings, high: 20000 }
  for (const reverse of [false, true]) {
    const tap = { ...capture(20000, 20000, timing, reverse), pass: 1, db: 2.5 }
    const loop = context(tap, timing)
    expect(loop.high).toBeLessThanOrEqual(20000 + 1e-6)
    expect(loop.high).toBeGreaterThanOrEqual(tap.hi - 1e-6)
    expect(guarded(reviewMark(tap, 0), timing).excluded).toBe(true)
  }
})

test('moving preserves bandwidth; crossing an edge never flips the region or moves its anchor', () => {
  const moved = move(peak, 'center', -8, settings)
  expect(moved.lo).toBeCloseTo(settings.low)
  expect(width(moved)).toBeCloseTo(width(peak))
  const pinched = move(peak, 'lo', 1, settings)
  expect(pinched.hi).toBe(peak.hi)
  expect(width(pinched)).toBeCloseTo(1 / 32)
  const widened = move(peak, 'hi', 2, settings)
  expect(widened.lo).toBe(peak.lo)
  expect(width(widened)).toBeCloseTo(1)
})

test('only new quiet spots start with a smaller adjustment as their width narrows', () => {
  const tap = reviewMark({ ...capture(4000, 4000, settings, false), pass: 1 }, 0)
  const quiet = describe(tap, 1)
  expect(quiet.mark.db).toBe(1)
  const middle = resize(quiet, region(4000, 0.2, settings))
  expect(middle.db).toBeGreaterThan(quiet.mark.db)
  expect(middle.db).toBeLessThan(2.5)
  expect(middle.db % 0.25).toBe(0)
  for (const span of [1 / 3, 1]) {
    const wide = resize(quiet, region(4000, span, settings))
    expect(wide.db).toBe(2.5)
    expect(resize({ ...quiet, mark: wide }, tap.mark).db).toBe(1)
  }
  const loud = describe(tap, -1)
  expect(loud.mark.db).toBe(-2)
  expect(resize(loud, region(4000, 1 / 3, settings)).db).toBe(-2)
})

test('even a fast treble tap suggests a smaller boost than a cut, whichever label is tried first', () => {
  const timing = { ...settings, pace: 2 }
  for (const reverse of [false, true]) {
    const tap = reviewMark({ ...capture(8000, 8000, timing, reverse), pass: 1 }, 0)
    const loud = describe(tap, -1)
    const quiet = describe(tap, 1)
    expect(guarded(quiet, timing)).toMatchObject({ db: 1, excluded: false })
    expect(guarded(loud, timing)).toMatchObject({ db: -2, excluded: false })
    expect(describe(loud, 1).mark).toEqual(quiet.mark)
    expect(describe(quiet, -1).mark).toEqual(loud.mark)
  }
})

test('changing labels keeps manual and saved strengths within the boost limit', () => {
  const saved = reviewMark({ ...peak, db: -2.5 }, 0)
  const quiet = describe(saved, 1)
  expect(quiet.mark.db).toBe(2.5)
  expect(describe(quiet, -1).mark).toEqual(saved.mark)
  const chosen = describe(quiet, 1, 1.25)
  expect(describe(chosen, -1).mark.db).toBe(-1.25)
  expect(describe(describe(saved, -1, 12), 1).mark.db).toBe(6)
})

test('resizing keeps explicit amounts, refinements and saved boosts even when they match a suggestion', () => {
  const narrow = region(4000, 1 / 32, settings)
  const wide = region(4000, 1 / 3, settings)
  const quiet = describe(reviewMark({ ...peak, ...narrow, db: 0 }, 0), 1)
  for (const amount of [1, 1.25, 2.5, 5]) {
    const chosen = describe(quiet, 1, amount)
    expect(chosen.mark.db).toBe(amount)
    expect(resize(chosen, wide).db).toBe(amount)
    expect(resize(chosen, narrow).db).toBe(amount)
  }
  for (const direction of [-1, 1] as const) {
    const adjusted = refine(quiet, direction)
    expect(resize(adjusted, wide).db).toBe(adjusted.mark.db)
  }
  const saved = reviewMark({ ...quiet.mark, db: 2.5, excluded: true }, 0)
  expect(resize(saved, region(4000, 0.1, settings))).toMatchObject({ db: 2.5, excluded: true })
  expect(resize(reviewMark(quiet.mark, 0), wide).db).toBe(1)
})

test('severe dips near 7.7 kHz default to protection until explicitly overridden', () => {
  const ear = { ...peak, ...region(7700, 0.15, settings) }
  const review = { ...reviewMark(ear, 0), mark: { ...ear, db: 5 } }
  const protectedSpot = guarded(review, settings)
  expect(protectedSpot).toMatchObject({ db: 5, excluded: true })
  expect(at(correction(flat(), [protectedSpot]), 7700)).toBeCloseTo(0)
  const allowed = guarded({ ...review, override: true }, settings)
  expect(at(correction(flat(), [allowed]), 7700)).toBeGreaterThan(1)
})

test('a strong cut in the treble stays on while it gets stronger, unless the listener protects it', () => {
  const ear = { ...peak, ...region(7700, 0.15, settings), db: 0 }
  let review = describe(reviewMark(ear, 0), -1), last = 0
  while (review.mark.db > -12) {
    review = refine(review, -1)
    const mark = guarded(review, settings), gain = at(correction(flat(), [mark]), 7700)
    expect(mark).toMatchObject({ db: review.mark.db, excluded: false })
    expect(gain).toBeLessThan(last)
    last = gain
  }
  // A cut that was saved as protected, by hand or automatically, opens and saves the same way.
  const saved = { ...ear, db: -5, excluded: true }
  expect(guarded(reviewMark(saved, 0), settings)).toBe(saved)
  // The same amount as a boost is still protected, and turning it into a cut brings it back.
  const boost = { ...reviewMark({ ...ear, db: 5 }, 0), override: false }
  expect(guarded(boost, settings).excluded).toBe(true)
  expect(guarded(describe(boost, -1), settings)).toMatchObject({ db: -5, excluded: false })
  expect(guarded(describe(reviewMark({ ...ear, db: -5 }, 0), 1), settings)).toMatchObject({ db: 5, excluded: true })
})

test('tapping at the top of the sweep cannot bypass fade protection even with maximum reaction delay', () => {
  const timing = { ...settings, pace: 2, delay: 1000 }
  for (const reverse of [false, true]) {
    const tap = capture(timing.high, timing.high, timing, reverse)
    const review = reviewMark({ ...tap, db: 2.5, pass: 1 }, 0)
    expect(guarded({ ...review, override: true }, timing).excluded).toBe(true)
  }
})

test('delay-compensated marks at the hearing limit cannot be boosted', () => {
  const edge = { ...held(14600, 16000, settings, false), db: 2.5, pass: 1 }
  const review = { ...reviewMark(edge, 0), override: true }
  expect(guarded(review, settings).excluded).toBe(true)
  expect(guarded({ ...review, mark: { ...edge, db: -2.5 } }, settings).excluded).toBe(false)
})

test('reversing a refinement shrinks the step and converges between estimates', () => {
  const loud = refine(reviewMark(peak, 0), -1)
  const quiet = refine(loud, 1)
  const second = refine(quiet, -1)
  expect(quiet.mark.db).toBeGreaterThan(loud.mark.db)
  expect(quiet.mark.db).toBeLessThan(peak.db)
  expect(second.mark.db).toBeGreaterThan(loud.mark.db)
  expect(second.mark.db).toBeLessThan(quiet.mark.db)
})

test('later passes describe residuals; editing a prior mark recomputes rather than adding a patch', () => {
  const first = [peak], f = center(peak)
  const residual = { ...peak, db: -1, pass: 2 }
  const repeat = observe(first, 1, residual)
  const edited = observe(repeat, 0, { ...peak, db: -1 })
  const original = at(correction(flat(), first), f)
  const after = at(correction(flat(), repeat), f)
  const revised = at(correction(flat(), edited), f)
  expect(after).toBeLessThan(original)
  expect(revised).toBeGreaterThan(original)
  expect(revised).toBeLessThan(at(correction(flat(), [residual]), f))
  expect(at(correction(flat(), repeat.slice(0, -1)), f)).toBeCloseTo(original)
})

test('undo after saving an older dip restores its strength without dropping a later peak', () => {
  const dip = { ...peak, ...region(2089, 0.1, settings), db: 1 }
  const later = { ...peak, ...region(7625, 0.1, settings), pass: 2 }
  const first = remember({ marks: [] }, 0, [dip])
  const both = remember(first, 1, [dip, later])
  const edit = remember(both, 0, observe(both.marks, 0, { ...dip, db: 2.5 }))
  const reloaded = JSON.parse(JSON.stringify(edit))
  expect(validUndo(reloaded.marks, reloaded.sweepUndo)).toBe(true)
  expect(undo(reloaded).marks).toEqual([dip, later])
  expect(undo(undo(reloaded)).marks).toEqual([dip])
})

test('undo restores the original order through protection and deletion, even when no marks remain', () => {
  const second = { ...peak, db: 2, pass: 2 }
  const marks = [peak, second]
  const protectedMark = { ...peak, excluded: true }
  const protectedState = remember({ marks }, 0, observe(marks, 0, protectedMark))
  const removed = remember(protectedState, 0, [second])
  const empty = remember(removed, 0, [])
  expect(validUndo(empty.marks, empty.sweepUndo)).toBe(true)
  expect(undo(empty).marks).toEqual([second])
  expect(undo(undo(empty)).marks).toEqual([protectedMark, second])
  expect(undo(undo(undo(empty))).marks).toEqual(marks)
})

test('saving an unchanged mark does not mask the last change; stale history cannot undo into a reset session', () => {
  const state = remember({ marks: [] }, 0, [peak])
  const same = remember(state, 0, [{ ...peak }])
  expect(undo(same).marks).toEqual([])
  expect(validUndo([], state.sweepUndo)).toBe(false)
  expect(validUndo([peak], [{ kind: 'edit', index: 0, mark: { ...peak, db: NaN } }])).toBe(false)
  expect(validUndo([], [{ kind: 'delete', index: 1, mark: peak }])).toBe(false)
})
