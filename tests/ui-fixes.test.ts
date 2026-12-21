import { expect, test } from 'bun:test'
import { add, flat, N } from '../src/grid'
import { propose } from '../src/inference'
import { matchLoop, playbackTrim } from '../src/loudness'
import { indexModels, matchModels } from '../src/ModelPicker'
import { refinement } from '../src/refinement'
import { decodeSession, defaults, fresh, idCurve, type Session } from '../src/session'
import { move } from '../src/sweep-model'
import { reviewedLayers, reviewStrengths } from '../src/sweepReview'
import { limitEQ } from '../src/upperEQ'

function sessionWithMarks(marks: Session['marks'], upperHz?: number): Session {
  return { ...fresh(), sweepMode: 'full', marks, upperHz }
}

test('refinement marks pad inaudible and returns original curve when both axes are above upperHz', () => {
  const s = sessionWithMarks([
    { lo: 12000, hi: 13500, db: -5, pass: 1, excluded: false },
    { lo: 14500, hi: 16000, db: 4, pass: 1, excluded: false },
  ], 6000)
  const levels = reviewStrengths(s)
  const total = limitEQ(reviewedLayers(s).correction, s.upperHz)
  const pad = refinement(s, [[0], [1]], levels, total)

  expect(pad.inaudible).toBe(true)
  expect(pad.curve({ x: 0, y: 0 })).toBe(total)
  expect(pad.curve({ x: 1, y: 1 })).toBe(total)
  expect(pad.curve({ x: 0.25, y: 0.75 })).toBe(total)
  expect(pad.curve({ x: null, y: 0 })).toBe(total)
  expect(pad.endpoints.a.curve).toBe(total)
  expect(pad.endpoints.b.curve).toBe(total)
  expect(pad.midpoint).toBe(total)
})

test('refinement handles mixed-level axes above upperHz as inaudible no-op', () => {
  const s = sessionWithMarks([
    { lo: 11500, hi: 12500, db: -4, pass: 1, excluded: false },
    { lo: 12800, hi: 13800, db: -3, pass: 1, excluded: false },
    { lo: 15000, hi: 16500, db: 3, pass: 1, excluded: false },
  ], 5000)
  s.reviews = [{ indices: [0], strength: 0.4, after: 0, guided: false, local: 'set' }]
  const levels = reviewStrengths(s)
  const total = limitEQ(reviewedLayers(s).correction, s.upperHz)
  const pad = refinement(s, [[0, 1], [2]], levels, total)

  expect(pad.start.x).toBeNull()
  expect(pad.inaudible).toBe(true)
  expect(pad.curve({ x: 0.5, y: 0.5 })).toBe(total)
  expect(pad.curve({ x: 0, y: 1 })).toBe(total)
})

test('refinement returns original curve when only an inaudible axis moves, and updates when audible axis moves', () => {
  const s = sessionWithMarks([
    { lo: 800, hi: 1200, db: -4, pass: 1, excluded: false },
    { lo: 14000, hi: 16000, db: -5, pass: 1, excluded: false },
  ], 6000)
  const levels = reviewStrengths(s)
  const total = limitEQ(reviewedLayers(s).correction, s.upperHz)
  const pad = refinement(s, [[0], [1]], levels, total)

  expect(pad.inaudible).toBe(false)
  expect(pad.curve(pad.start)).toBe(total)
  // Moving only the inaudible Y axis produces zero delta, so curve returns total directly.
  expect(pad.curve({ x: pad.start.x, y: 0 })).toBe(total)
  expect(pad.curve({ x: pad.start.x, y: 0.35 })).toBe(total)
  // Moving the audible X axis produces a distinct curve.
  const moved = pad.curve({ x: 0.5, y: pad.start.y })
  expect(moved).not.toBe(total)
  expect(moved.some((db, i) => db !== total[i])).toBe(true)
})

test('ModelPicker indexModels and matchModels match punctuation-insensitively and respect limit', () => {
  const names = [
    'Sennheiser HD 600',
    'Sennheiser HD 650',
    'Sennheiser HD 660S2',
    'Beyerdynamic DT-770 Pro (80 Ω)',
    'Moondrop Chu II',
    'Focal Élan',
  ]
  const entries = indexModels(names)

  expect(entries[0]).toEqual({ name: 'Sennheiser HD 600', text: 'sennheiserhd600' })
  expect(entries[3]).toEqual({ name: 'Beyerdynamic DT-770 Pro (80 Ω)', text: 'beyerdynamicdt770pro80ω' })

  expect(matchModels(entries, 'HD600')).toEqual(['Sennheiser HD 600'])
  expect(matchModels(entries, 'HD 600')).toEqual(['Sennheiser HD 600'])
  expect(matchModels(entries, '600 senn')).toEqual(['Sennheiser HD 600'])
  expect(matchModels(entries, 'dt 770 80')).toEqual(['Beyerdynamic DT-770 Pro (80 Ω)'])
  expect(matchModels(entries, 'élan')).toEqual(['Focal Élan'])
  expect(matchModels(entries, '')).toEqual([])
  expect(matchModels(entries, '   ---   ')).toEqual([])

  const many = indexModels(Array.from({ length: 100 }, (_, i) => `Model HD ${i}`))
  expect(matchModels(many, 'hd')).toHaveLength(60)
  expect(matchModels(many, 'hd', 10)).toHaveLength(10)
})

test('neutral endpoints in adaptive/full modes match total-centered endpoints while off mode tracks peak headroom', () => {
  const leftPower = flat(), rightPower = flat()
  leftPower[192] = 0.5
  rightPower[672] = 0.5
  const power = { leftPower, rightPower, reference: 1 }
  const boost = flat().map((_, i) => i < 100 ? 6 : 0)
  const total = add(idCurve, boost)

  const flatSetting = { curve: idCurve }
  const neutral = { center: flatSetting, a: flatSetting, b: flatSetting }
  const exact = { center: { curve: total }, a: { curve: total }, b: { curve: total } }

  for (const mode of ['adaptive', 'full'] as const) {
    const mNeutral = matchLoop(power, { mode, ...neutral })
    const mExact = matchLoop(power, { mode, ...exact })
    expect(mNeutral.limitDb).toBe(0)
    expect(mNeutral.anchorDb).toBe(0)
    expect(playbackTrim(mNeutral, total)).toBe(playbackTrim(mExact, total))
  }

  // In off mode, center controls peak headroom attenuation and must track total.
  const mOffExact = matchLoop(power, { mode: 'off', ...exact })
  expect(mOffExact.anchorDb).toBe(-6)
  expect(playbackTrim(mOffExact, total)).toBe(0)
})

test('sweep move never exceeds bounds or inverts narrow marks near 20 kHz', () => {
  const narrow = { lo: 19800, hi: 19900, db: -2, excluded: false, pass: 1 }
  const hiUp = move(narrow, 'hi', 0.1, defaults)
  expect(hiUp.hi).toBeLessThanOrEqual(20000)
  expect(hiUp.hi).toBeGreaterThanOrEqual(hiUp.lo)
  const hiDown = move(narrow, 'hi', -0.1, defaults)
  expect(hiDown.hi).toBeLessThanOrEqual(20000)
  expect(hiDown.hi).toBeGreaterThanOrEqual(hiDown.lo)

  const tightSettings = { ...defaults, low: 19600 }
  const loMove = move(narrow, 'lo', -0.1, tightSettings)
  expect(loMove.lo).toBeLessThanOrEqual(loMove.hi)
  expect(loMove.lo).toBeGreaterThanOrEqual(20)
  expect(() => decodeSession({ ...fresh(), marks: [hiUp, hiDown, loMove] })).not.toThrow()
})

test('propose never emits NaN directions when an axis is constant in 50-10000 Hz', () => {
  const outOfBand = Array.from({ length: N }, (_, i) => i < 10 ? 2 : 0)
  const history = Array.from({ length: 6 }, (_, i) => ({ direction: outOfBand, value: i === 0 ? 0.5 : 0.1 }))
  const next = propose(history, 12345)
  for (const v of next.direction) expect(Number.isFinite(v)).toBe(true)
})
