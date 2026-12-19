import { clamp } from './grid'
import type { Mark } from './inference'

// A deep dip can be a cancellation. A cut at the same frequency isn't
// trying to fill a null, so only boosts are held back completely on music.
export function suspect(m: Mark) {
  return Math.abs(m.db) >= 4 && m.hi >= 6500 && m.lo <= 10500
}

// Listening defaults, not probabilities or estimates of the listener's HRTF.
// Ease between the same widths used when suggesting a boost in Sweep.
function startingStrength(mark: Mark) {
  const { lo, hi, db, excluded } = mark
  if (excluded || !db) return 1
  const center = Math.sqrt(lo * hi), width = Math.log2(hi / lo)
  if (db >= 4 && center >= 6500 && center <= 10500 && width <= 1 / 3) return 0
  const narrow = clamp((1 / 3 - width) / (1 / 3 - 1 / 8), 0, 1)
  const treble = clamp((center - 4000) / 2000, 0, 1)
  const amount = db > 0 ? 0.5 - 0.25 * narrow * treble : 0.75 - 0.15 * narrow * treble
  return Math.round(20 * amount) / 20
}

export function estimatedStrengths(marks: Mark[]) {
  const levels = marks.map(startingStrength)
  // Repeated passes can undo part of an earlier adjustment at the same spot.
  // Don't turn a boost and its matching cut into a new peak or dip by
  // attenuating one more than the other. Keep distinct nearby marks separate.
  for (let i = 1; i < marks.length; i++) {
    const m = marks[i]
    if (m.excluded || !m.db) continue
    for (let j = i - 1; j >= 0; j--) {
      const earlier = marks[j]
      if (earlier.excluded || earlier.db * m.db >= 0) continue
      const intersection = Math.min(m.hi, earlier.hi) - Math.max(m.lo, earlier.lo)
      if (intersection < 0.8 * (Math.max(m.hi, earlier.hi) - Math.min(m.lo, earlier.lo))) continue
      levels[i] = levels[j] = Math.min(levels[i], levels[j])
      break
    }
  }
  return levels
}
