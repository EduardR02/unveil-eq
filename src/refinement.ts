import { flat, type Curve } from './grid'
import { center, number, type Session, type SweepReview } from './session'
import type { Mark } from './inference'
import { reviewCandidates, sweepAxes } from './sweepReview'

export type Axes = [number[], number[]]
// A null coordinate leaves the group's different saved strengths intact.
export type Point = { x: number | null; y: number | null }
type Coverage = (first: Curve, midpoint: Curve, second: Curve) => number

// Keep two existing levels independent when possible. Otherwise group
// by correction type, then by the widest frequency gap.
export function splitMarks(marks: Mark[], levels: number[], indices: number[]): Axes | undefined {
  if (indices.length < 2) return
  const ordered = indices.slice().sort((i, j) => center(marks[i]) - center(marks[j]))
  const first = levels[ordered[0]]
  const other = ordered.find(i => levels[i] !== first)
  if (other !== undefined && ordered.every(i => levels[i] === first || levels[i] === levels[other])) {
    return [ordered.filter(i => levels[i] === first), ordered.filter(i => levels[i] !== first)]
  }
  const cuts = ordered.filter(i => marks[i].db < 0)
  if (cuts.length && cuts.length < ordered.length) return [cuts, ordered.filter(i => marks[i].db >= 0)]
  let split = 1, widest = 0
  for (let i = 1; i < ordered.length; i++) {
    const gap = center(marks[ordered[i]]) / center(marks[ordered[i - 1]])
    if (gap > widest) { widest = gap; split = i }
  }
  return [ordered.slice(0, split), ordered.slice(split)]
}

// For a known passage both directions need independent musical contrast.
// For live audio the next bars are unknown, so rank by correction impact.
export function suggestAxes(session: Session, levels: number[], total: Curve, coverage?: Coverage): Axes | undefined {
  const candidates = reviewCandidates(session).filter(({ indices }) => indices.every(i => levels[i] === levels[indices[0]]))
  if (candidates.length < 2) return
  function ordered(a: number[], b: number[]): Axes {
    return session.marks[a[0]].lo < session.marks[b[0]].lo ? [a, b] : [b, a]
  }
  if (!coverage) return ordered(candidates[0].indices, candidates[1].indices)
  // Candidates describe removing the *current* amount. The pad spans the
  // original amount, even when some of it was previously turned down.
  for (const { focus, indices } of candidates) {
    const level = levels[indices[0]]
    if (level !== 1) for (let k = 0; k < focus.length; k++) focus[k] /= level
  }
  const midpoint = flat()
  let best = 0, pair: Axes | undefined
  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i]
    for (let j = 0; j < i; j++) {
      const b = candidates[j]
      const x = levels[a.indices[0]] - 0.5, y = levels[b.indices[0]] - 0.5
      for (let k = 0; k < midpoint.length; k++) midpoint[k] = total[k] + a.focus[k] * x + b.focus[k] * y
      const score = coverage(a.focus, midpoint, b.focus) * Math.sqrt(a.priority * b.priority)
      if (score > best) {
        best = score
        pair = ordered(a.indices, b.indices)
      }
    }
  }
  return pair
}

export function graphCeiling(settings: { curve: Curve }[]) {
  let ceiling = 0
  for (const { curve } of settings) for (const db of curve) ceiling = Math.max(ceiling, Math.abs(db))
  return ceiling
}

export function refinement(session: Session, axes: Axes, levels: number[], total: Curve) {
  const { marks } = session
  const [h, v] = sweepAxes(session, axes, levels)
  const start = { x: h.start, y: v.start }
  const kinds = axes.map(group => group.every(i => marks[i].db < 0) ? 'cut'
    : group.every(i => marks[i].db > 0) ? 'boost' : 'adjustment')
  const labels: [string, string] = ['', '']
  const members: [string, string] = ['', '']
  for (const [axis, indices] of axes.entries()) {
    if (indices.length === 1) {
      labels[axis] = `${number(center(marks[indices[0]]))} Hz ${kinds[axis]}`
      continue
    }
    const frequencies = indices.map(i => center(marks[i])).sort((a, b) => a - b)
    members[axis] = `${frequencies.map(number).join('\u00a0· ')}\u00a0Hz`
    labels[axis] = `${indices.length} ${kinds[axis]}s`
  }
  if (labels[0] === labels[1]) {
    if (members[0]) {
      const group = kinds[0] === 'adjustment' ? 'group' : `${kinds[0]} group`
      labels[0] = `first ${group}`
      labels[1] = `second ${group}`
    } else {
      for (const i of [0, 1]) labels[i] += ` (#${axes[i][0] + 1})`
    }
  }
  const silent = (c?: Curve) => !c || c.every(db => Math.abs(db) < 1e-6)
  const silentX = silent(h.full) && silent(h.saved), silentY = silent(v.full) && silent(v.saved)
  function curve({ x, y }: Point) {
    if (silentX) x = null
    if (silentY) y = null
    if ((x === null || x === start.x) && (y === null || y === start.y)) return total
    const dx = x === null ? 0 : x - (start.x ?? 0), dy = y === null ? 0 : y - (start.y ?? 0)
    const removeX = x === null ? undefined : h.saved, removeY = y === null ? undefined : v.saved
    const result = flat()
    let changed = false
    for (let i = 0; i < total.length; i++) {
      const delta = dx * h.full[i] + dy * v.full[i] - (removeX?.[i] ?? 0) - (removeY?.[i] ?? 0)
      if (Math.abs(delta) >= 1e-6) changed = true
      result[i] = total[i] + delta
    }
    return changed ? result : total
  }
  // Reset follows the dot, even if the upper limit hides its movement.
  // Omit a hidden axis entirely so saving its partner can't overwrite it.
  function draft(point: Point) {
    if (point.x === start.x && point.y === start.y) return null
    const current = curve(point)
    const change = current === total ? null : silentX ? { x: null, y: point.y } : silentY ? { x: point.x, y: null } : point
    return { curve: current, change }
  }
  // Bound both the square and the extra edges where one group stays mixed.
  const a = { curve: curve({ x: 0, y: 0 }) }, b = { curve: curve({ x: 1, y: 1 }) }
  const corners = [{ curve: curve({ x: 1, y: 0 }) }, { curve: curve({ x: 0, y: 1 }) }]
  if (start.x === null) corners.push({ curve: curve({ x: null, y: 0 }) }, { curve: curve({ x: null, y: 1 }) })
  if (start.y === null) corners.push({ curve: curve({ x: 0, y: null }) }, { curve: curve({ x: 1, y: null }) })
  const saved = { curve: total }
  const ceiling = graphCeiling([a, b, ...corners, saved])
  const midpoint = curve({ x: 0.5, y: 0.5 })
  return { start, labels, members, ceiling, curve, draft, horizontal: h.full, vertical: v.full, midpoint,
    inaudible: silentX && silentY, limited: silentX || silentY, endpoints: { a, b, corners, center: saved } }
}

export function padReview([first, second]: Axes, { x, y }: Point, after: number): SweepReview {
  if (x === null) return { guided: false, local: 'set', after, indices: second, strength: y }
  const review: SweepReview = { guided: false, local: 'set', after, indices: first, strength: x }
  if (y !== null) review.second = { indices: second, strength: y }
  return review
}
