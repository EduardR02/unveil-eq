import { add, type Curve } from './grid'
import { musicContrast } from './musicContrast'
import type { Session, SweepReview } from './session'
import { reviewedLayers, reviewStrengths } from './sweepReview'
import { limitEQ } from './upperEQ'

export function withReview(session: Session, indices: number[], strength: number): Session {
  const after = session.choices.length
  const review: SweepReview = { indices, guided: false, strength, after, local: 'set' }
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

export function strengthAt(position: number) {
  return (1 + position) / 2
}

// Render once per endpoint. Moving the slider only blends dB samples; it
// never needs to replay the sweep or all the listener's decisions again.
export function reviewCurve({ a, b }: { a: { curve: Curve }; b: { curve: Curve } }, position: number) {
  const t = strengthAt(position)
  return a.curve.map((db, i) => db * (1 - t) + t * b.curve[i])
}

export function reviewPair(session: Session, indices: number[], rawPreference: Curve, manual: Curve | null) {
  function endpoint(position: number) {
    const { correction, compensation } = reviewedLayers(withReview(session, indices, strengthAt(position)), undefined, session.upperHz)
    const curve = add(correction, limitEQ(add(rawPreference, compensation), session.upperHz))
    if (manual) for (let i = 0; i < curve.length; i++) curve[i] += manual[i]
    return { curve }
  }
  const a = endpoint(-1), b = endpoint(1)
  const center = { curve: reviewCurve({ a, b }, 0) }
  return { a, b, center, ...musicContrast(a.curve, b.curve) }
}
