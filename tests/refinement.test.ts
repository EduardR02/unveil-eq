import { expect, test } from 'bun:test'
import { at } from '../src/grid'
import { padReview, refinement, type Axes } from '../src/refinement'
import { decodeSession, fresh, type Session } from '../src/session'
import { reviewedLayers, reviewStrengths } from '../src/sweepReview'
import { limitEQ } from '../src/upperEQ'

function marked(...frequencies: number[]): Session {
  return { ...fresh(), sweepMode: 'full', upperHz: 8000, marks: frequencies.map(hz => ({
    lo: hz / 1.05, hi: hz * 1.05, db: -4, pass: 1, excluded: false,
  })) }
}

const mix = (session: Session) => limitEQ(reviewedLayers(session).correction, session.upperHz)

test('editing a saved pair after lowering the limit lets either hidden axis reset but saves only the heard adjustment', () => {
  for (const hiddenX of [true, false]) {
    const axes: Axes = hiddenX ? [[1], [0]] : [[0], [1]]
    const s = marked(1000, 15000)
    s.reviews = [padReview(axes, { x: 0.4, y: 0.7 }, 0)]
    const total = mix(s), pad = refinement(s, axes, reviewStrengths(s), total)
    const moved = hiddenX ? { ...pad.start, x: 0 } : { ...pad.start, y: 0 }
    const silent = pad.draft(moved)
    expect(silent?.curve).toBe(total)
    expect(silent?.change).toBeNull()
    expect(pad.draft(pad.start)).toBeNull()

    const both = pad.draft({ x: 0, y: 0 })!
    const review = padReview(axes, both.change!, 0)
    const saved = decodeSession(JSON.parse(JSON.stringify({ ...s, reviews: [...s.reviews, review] })))
    expect(reviewStrengths(saved)).toEqual([0, hiddenX ? 0.4 : 0.7])
    expect(Math.max(...mix(saved).map((db, i) => Math.abs(db - both.curve[i])))).toBeLessThan(1e-10)
    // Raising the limit later must reveal the old treble level, not the hidden edit.
    const before = at(reviewedLayers(s).correction, 15000)
    expect(at(reviewedLayers(saved).correction, 15000)).toBeCloseTo(before, 9)
  }
})

test('a hidden mixed group stays mixed while its audible partner is adjusted', () => {
  const s = marked(12000, 15000, 800)
  s.reviews = [{ indices: [0], strength: 0.625, local: 'set', after: 0, guided: false }]
  const axes: Axes = [[0, 1], [2]]
  const pad = refinement(s, axes, reviewStrengths(s), mix(s))
  expect(pad.start.x).toBeNull()
  expect(pad.draft({ x: 0.5, y: 1 })?.change).toBeNull()
  const adjusted = pad.draft({ x: 0.5, y: 0.2 })!
  const saved = { ...s, reviews: [...s.reviews, padReview(axes, adjusted.change!, 0)] }
  expect(reviewStrengths(saved)).toEqual([0.625, 1, 0.2])
})

test('a fully hidden pad can reset but cannot save, and visible groups retain paired editing', () => {
  const s = marked(12000, 15000)
  const axes: Axes = [[0], [1]]
  const levels = reviewStrengths(s), total = mix(s)
  const point = { x: 0.2, y: 1 }
  const hidden = refinement(s, axes, levels, total).draft(point)
  expect(hidden?.curve).toBe(total)
  expect(hidden?.change).toBeNull()
  s.upperHz = undefined
  const visible = refinement(s, axes, levels, mix(s)).draft(point)!
  expect(visible.change).toEqual(point)
  expect(reviewStrengths({ ...s, reviews: [padReview(axes, visible.change!, 0)] })).toEqual([0.2, 1])
})
