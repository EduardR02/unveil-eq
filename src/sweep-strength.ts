import { clamp, index } from './grid'
import { minMarkRadius, type Mark } from './inference'

// Strong changes here often move with fit, so Sweep warns about both. A deep
// dip can also be a cancellation. A cut isn't trying to fill a null, so only
// boosts are protected automatically and held back completely on music.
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
  if (!marks.some(m => !m.excluded && m.db < 0) || !marks.some(m => !m.excluded && m.db > 0)) return levels
  // Sweep uses a minimum width, so even taps at different speeds can
  // describe the same modeled interval. Group all matches, not just pairs.
  const spans = marks.map(({ lo, hi }, i) => {
    const a = index(lo), b = index(hi), mid = (a + b) / 2
    const radius = Math.max(minMarkRadius, (b - a) / 2)
    return { left: mid - radius, right: mid + radius, parent: i }
  })
  function root(i: number) {
    while (spans[i].parent !== i) {
      spans[i].parent = spans[spans[i].parent].parent
      i = spans[i].parent
    }
    return i
  }
  for (let i = 1; i < marks.length; i++) {
    if (marks[i].excluded || !marks[i].db) continue
    const { left, right } = spans[i]
    for (let j = 0; j < i; j++) {
      if (marks[j].excluded || marks[j].db * marks[i].db >= 0) continue
      const span = spans[j]
      const overlap = Math.min(right, span.right) - Math.max(left, span.left)
      if (overlap < 0.8 * (Math.max(right, span.right) - Math.min(left, span.left))) continue
      const earlier = root(j)
      levels[i] = Math.min(levels[i], levels[earlier])
      spans[earlier].parent = i
    }
  }
  for (let i = 0; i < levels.length; i++) levels[i] = levels[root(i)]
  return levels
}
