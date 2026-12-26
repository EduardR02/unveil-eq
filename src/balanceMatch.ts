import { index, N, OCT } from './grid'
import type { MatchMode } from './loudness'

// A pure bass question, of any shape: little changes above 400 Hz, up to
// the fade at the hearing limit. Common gain, travel and A/B order don't matter.
export function bassOnly(direction: ArrayLike<number>, upperHz?: number) {
  const rest = Math.ceil(index(400)), end = upperHz === undefined ? N : Math.ceil(index(upperHz) - OCT / 12)
  let top = -Infinity, bottom = Infinity, max = -Infinity, min = Infinity
  for (let i = 0; i < end; i++) {
    top = Math.max(top, direction[i])
    bottom = Math.min(bottom, direction[i])
    if (i < rest) continue
    max = Math.max(max, direction[i])
    min = Math.min(min, direction[i])
  }
  return max - min < 0.2 * (top - bottom)
}

// Adaptive turns everything else down to make up for a bass boost, which is
// distracting when the bass is all that changes. What the listener picks for
// this question always wins, and so does a default other than Adaptive.
export function questionMatch(preferred: MatchMode, direction: ArrayLike<number>, upperHz?: number, picked?: MatchMode): MatchMode {
  return picked ?? (preferred === 'adaptive' && bassOnly(direction, upperHz) ? 'off' : preferred)
}
