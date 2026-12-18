import { flat, index, N, OCT, type Curve } from './grid'
import type { Mark } from './inference'
import { correction, idCurve, type Session, type SweepReview } from './session'
import { limitEQ } from './upperEQ'

export function reviewStrengths(marks: Mark[], reviews?: SweepReview[]): number[] {
  const strengths = new Array<number>(marks.length).fill(1)
  if (!reviews) return strengths
  for (const { indices, strength } of reviews) {
    if (strength === null) continue
    for (const i of indices) if (!marks[i].excluded) strengths[i] = strength
  }
  return strengths
}

// The first six nonconstant cosine modes on the audible log grid span tilt
// and broad bands (at least ~1.4 octaves per lobe). They're orthogonal, so
// ridge regression is just a dot product and shrinkage per mode. Omit DC:
// a change in listening level isn't a change in balance.
let axes: Float64Array[] = []
function compensate(difference: Curve, marks: Mark[], end: number) {
  if (axes[0]?.length !== end) axes = Array.from({ length: 6 }, (_, j) => {
    const k = j + 1, axis = new Float64Array(end)
    const scale = Math.sqrt(2 / end / (1 + (k / 9) ** 2))
    for (let i = 0; i < end; i++) axis[i] = scale * Math.cos(Math.PI * k * (i + 0.5) / end)
    return axis
  })
  const result = flat()
  for (const axis of axes) {
    let amount = 0
    for (let i = 0; i < end; i++) amount += axis[i] * difference[i]
    for (let i = 0; i < end; i++) result[i] += amount * axis[i]
  }

  // Don't fill a protected hole back in with the broad adjustment. Ease
  // into it over a quarter octave, independent of how many spans overlap.
  let mask: Curve | undefined
  for (const { lo, hi, excluded } of marks) {
    if (!excluded) continue
    mask ??= flat().fill(1)
    const fade = OCT / 4
    const a = Math.floor(index(lo)), b = Math.ceil(index(hi))
    for (let i = Math.max(0, a - fade); i <= Math.min(end - 1, b + fade); i++) {
      const t = Math.max(a - i, i - b, 0) / fade
      mask[i] = Math.min(mask[i], t * t * (3 - 2 * t))
    }
  }
  let peak = 0
  for (let i = 0; i < end; i++) {
    if (mask) result[i] *= mask[i]
    peak = Math.max(peak, Math.abs(result[i]))
  }
  if (peak > 3) for (let i = 0; i < end; i++) result[i] *= 3 / peak
  return result
}

// limitEQ zeroes both interpolation samples bracketing the cutoff.
const audibleBins = (upperHz?: number) => upperHz === undefined ? N : Math.floor(index(upperHz))

function replay({ marks, upperHz }: Session, base: Curve) {
  const original = correction(base, marks)
  return (strengths: number[]) => {
    if (!strengths.some(x => x !== 1)) return { correction: original, compensation: idCurve }
    // Even a zero-dB report adds precision, changing later observations.
    // Omit muted reports entirely, but keep the original listening order.
    const kept: Mark[] = []
    for (let i = 0; i < marks.length; i++) {
      const mark = marks[i], strength = strengths[i]
      if (strength) kept.push(strength === 1 ? mark : { ...mark, db: mark.db * strength })
    }
    const edited = correction(base, kept)
    const difference = limitEQ(original.map((db, i) => db - edited[i]), upperHz)
    return { correction: edited, compensation: compensate(difference, marks, audibleBins(upperHz)) }
  }
}

export function reviewedLayers(session: Session, base = session.base.length ? new Float64Array(session.base) : idCurve) {
  const { marks, reviews } = session
  if (!reviews?.length) return { correction: correction(base, marks), compensation: idCurve }
  return replay(session, base)(reviewStrengths(marks, reviews))
}

// Peak contrast in dB, with up to 35% extra weight for removing a boost
// that stands out from both shoulders. More marks don't add up to a vote.
function impact(focus: Curve, end: number) {
  const mean = focus.reduce((sum, db) => sum + db, 0) / end
  let score = 0
  for (let i = 0; i < end; i++) {
    const db = focus[i] - mean
    const shoulder = Math.min(focus[Math.max(0, i - OCT / 4)], focus[Math.min(end - 1, i + OCT / 4)])
    const boost = Math.max(0, Math.min(-db, shoulder - focus[i]))
    score = Math.max(score, Math.abs(db) + 0.35 * boost)
  }
  return score
}

export function reviewCandidates(session: Session) {
  const { marks, reviews, upperHz } = session
  const strengths = reviewStrengths(marks, reviews)
  const active: number[] = []
  for (let i = 0; i < marks.length; i++) {
    if (!marks[i].excluded && marks[i].db && strengths[i]) active.push(i)
  }
  const candidates: { indices: number[]; focus: Curve; score: number }[] = []
  if (!active.length) return candidates

  // The starting EQ (including bridged holes), preference and manual layers
  // cancel in the difference. Rank regions by the sweep actually left there,
  // not by summing reports that might have undone one another on a later pass.
  const run = replay(session, idCurve), current = run(strengths)
  const sweep = limitEQ(current.correction, upperHz)
  const groups: { indices: number[]; hi: number; peak: number }[] = []
  for (const i of active.sort((a, b) => marks[a].lo - marks[b].lo)) {
    const { lo, hi } = marks[i]
    const right = Math.ceil(index(hi))
    let peak = 0
    for (let j = Math.max(0, Math.floor(index(lo))); j <= right; j++) peak = Math.max(peak, sweep[j] * 1.35, -sweep[j])
    if (!peak) continue
    const last = groups.at(-1)
    if (!last || lo > last.hi) groups.push({ indices: [i], hi, peak })
    else {
      last.indices.push(i)
      // Only group reports sharing a common interval, not a chain of
      // touching marks that could stretch across the whole sweep.
      last.hi = Math.min(last.hi, hi)
      last.peak = Math.max(last.peak, peak)
    }
  }

  const end = audibleBins(upperHz)
  const trial = strengths.slice()
  function compare(indices: number[], discount: number) {
    indices.sort((a, b) => a - b)
    for (const i of indices) trial[i] = 0
    const muted = run(trial)
    for (const i of indices) trial[i] = strengths[i]
    const focus = limitEQ(muted.correction.map((db, i) => db - current.correction[i]
      + muted.compensation[i] - current.compensation[i]), upperHz)
    const score = impact(focus, end)
    if (score >= 0.3) candidates.push({ indices, focus, score: score * discount })
  }

  // Cap exact counterfactual replays, even for long, many-pass sessions.
  // Prefer one actionable region over a similarly audible global change.
  const ranked = groups.filter(group => group.peak >= 0.3).sort((a, b) => b.peak - a.peak)
  if (ranked.length > 1) compare(ranked.flatMap(group => group.indices), 0.85)
  for (const group of ranked.slice(0, 6)) compare(group.indices, 1)
  return candidates.sort((a, b) => b.score - a.score)
}
