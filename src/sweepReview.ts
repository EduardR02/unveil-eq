import { clamp, flat, index, N, OCT, type Curve } from './grid'
import type { Choice, Mark } from './inference'
import { correction, idCurve, type Session, type SweepReview } from './session'
import { limitEQ } from './upperEQ'

function setStrength(levels: number[], marks: Mark[], indices: number[], strength: number) {
  for (const i of indices) if (!marks[i].excluded) levels[i] = strength
}

export function reviewStrengths(marks: Mark[], reviews?: SweepReview[]): number[] {
  const strengths = new Array<number>(marks.length).fill(1)
  if (!reviews) return strengths
  for (const { indices, strength } of reviews) {
    if (strength === null) continue
    setStrength(strengths, marks, indices, strength)
  }
  return strengths
}

// limitEQ zeroes both interpolation samples bracketing the cutoff.
const audibleBins = (upperHz?: number) => upperHz === undefined ? N : Math.floor(index(upperHz))

// Don't fill protected holes back in. Ease into each over a quarter octave,
// independent of how many spans overlap.
function protection(marks: Mark[], end: number) {
  const mask = flat().fill(1, 0, end)
  for (const { lo, hi, excluded } of marks) {
    if (!excluded) continue
    const fade = OCT / 4
    const a = Math.floor(index(lo)), b = Math.ceil(index(hi))
    for (let i = Math.max(0, a - fade); i <= Math.min(end - 1, b + fade); i++) {
      const t = Math.max(a - i, i - b, 0) / fade
      mask[i] = Math.min(mask[i], t * t * (3 - 2 * t))
    }
  }
  return mask
}

type Axis = { direction: Curve; weights: Curve; value: number; heard: number }
type Alternative = { levels: number[] } | { off: Alternative; on: Alternative; strength: number; result?: Curve } | Curve

function replay({ marks, reviews, choices, upperHz }: Session) {
  const changes: Curve[] = []
  const original = correction(idCurve, marks, changes)
  let accepted = 0
  const parts = marks.map(mark => mark.excluded ? idCurve : changes[accepted++])
  const strengths = reviewStrengths(marks)
  const end = audibleBins(upperHz), fade = limitEQ(flat().fill(1), upperHz)
  const mask = protection(marks, end), axes: Axis[] = []
  let sweep = original, compensation = idCurve

  // A deliberate interior position gives a line optimum, not an absolute
  // target. Remember the sweep and compensation actually playing at the time
  // of that decision. The unchanged preference and manual layers cancel.
  function hear({ direction, value, fineTune }: Choice) {
    if (fineTune || value === null || Math.abs(value) >= 0.98) return
    const offset = direction.reduce((sum, db) => sum + db, 0) / N
    const raw = flat(), weights = flat()
    let total = 0
    for (let i = 0; i < end; i++) {
      raw[i] = (direction[i] - offset) * mask[i]
      total += raw[i] * fade[i]
    }
    // Center the audible direction. Its dot with a constant is zero, so we
    // needn't center the alternative-minus-heard difference separately.
    let norm = 0
    for (let i = 0; i < end; i++) {
      const d = raw[i] * fade[i] - total / end
      norm += d * d
      weights[i] = d * fade[i]
    }
    if (norm < 1e-12) return
    let heard = 0
    for (let i = 0; i < end; i++) {
      weights[i] /= norm
      heard += weights[i] * (sweep[i] + compensation[i])
    }
    axes.push({ direction: raw, weights, value, heard })
  }

  function project(alternative: Curve) {
    if (!axes.length || alternative === original) return idCurve
    const result = flat()
    for (const { direction, weights, value, heard } of axes) {
      // For centered squared dB loss the slider shift is -d·delta / d·d.
      // Use only its remaining travel and stop before any bin exceeds 3 dB.
      let shift = heard
      for (let i = 0; i < end; i++) shift -= weights[i] * (alternative[i] + result[i])
      shift = clamp(shift, -1 - value, 1 - value)
      for (let i = 0; i < end; i++) {
        const next = result[i] + shift * direction[i]
        if (next > 3) shift = (3 - result[i]) / direction[i]
        if (next < -3) shift = (-3 - result[i]) / direction[i]
      }
      for (let i = 0; i < end; i++) result[i] = clamp(result[i] + shift * direction[i], -3, 3)
    }
    return result
  }

  // Innovations already include precision, sequential clipping and exclusions.
  // Changing a strength never changes what a later report was responding to.
  function render(levels: number[]) {
    if (levels.every(s => s === 1)) return original
    const result = flat()
    for (let j = 0; j < parts.length; j++) {
      if (!levels[j] || parts[j] === idCurve) continue
      for (let i = 0; i < N; i++) result[i] += parts[j][i] * levels[j]
    }
    return result
  }

  // Clamping is nonlinear: interpolate the two bounded alternatives, not a
  // projection of the interpolated sweep. An endpoint can itself be a mix
  // already heard (e.g. restoring B after partially reducing A). Keep those
  // recipes until the next guided choice, evaluating each at most once.
  const blends = new Map<string, Alternative>()
  function endpoint() {
    return blends.get(strengths.join(',')) ?? { levels: strengths.slice() }
  }
  function resolve(plan: Alternative): Curve {
    if (plan instanceof Float64Array) return plan
    if ('levels' in plan) return project(render(plan.levels))
    if (plan.result) return plan.result
    const off = resolve(plan.off), on = resolve(plan.on)
    plan.result = off.map((db, i) => db + plan.strength * (on[i] - db))
    return plan.result
  }
  let pending = false, choice = 0
  function commit() {
    if (!pending) return
    sweep = render(strengths)
    const blend = blends.get(strengths.join(','))
    compensation = blend ? resolve(blend) : project(sweep)
    pending = false
  }
  function listen(until: number) {
    if (choice === until) return
    commit()
    const previous = axes.length
    while (choice < until) hear(choices[choice++])
    if (axes.length !== previous) {
      blends.clear()
      blends.set(strengths.join(','), compensation)
    }
  }
  for (const { strength, indices, after } of reviews ?? []) {
    if (strength === null) continue
    listen(after)
    if (axes.length && strength > 0 && strength < 1) {
      setStrength(strengths, marks, indices, 0)
      const off = endpoint()
      setStrength(strengths, marks, indices, 1)
      const on = endpoint()
      setStrength(strengths, marks, indices, strength)
      blends.set(strengths.join(','), { off, on, strength })
    } else {
      setStrength(strengths, marks, indices, strength)
    }
    pending = true
  }
  commit()

  function mute(indices: number[]) {
    listen(choices.length)
    const muted = sweep.slice(), trial = strengths.slice()
    for (const j of indices) {
      trial[j] = 0
      for (let i = 0; i < N; i++) muted[i] -= strengths[j] * parts[j][i]
    }
    const blend = blends.get(trial.join(','))
    const adjusted = blend ? resolve(blend) : project(muted)
    for (let i = 0; i < N; i++) muted[i] += adjusted[i] - sweep[i] - compensation[i]
    return limitEQ(muted, upperHz)
  }
  return { sweep, compensation, strengths, parts, mute, fade }
}

export function reviewedLayers(session: Session, base = session.base.length ? new Float64Array(session.base) : idCurve) {
  const { marks, reviews } = session
  if (!reviews?.some(r => r.strength !== null && r.strength !== 1)) {
    return { correction: correction(base, marks), compensation: idCurve }
  }
  const { sweep, compensation } = replay(session)
  if (base === idCurve) return { correction: sweep, compensation }
  const baseline = correction(base, marks.filter(m => m.excluded))
  for (let i = 0; i < N; i++) sweep[i] += baseline[i]
  return { correction: sweep, compensation }
}

// Peak contrast in dB, with up to 35% extra weight for removing a boost
// that stands out from both shoulders. More marks don't add up to a vote.
function impact(focus: Curve, end: number) {
  const mean = focus.reduce((sum, db) => sum + db, 0) / end
  let peak = 0, score = 0
  for (let i = 0; i < end; i++) {
    const db = focus[i] - mean
    const shoulder = Math.min(focus[Math.max(0, i - OCT / 4)], focus[Math.min(end - 1, i + OCT / 4)])
    const boost = Math.max(0, Math.min(-db, shoulder - focus[i]))
    peak = Math.max(peak, Math.abs(db))
    score = Math.max(score, Math.abs(db) + 0.35 * boost)
  }
  return { peak, score }
}

export function reviewCandidates(session: Session) {
  const { marks, upperHz } = session
  const candidates: { indices: number[]; focus: Curve; score: number; priority: number }[] = []
  if (!marks.some(mark => !mark.excluded && mark.db)) return candidates
  const { sweep, strengths, parts, mute, fade } = replay(session)
  const end = audibleBins(upperHz)
  const active: number[] = []
  for (let i = 0; i < marks.length; i++) {
    if (!marks[i].excluded && marks[i].db && strengths[i]) active.push(i)
  }
  const groups: { indices: number[]; hi: number }[] = []
  for (const i of active.sort((a, b) => marks[a].lo - marks[b].lo)) {
    const { lo, hi } = marks[i]
    const last = groups.at(-1)
    if (!last || lo > last.hi) groups.push({ indices: [i], hi })
    else {
      last.indices.push(i)
      // Only group reports sharing a common interval, not a chain of
      // touching marks that could stretch across the whole sweep.
      last.hi = Math.min(last.hi, hi)
    }
  }

  // Rank by the net surviving correction from this cluster, not the loudest
  // mark, number of reports, or energy leaking in from a neighboring group.
  const net = flat()
  const ranked: { indices: number[]; peak: number; boost: boolean }[] = []
  for (const { indices } of groups) {
    net.fill(0)
    for (const j of indices) for (let i = 0; i < end; i++) net[i] += strengths[j] * parts[j][i]
    let up = 0, down = 0
    for (let i = 0; i < end; i++) {
      const db = net[i] * fade[i]
      if (db * sweep[i] <= 0) continue
      up = Math.max(up, Math.min(db, sweep[i] * fade[i]))
      down = Math.max(down, Math.min(-db, -sweep[i] * fade[i]))
    }
    if (Math.max(up, down) >= 0.3) ranked.push({ indices, peak: Math.max(up * 1.35, down), boost: up > down })
  }
  function compare(indices: number[], discount: number) {
    indices.sort((a, b) => a - b)
    const focus = mute(indices)
    const { score, peak } = impact(focus, end)
    if (score < 0.3) return
    candidates.push({ indices, focus, score: score * discount, priority: score / peak * discount })
  }

  ranked.sort((a, b) => b.peak - a.peak)
  const boosts = ranked.filter(group => group.boost)
  if (ranked.length > 1) compare(ranked.flatMap(group => group.indices), 0.85)
  const individual = ranked.slice(0, 6)
  if (boosts.length > 1 && boosts.length < ranked.length) compare(boosts.flatMap(group => group.indices), 0.95)
  if (boosts.length === 1 && !individual.includes(boosts[0])) individual.push(boosts[0])
  for (const group of individual) compare(group.indices, 1)
  return candidates.sort((a, b) => b.score - a.score)
}
