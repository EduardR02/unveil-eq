import type { Mark } from './inference'
import type { SweepReview } from './session'

// Only the reviews that actually lost a member need an inverse. Their slots
// and indices are relative to the state immediately before this action.
type Revision = { kind: 'edit' | 'delete'; index: number; mark: Mark; restore?: { at: number; review: SweepReview }[] }
export type SweepUndo = { kind: 'add'; index: number } | Revision
export type Observations = { marks: Mark[]; sweepUndo?: SweepUndo[]; reviews?: SweepReview[] }
const limit = 100

type Destination = (index: number) => number | undefined
function positions(at: number, change: 'insert' | 'edit' | 'delete'): Destination {
  if (change === 'insert') return i => i < at ? i : i + 1
  return i => i === at ? undefined : change === 'delete' && i > at ? i - 1 : i
}

function moveIndices(indices: number[], destination: Destination) {
  let moved: number[] | undefined
  for (let i = 0; i < indices.length; i++) {
    const index = destination(indices[i])
    if (!moved && index !== indices[i]) moved = indices.slice(0, i)
    if (index !== undefined) moved?.push(index)
  }
  return moved ?? indices
}

function moveReview(review: SweepReview, destination: Destination): SweepReview | undefined {
  const indices = moveIndices(review.indices, destination)
  const { second } = review
  if (!second) {
    if (!indices.length) return
    if (indices === review.indices) return review
    if (!review.from || indices.length === review.indices.length) return { ...review, indices }
    const from = review.from.filter((_, i) => destination(review.indices[i]) !== undefined)
    return { ...review, indices, from }
  }
  const other = moveIndices(second.indices, destination)
  if (indices === review.indices && other === second.indices) return review
  if (!indices.length && !other.length) return
  const { after, guided, local, strength } = review
  if (!indices.length) return { after, guided, local, indices: other, strength: second.strength }
  if (!other.length) return { after, guided, local, indices, strength }
  return { ...review, indices, second: other === second.indices ? second : { ...second, indices: other } }
}

function moveReviews(reviews: SweepReview[] | undefined, destination: Destination, inverse?: Revision) {
  if (!reviews?.length) return
  let moved: SweepReview[] | undefined
  for (let at = 0; at < reviews.length; at++) {
    const review = reviews[at]
    const next = moveReview(review, destination)
    if (next !== review) {
      moved ??= reviews.slice(0, at)
      if (inverse && (review.indices.includes(inverse.index) || review.second?.indices.includes(inverse.index))) {
        (inverse.restore ??= []).push({ at, review })
      }
    }
    if (next) moved?.push(next)
  }
  if (!moved) return reviews
  return moved.length ? moved : undefined
}

// For callers replacing the raw list without a Sweep action, only an
// unambiguous immutable object identity proves a mark survived. Never match
// by frequency or by value: two separate observations can be identical.
export function retainedReviews({ marks, reviews }: Observations, next: Mark[]) {
  if (!reviews?.length) return
  const source = new Map<Mark, number | undefined>()
  for (const [i, mark] of marks.entries()) source.set(mark, source.has(mark) ? undefined : i)
  const destination = new Map<number, number | undefined>()
  for (const [i, mark] of next.entries()) {
    const from = source.get(mark)
    if (from !== undefined && !mark.excluded) destination.set(from, destination.has(from) ? undefined : i)
  }
  return moveReviews(reviews, i => destination.get(i))
}

// A music undo shortens the prefix we can safely rejoin. Walk that boundary
// backwards through Sweep edits: a completely hidden review takes no live
// slot, whereas a partially surviving group must still be in the prefix.
export function trimReviewUndo(history?: SweepUndo[], choices = -1, reviews = Infinity) {
  if (!history) return
  let trimmed: SweepUndo[] | undefined
  for (let i = history.length - 1; i >= 0; i--) {
    const action = history[i]
    if (action.kind === 'add' || !action.restore) continue
    let kept = 0
    for (const { at, review } of action.restore) {
      if (review.after > choices || at > reviews) break
      if (!review.second && review.indices.length === 1) reviews++
      else if (at === reviews) break
      kept++
    }
    if (kept === action.restore.length) continue
    trimmed ??= history.slice()
    trimmed[i] = kept ? { ...action, restore: action.restore.slice(0, kept) }
      : { kind: action.kind, index: action.index, mark: action.mark }
  }
  return trimmed ?? history
}

export function remember({ marks, sweepUndo = [], reviews }: Observations, index: number, next: Mark[]) {
  if (marks === next) return { marks, sweepUndo, reviews }
  const mark = marks[index]
  let inverse: SweepUndo
  if (next.length > marks.length) {
    inverse = { kind: 'add', index }
    if (index < marks.length) reviews = moveReviews(reviews, positions(index, 'insert'))
  } else {
    const kind = next.length < marks.length ? 'delete' : 'edit'
    const revised = next[index]
    if (kind === 'edit' && mark.lo === revised.lo && mark.hi === revised.hi && mark.db === revised.db
      && mark.excluded === revised.excluded && mark.pass === revised.pass
      && String(mark.slope) === String(revised.slope)) return { marks, sweepUndo, reviews }
    inverse = { kind, index, mark }
    reviews = moveReviews(reviews, positions(index, kind), inverse)
  }
  const history = sweepUndo.slice(1 - limit)
  history.push(inverse)
  return { marks: next, sweepUndo: history, reviews }
}

// Both the decoder and Undo walk backwards on their own private mark array.
export function applyInverse(marks: Mark[], inverse: SweepUndo) {
  if (inverse.kind === 'delete') marks.splice(inverse.index, 0, inverse.mark)
  else if (inverse.kind === 'edit') marks[inverse.index] = inverse.mark
  else if (inverse.index === marks.length - 1) marks.pop()
  else marks.splice(inverse.index, 1)
}

type Axis = Pick<SweepReview, 'indices' | 'strength' | 'from'>
function sameAxis(a?: Axis, b?: Axis) {
  if (a === b) return true
  return !!a && !!b && a.strength === b.strength && a.indices.length === b.indices.length
    && a.indices.every((n, i) => n === b.indices[i] && a.from?.[i] === b.from?.[i])
}

function restoreReviews(current: SweepReview[] = [], { index, restore }: Revision) {
  const merged: SweepReview[] = []
  const omit = positions(index, 'edit')
  let cursor = 0
  for (const { at, review } of restore!) {
    while (merged.length < at && cursor < current.length) merged.push(current[cursor++])
    if (merged.length !== at) break
    const survivor = moveReview(review, omit)
    const live = current[cursor]
    // A later guided check may have filled the vacancy. Keep its status.
    const guided = review.guided && !current.some(r => r.guided && (!survivor || r !== live))
    if (survivor) {
      // Never replace a different decision, even with a stale imported inverse.
      if (!live || survivor.after !== live.after || guided !== live.guided || survivor.local !== live.local || survivor.direct !== live.direct
        || !sameAxis(survivor, live) || !sameAxis(survivor.second, live.second)) break
      cursor++
    } else if (review.after < (merged.at(-1)?.after ?? 0) || live && review.after > live.after) break
    merged.push(review.guided === guided ? review : { ...review, guided })
  }
  while (cursor < current.length) merged.push(current[cursor++])
  return merged.length ? merged : undefined
}

export function undo({ marks, sweepUndo = [], reviews }: Observations) {
  const inverse = sweepUndo.at(-1)
  if (!inverse) return { marks, sweepUndo, reviews }
  const next = marks.slice()
  applyInverse(next, inverse)
  const { kind, index } = inverse
  reviews = moveReviews(reviews, positions(index, kind === 'delete' ? 'insert' : kind === 'add' ? 'delete' : 'edit'))
  if (kind !== 'add' && inverse.restore) reviews = restoreReviews(reviews, inverse)
  return { marks: next, sweepUndo: sweepUndo.slice(0, -1), reviews }
}

// Verify the index in the state it would be applied to, including earlier deletes.
export function validUndo(marks: Mark[], history: SweepUndo[], maxMarks = Infinity): boolean {
  if (!Array.isArray(history) || history.length > limit) return false
  let count = marks.length
  for (let i = history.length - 1; i >= 0; i--) {
    const action = history[i]
    if (!action || !Number.isInteger(action.index) || action.index < 0) return false
    if (action.kind === 'add') {
      if (action.index >= count) return false
      count--
      continue
    }
    if (action.kind !== 'edit' && action.kind !== 'delete') return false
    if (action.kind === 'delete' && ++count > maxMarks) return false
    const m = action.mark
    if (action.index >= count || !m || !Number.isInteger(m.pass) || typeof m.excluded !== 'boolean'
      || !Number.isFinite(m.lo) || !Number.isFinite(m.hi) || m.lo < 20 - 1e-6 || m.hi > 20000 + 1e-6 || m.hi <= m.lo
      || !Number.isFinite(m.db) || Math.abs(m.db) > 36) return false
    if (action.restore !== undefined) {
      if (!Array.isArray(action.restore) || m.excluded) return false
      let previous = -1
      for (const item of action.restore) {
        if (!item || !Number.isInteger(item.at) || item.at <= previous || !item.review
          || !(Array.isArray(item.review.indices) && item.review.indices.includes(action.index)
            || Array.isArray(item.review.second?.indices) && item.review.second.indices.includes(action.index))) return false
        previous = item.at
      }
    }
  }
  return true
}
