import type { Mark } from './inference'

// Keep one inverse per user action, not a copy of every pass or a fitted curve.
export type SweepUndo = { kind: 'add'; index: number } | { kind: 'edit' | 'delete'; index: number; mark: Mark }
export type Observations = { marks: Mark[]; sweepUndo?: SweepUndo[] }
const limit = 100

export function remember({ marks, sweepUndo = [] }: Observations, index: number, next: Mark[]) {
  const mark = marks[index]
  let inverse: SweepUndo
  if (next.length > marks.length) inverse = { kind: 'add', index }
  else if (next.length < marks.length) inverse = { kind: 'delete', index, mark }
  else {
    const revised = next[index]
    if (mark.lo === revised.lo && mark.hi === revised.hi && mark.db === revised.db && mark.excluded === revised.excluded) {
      return { marks, sweepUndo }
    }
    inverse = { kind: 'edit', index, mark }
  }
  const history = sweepUndo.slice(1 - limit)
  history.push(inverse)
  return { marks: next, sweepUndo: history }
}

export function undo({ marks, sweepUndo = [] }: Observations) {
  const inverse = sweepUndo.at(-1)
  if (!inverse) return { marks, sweepUndo }
  const next = marks.slice()
  if (inverse.kind === 'delete') next.splice(inverse.index, 0, inverse.mark)
  else if (inverse.kind === 'edit') next[inverse.index] = inverse.mark
  else next.pop()
  return { marks: next, sweepUndo: sweepUndo.slice(0, -1) }
}

// Verify the index in the state it would be applied to, including earlier deletes.
export function validUndo(marks: Mark[], history: SweepUndo[]): boolean {
  if (!Array.isArray(history) || history.length > limit) return false
  let count = marks.length
  for (let i = history.length - 1; i >= 0; i--) {
    const action = history[i]
    if (!action || !Number.isInteger(action.index) || action.index < 0) return false
    if (action.kind === 'add') {
      if (action.index !== count - 1) return false
      count--
      continue
    }
    if (action.kind !== 'edit' && action.kind !== 'delete') return false
    if (action.kind === 'delete') count++
    const m = action.mark
    if (action.index >= count || !m || !Number.isInteger(m.pass) || typeof m.excluded !== 'boolean'
      || !Number.isFinite(m.lo) || !Number.isFinite(m.hi) || m.lo < 20 - 1e-6 || m.hi > 20000 + 1e-6 || m.hi <= m.lo
      || !Number.isFinite(m.db) || Math.abs(m.db) > 36) return false
  }
  return true
}
