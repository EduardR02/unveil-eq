import { add, type Curve } from './grid'
import { guidedCount, type propose, roundLimit } from './inference'
import { musicContrast } from './musicContrast'
import type { Session, SweepReview } from './session'
import { reviewCandidates, reviewedLayers } from './sweepReview'
import { limitEQ } from './upperEQ'

export type ReviewRound = { indices: number[]; guided: boolean; flip: boolean }

export function balanceRounds({ choices, reviews }: Session) {
  return guidedCount(choices) + Number(!!reviews?.some(review => review.guided))
}

// Only trade a marginal refinement for a sweep check. A high-impact change on
// paper isn't useful if the current music hardly touches those frequencies.
export function selectReview(session: Session, proposal: ReturnType<typeof propose>, coverage: (focus: Curve) => number) {
  if (session.balanceEnd !== undefined || !session.marks.length || session.reviews?.length || proposal.done ||
    proposal.refinement === undefined || balanceRounds(session) >= roundLimit) return
  // Heuristic, not a measured audibility threshold. Don't displace a strong
  // refinement even when there's a large boost to check.
  if (proposal.refinement > 1.5) return
  let best = proposal.refinement, indices: number[] | undefined
  for (const candidate of reviewCandidates(session)) {
    const score = candidate.score * coverage(candidate.focus)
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

// Slider extremes are absolute: even a mark previously set to zero can be
// restored. Rerun the same inference used on save, including overlapping marks
// and clipping. Interpolating rendered endpoints would not reproduce that EQ.
export function reviewCurve(session: Session, round: ReviewRound, position: number, rawPreference: Curve, manual: Curve | null) {
  const { correction, compensation } = reviewedLayers(withReview(session, round, strengthAt(round, position)))
  const result = add(limitEQ(correction, session.upperHz), limitEQ(add(rawPreference, compensation), session.upperHz))
  if (manual) for (let i = 0; i < result.length; i++) result[i] += manual[i]
  return result
}

export function strengthAt({ flip }: ReviewRound, position: number) {
  return (1 + (flip ? -position : position)) / 2
}

export function reviewPair(session: Session, round: ReviewRound, rawPreference: Curve, manual: Curve | null) {
  const a = { curve: reviewCurve(session, round, -1, rawPreference, manual) }
  const b = { curve: reviewCurve(session, round, 1, rawPreference, manual) }
  const center = { curve: reviewCurve(session, round, 0, rawPreference, manual) }
  return { a, b, center, ...musicContrast(a.curve, b.curve) }
}
