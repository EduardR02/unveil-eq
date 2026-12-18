import { add, flat, type Curve } from './grid'
import { guidedCount, roundLimit } from './inference'
import { musicContrast } from './musicContrast'
import type { Session, SweepReview } from './session'
import { reviewCandidates, reviewedLayers } from './sweepReview'
import { limitEQ } from './upperEQ'

export type ReviewRound = { indices: number[]; guided: boolean; flip: boolean }

export function balanceRounds({ choices, reviews }: Session) {
  return guidedCount(choices) + Number(!!reviews?.some(review => review.guided))
}

// A settled broad balance says nothing about a local correction. Offer one
// check at a natural stop (including ties), or reserve the last guided slot.
export function reviewDue(session: Session, done: boolean) {
  if (session.balanceEnd !== undefined || session.reviews?.length || !session.marks.some(m => !m.excluded && m.db)) return false
  const rounds = balanceRounds(session)
  return rounds >= 4 && rounds < roundLimit && (done || rounds === roundLimit - 1)
}

export function selectReview(session: Session, current: Curve, contrast: (focus: Curve, midpoint: Curve) => number) {
  const midpoint = flat()
  let best = 0, indices: number[] | undefined
  for (const candidate of reviewCandidates(session)) {
    const { focus } = candidate
    // focus is the actual alternative minus the saved mix, including the
    // reconstructed Balance. Keep the starting EQ and manual filters in both.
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

export function withReview(session: Session, { indices, guided }: ReviewRound, strength: number | null): Session {
  const after = session.choices.length
  const review: SweepReview = { indices, guided, strength, after }
  return { ...session, reviews: [...(session.reviews ?? []), review], balanceEnd: session.balanceEnd ?? after }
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
    const { correction, compensation } = reviewedLayers(withReview(session, round, strengthAt(round, position)))
    const curve = add(limitEQ(correction, session.upperHz), limitEQ(add(rawPreference, compensation), session.upperHz))
    if (manual) for (let i = 0; i < curve.length; i++) curve[i] += manual[i]
    return { curve }
  }
  const a = endpoint(-1), b = endpoint(1)
  const center = { curve: reviewCurve({ a, b }, 0) }
  return { a, b, center, ...musicContrast(a.curve, b.curve) }
}
