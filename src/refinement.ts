import { flat, type Curve } from './grid'
import { center, number, type Session, type SweepReview } from './session'
import type { Mark } from './inference'
import { reviewCandidates, sweepAxes } from './sweepReview'

export type Axes = [number[], number[]]
export type Point = { x: number; y: number }
type Coverage = (first: Curve, midpoint: Curve, second: Curve) => number

// A coordinate is the absolute fraction of each mark's original adjustment.
// Never average unequal strengths just to make the saved mix fit on a pad.
export function splitMarks(marks: Mark[], levels: number[], indices: number[]): Axes | undefined {
  if (indices.length < 2) return
  const ordered = indices.slice().sort((i, j) => center(marks[i]) - center(marks[j]))
  const first = levels[ordered[0]]
  const other = ordered.find(i => levels[i] !== first)
  if (other !== undefined) {
    if (ordered.some(i => levels[i] !== first && levels[i] !== levels[other])) return
    return [ordered.filter(i => levels[i] === first), ordered.filter(i => levels[i] !== first)]
  }
  const cuts = ordered.filter(i => marks[i].db < 0)
  if (cuts.length && cuts.length < ordered.length) return [cuts, ordered.filter(i => marks[i].db > 0)]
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
  const [horizontal, vertical] = sweepAxes(session, axes)
  const start = { x: levels[axes[0][0]], y: levels[axes[1][0]] }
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
  function curve({ x, y }: Point) {
    if (x === start.x && y === start.y) return total
    const result = flat()
    for (let i = 0; i < total.length; i++) result[i] = total[i] + (x - start.x) * horizontal[i] + (y - start.y) * vertical[i]
    return result
  }
  // The maximum of a linear combination on this rectangle is at a corner.
  const a = { curve: curve({ x: 0, y: 0 }) }, b = { curve: curve({ x: 1, y: 1 }) }
  const corners = [{ curve: curve({ x: 1, y: 0 }) }, { curve: curve({ x: 0, y: 1 }) }]
  const ceiling = graphCeiling([a, b, ...corners])
  const midpoint = curve({ x: 0.5, y: 0.5 })
  return { start, labels, members, ceiling, curve, horizontal, vertical, midpoint, endpoints: { a, b, corners, center: { curve: total } } }
}

export function padReview([first, second]: Axes, { x, y }: Point, after: number): SweepReview {
  return { guided: false, local: 'set', after, indices: first, strength: x, second: { indices: second, strength: y } }
}
