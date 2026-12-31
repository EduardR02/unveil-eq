import { clamp } from './grid'
import { center, held, region, width, type Settings } from './session'
import { suspect } from './sweep-strength'
import { duration, fraction, shift } from './sweep-time'
import type { Mark } from './inference'

export const sizes = [1, 2.5, 5] as const

export type Grip = 'lo' | 'center' | 'hi'
export type Review = {
  mark: Mark
  index: number
  automatic: boolean
  override: boolean
  step: number
  last: number
}

export function reviewMark(mark: Mark, index: number): Review {
  return { mark, index, automatic: mark.db === 0, override: !mark.excluded && suspect(mark), step: 1, last: 0 }
}

function startingBoost(mark: Mark) {
  // Even a tap at the fastest log pace spans an eighth of an octave.
  const fraction = clamp((width(mark) - 1 / 8) / (1 / 3 - 1 / 8), 0, 1)
  return Math.round(4 * (sizes[0] + fraction * (sizes[1] - sizes[0]))) / 4
}

export function describe(review: Review, sign: number, amount?: number): Review {
  // Choosing a size pins it, even when it matches the current suggestion.
  const automatic = review.automatic && amount === undefined
  const db = automatic
    ? sign < 0 ? -2 : startingBoost(review.mark)
    : clamp(sign * (amount ?? Math.abs(review.mark.db)), -12, 6)
  const override = review.override && sign === Math.sign(review.mark.db)
  return { ...review, automatic, step: 1, last: 0, override, mark: { ...review.mark, db } }
}

export function resize(review: Review, { lo, hi }: Pick<Mark, 'lo' | 'hi'>): Mark {
  const mark = { ...review.mark, lo, hi }
  if (review.automatic && mark.db > 0) mark.db = startingBoost(mark)
  return mark
}

// Use audible sweep time, not wall time. A tap points at the sound that
// prompted the press; the time taken to lift a finger isn't part of the mark.
export function capture(press: number, release: number, settings: Settings, reverse: boolean) {
  const tap = 0.25
  if (duration(press, release, settings) >= tap) return held(press, release, settings, reverse)
  const { low, high, pace, delay, linearSeconds } = settings
  const heard = clamp(shift(press, (reverse ? 1 : -1) * delay / 1000, settings), low, high)
  // Keep the geometric center at the heard pitch. For a linear tap, hi - lo
  // is a quarter second in Hz and lo * hi = heard².
  const span = linearSeconds === undefined ? tap / pace
    : 2 * Math.asinh(shift(0, tap / 2, settings) / heard) / Math.LN2
  return { ...region(heard, span, settings), db: 0, excluded: false }
}

// Drag on the chart's log frequency axis. Keep the opposite edge fixed.
// An already narrower mark can widen but not shrink. If the sweep limits
// have moved past the available travel, leave the span intact.
const minRatio = 2 ** (1 / 32)
export function move(mark: Mark, grip: Grip, octaves: number, settings: Settings): Mark {
  const ratio = 2 ** octaves
  if (grip === 'lo') {
    const min = Math.max(mark.hi / 2, settings.low)
    const max = Math.max(mark.hi / minRatio, mark.lo)
    return min > max ? mark : { ...mark, lo: clamp(mark.lo * ratio, min, max) }
  }
  if (grip === 'hi') {
    const min = Math.min(mark.lo * minRatio, mark.hi)
    const max = Math.min(mark.lo * 2, settings.high)
    return min > max ? mark : { ...mark, hi: clamp(mark.hi * ratio, min, max) }
  }
  return { ...mark, ...region(center(mark) * ratio, width(mark), settings) }
}

export function nudge(mark: Mark, earlier: boolean, settings: Settings, reverse: boolean) {
  const mid = shift(center(mark), earlier === reverse ? 0.1 : -0.1, settings)
  return { ...mark, ...region(mid, width(mark), settings) }
}

export function context(mark: Mark, settings: Settings, anchor = mark) {
  // Don't zoom on every edge drag. Only expand or pan the original window
  // when a shoulder would have less than an eighth of an octave left.
  const needed = width(mark) + 0.25
  const span = Math.min(Math.log2(settings.high / settings.low), Math.max(width(anchor) + 0.5, needed))
  const slip = 2 ** Math.max(0, (span - needed) / 2)
  const mid = center(mark)
  const focus = clamp(center(anchor), mid / slip, mid * slip)
  const low = clamp(focus / 2 ** (span / 2), settings.low, settings.high / 2 ** span)
  return { low, high: Math.min(settings.high, low * 2 ** span) }
}

// A number seeks from the start of this particular loop. During edits the
// audio clock, not the last seek or the delayed display, owns the position.
export function loopOffset(from: number, to: number, seconds: number, linear: boolean, position: number | undefined, continuing: boolean) {
  if (continuing) return undefined
  if (position === undefined) return 0
  return clamp(fraction(from, to, position, linear), 0, 1) * seconds
}

export function refine(review: Review, direction: -1 | 1): Review {
  const { last, step, mark } = review
  const size = last && last !== direction ? Math.max(0.25, step / 2) : step
  const db = clamp(mark.db + direction * size, mark.db < 0 ? -12 : 0.25, mark.db < 0 ? -0.25 : 6)
  return { ...review, automatic: false, step: size, last: direction, mark: { ...mark, db } }
}

// Without a return to a louder shoulder, a disappearing tone is not evidence for a boost.
export function fading(mark: Mark, settings: Settings) {
  const { high, delay } = settings
  return mark.db > 0 && high >= 12000 && mark.hi >= shift(high / 2 ** (1 / 32), -delay / 1000, settings)
}

export function guarded({ mark, override }: Review, settings: Settings): Mark {
  const excluded = fading(mark, settings) || (!override && (mark.excluded || mark.db > 0 && suspect(mark)))
  return excluded === mark.excluded ? mark : { ...mark, excluded }
}

// A last-moment Mark can land on the buttons that replace it when a pass ends.
// Judge a click by when it was pressed, so holding it past the pause is still late.
export function passEndGuard(pause = 600) {
  let quietUntil = 0, late = false
  return {
    finish(now: number) { quietUntil = now + pause },
    press(now: number, repeat = false) { late = now < quietUntil || repeat && late },
    blocks(now: number) {
      const blocked = late || now < quietUntil
      late = false
      return blocked
    },
  }
}

export function observe(marks: Mark[], index: number, mark: Mark): Mark[] {
  const next = marks.slice()
  next[index] = mark
  return next
}
