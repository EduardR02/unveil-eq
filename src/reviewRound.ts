import { add, flat, type Curve } from './grid'
import { guidedCount } from './inference'
import { musicContrast } from './musicContrast'
import type { Session, SweepReview } from './session'
import { reviewableMarks, reviewCandidates, reviewedLayers, reviewStrengths } from './sweepReview'
import { limitEQ } from './upperEQ'

export type ReviewRound = { indices: number[]; guided: boolean; flip: boolean; restore?: boolean }

// This check is optional, after Balance. It never uses up a guided round.
export function reviewDue(session: Session, audible = reviewableMarks(session.marks, session.upperHz)) {
  return !session.reviews?.length && guidedCount(session.choices) > 0 && audible.some(Boolean)
}

export function selectReview(session: Session, current: Curve, contrast?: (focus: Curve, midpoint: Curve) => number) {
  const candidates = reviewCandidates(session)
  if (!contrast) return candidates[0]?.indices
  const midpoint = flat()
  let best = 0, indices: number[] | undefined
  for (const candidate of candidates) {
    const { focus } = candidate
    // Only the selected sweep contribution differs between endpoints.
    for (let i = 0; i < focus.length; i++) midpoint[i] = current[i] + focus[i] / 2
    // The passage already accounts for the size of the change in dB. Only
    // carry over the modest priority for boosts and single-region checks.
    const score = contrast(focus, midpoint) * candidate.priority
    if (score > best) {
      best = score
      indices = candidate.indices
    }
  }
  return indices
}

export function withReview(session: Session, { indices, guided, restore }: ReviewRound, strength: number | null): Session {
  const after = session.choices.length
  const review: SweepReview = { indices, guided, strength, after, local: restore ? 'set' : 'scale' }
  // Corrections on later passes can change the default of an overlapping
  // mark. A listening decision must keep the actual amounts heard today.
  if (!restore && session.sweepMode === 'partial') {
    const levels = reviewStrengths(session)
    review.from = indices.map(i => levels[i])
  }
  return { ...session, reviews: [...(session.reviews ?? []), review], balanceEnd: session.balanceEnd ?? after }
}

export function turnOffMarks(indices: number[], levels: number[], after: number): SweepReview {
  return { indices, after, guided: false, local: 'set', strength: 0, direct: true, from: indices.map(i => levels[i]) }
}

// Restore only the muted members of a selection. A mixed group keeps each
// mark's own last audible amount in a single undoable snapshot.
export function restoreMarks(session: Session, indices: number[]): SweepReview {
  const prior = reviewStrengths(session, true)
  const from = indices.map(i => prior[i] || 1)
  const common = from[0]
  const after = session.choices.length
  return from.every(level => level === common)
    ? { indices, after, guided: false, local: 'set', strength: common }
    : { indices, after, guided: false, local: 'scale', from, strength: 1 }
}

export function strengthAt({ flip }: ReviewRound, position: number) {
  return (1 + (flip ? -position : position)) / 2
}

// Render once per endpoint. Moving the slider only blends dB samples; it
// never needs to replay the sweep or all the listener's decisions again.
export function reviewCurve({ a, b }: { a: { curve: Curve }; b: { curve: Curve } }, position: number) {
  const t = (1 + position) / 2
  return a.curve.map((db, i) => db * (1 - t) + t * b.curve[i])
}

export function reviewPair(session: Session, round: ReviewRound, rawPreference: Curve, manual: Curve | null) {
  function endpoint(position: number) {
    const { correction, compensation } = reviewedLayers(withReview(session, round, strengthAt(round, position)), undefined, session.upperHz)
    const curve = add(correction, limitEQ(add(rawPreference, compensation), session.upperHz))
    if (manual) for (let i = 0; i < curve.length; i++) curve[i] += manual[i]
    return { curve }
  }
  const a = endpoint(-1), b = endpoint(1)
  const center = { curve: reviewCurve({ a, b }, 0) }
  return { a, b, center, ...musicContrast(a.curve, b.curve) }
}
