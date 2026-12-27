import { expect, test } from 'bun:test'
import { add, flat, OCT, type Curve } from '../src/grid'
import { focusDirection, preference } from '../src/inference'
import { decodeSession, fresh, type Session, type SweepReview } from '../src/session'
import { reviewedLayers } from '../src/sweepReview'
import { tuningPayload, validTuning } from '../src/tuningResearch'
import { limitEQ } from '../src/upperEQ'

const ref = 'a1939999-eaa5-402a-a68f-dc528f36d2dc'
const session: Session = {
  ...fresh(), sweepMode: 'full', upperHz: 9000, balanceEnd: 1,
  marks: [
    { lo: 3900, hi: 7200, db: 6, pass: 1, excluded: false },
    { lo: 800, hi: 1200, db: -3, pass: 1, excluded: false },
    { lo: 7500, hi: 7700, db: 2, pass: 1, excluded: true },
  ],
  choices: [
    { direction: focusDirection('high', 0), value: 0 },
    { direction: focusDirection('low', 1), value: 0.6, fineTune: true },
  ],
}

function contribution(source: Session) {
  const { correction, compensation } = reviewedLayers(source)
  const final = limitEQ(add(preference(source.choices), compensation), source.upperHz)
  const data = tuningPayload(source, limitEQ(correction, source.upperHz), final, [], ref)
  if (data?.version !== 4) throw new Error('Missing v4 tuning')
  return data
}

function samples(curve: Curve) {
  const limited = limitEQ(curve, session.upperHz)
  return Array.from(limited.filter((_, i) => i % (OCT / 24) === 0), db => Math.round(db * 100) || 0)
}

test('estimated strengths are not listening votes, even if a later switch restores untouched marks', () => {
  const s: Session = { ...session, sweepMode: 'partial' }
  const payload = (source: Session) => tuningPayload(source, reviewedLayers(source).correction, preference(source.choices), [], ref)
  const data = payload(s)
  expect(validTuning(data)).toBe(true)
  expect(data).toMatchObject({ version: 4, estimatedStrengths: [0.5, 0.75, null], reviews: [], sweepMode: 'partial' })
  for (const invalid of [[0.5, 0.75], [0.5, 0.75, 1], [0.5, 'private', null]]) {
    expect(validTuning({ ...data, estimatedStrengths: invalid })).toBe(false)
  }
  const switched = payload({ ...session, reviews: [{ guided: false, after: 1, strength: 1, indices: [1], local: 'scale', from: [0.75] }] })
  expect(validTuning(switched)).toBe(true)
  if (switched?.version !== 4) throw new Error('Missing v4 payload')
  expect(switched).toMatchObject({ sweepMode: 'full', reviews: [{ mode: 4, from: [0.75] }] })
  for (const from of [[], [0.75, 0.6], ['private'], [2]]) {
    expect(validTuning({ ...switched, reviews: [{ ...switched.reviews[0], from }] })).toBe(false)
  }
})

test('automatic rebalancing stays separate from guided and fine-tuned choices, even after a local review', () => {
  const source: Session = { ...session, reviews: [
    { indices: [0], strength: 0, after: 1, guided: false },
    { indices: [1], strength: 0.5, after: 2, guided: false, local: 'scale' },
  ] }
  const data = contribution(source)
  const saved = JSON.parse(JSON.stringify(data))
  expect(validTuning(saved)).toBe(true)
  const { correction, compensation } = reviewedLayers(source)
  expect(saved.correction).toEqual(samples(correction))
  expect(saved.compensation).toEqual(samples(compensation))
  expect(data.compensation?.some(Boolean)).toBe(true)
  expect(saved.afterBalance).toEqual(samples(preference(source.choices.slice(0, 1))))
  expect(saved.preference).toEqual(samples(preference(source.choices)))
  expect(validTuning({ ...data, compensation: null })).toBe(false)
  expect(validTuning({ ...data, compensation: data.compensation!.map(() => 301) })).toBe(false)

  const privateData = contribution({ ...source, name: 'personal.txt', base: [...flat().fill(6)],
    originalEQ: { name: 'private', base: [...flat().fill(-4)] },
    manual: [{ type: 'PK', freq: 2345, q: 1, gain: 5, enabled: true }] })
  expect(privateData).toEqual({ ...data, target: null, correction: null, export: { ...data.export, manualFilters: 1 } })
  expect(JSON.stringify(privateData)).not.toContain('2345')
  expect(validTuning(privateData)).toBe(true)
  expect(validTuning({ ...privateData, correction: data.correction })).toBe(false)
})

const tie: SweepReview = { indices: [0, 1], strength: null, after: 1, guided: false, local: 'scale' }
const pair: SweepReview = { indices: [0], strength: 0.234, after: 2, guided: false, local: 'set', second: { indices: [1], strength: 1 } }

test('a tied check followed by a paired edit sends only rounded review data, not session metadata', () => {
  const extra = { ...pair, notes: 'private', second: { ...pair.second!, file: 'personal.flac' } }
  const data = contribution({ ...session, reviews: [tie, extra] })
  expect(validTuning(data)).toBe(true)
  expect(data.reviews).toEqual([
    { indices: [0, 1], strength: null, after: 1, guided: 0, mode: 1, second: null },
    { indices: [0], strength: 0.23, after: 2, guided: 0, mode: 2, second: { indices: [1], strength: 1 } },
  ])
  expect(data.compensation).toBeNull()
  expect(validTuning({ ...data, compensation: data.preference })).toBe(false)
  const unreviewed = tuningPayload({ ...session, reviews: [] }, flat(), preference(session.choices), [], ref)!
  expect(validTuning(unreviewed)).toBe(true)
  expect(unreviewed.version === 4 && unreviewed.reviews).toEqual([])
  expect(validTuning({ ...unreviewed, version: 1 })).toBe(false)
})

test('disabling a mark without auditioning is not a listening vote or proof of Balance completion', () => {
  const review: SweepReview = { indices: [1], strength: 0, after: 0, local: 'set', guided: false, direct: true }
  const skipped = contribution(decodeSession({ ...session, choices: [], reviews: [review], balanceEnd: 0 }))
  expect(skipped).toMatchObject({ balanceComplete: false, balanceEnd: null })
  expect(skipped.reviews[0].mode).toBe(3)
  const muted = contribution(decodeSession({ ...session, choices: [], reviews: [{ ...review, from: [0.75] }] }))
  expect(muted.reviews).toEqual(skipped.reviews)
  expect(validTuning(muted)).toBe(true)
  expect(validTuning(skipped)).toBe(true)
  expect(validTuning({ ...skipped, reviews: [{ ...skipped.reviews[0], strength: 0.5 }] })).toBe(false)
  const paused = { ...session, reviews: [{ ...review, direct: undefined, after: 1 }] }
  expect(contribution(paused)).toMatchObject({ balanceComplete: false, balanceEnd: null })
  expect(contribution(paused).reviews[0].mode).toBe(2)
  expect(contribution(decodeSession({ ...paused, finishedEarly: true }))).toMatchObject({ balanceComplete: true, balanceEnd: 1 })
})

test('reject invalid, overlapping or excluded groups, impossible histories and nested free text', () => {
  const data = contribution({ ...session, reviews: [tie, pair] })
  const last = data.reviews[1]
  // Stored data and older versions still have one check after Balance.
  const first = { ...data.reviews[0], guided: 1 }
  expect(validTuning({ ...data, reviews: [first, last] })).toBe(true)
  for (const invalid of [
    { indices: [] }, { indices: [0, 0] }, { indices: [1] }, { indices: [2] }, { indices: [3] }, { indices: ['0'] },
    { after: 0 }, { after: 3 }, { guided: 1 }, { mode: 1 }, { mode: 'set' }, { strength: null }, { strength: 0.123 },
    { file: 'private' }, { second: { ...last.second, name: 'private' } }, { second: { ...last.second, strength: -1 } },
  ]) expect(validTuning({ ...data, reviews: [first, { ...last, ...invalid }] })).toBe(false)
  for (const reviews of [[first, first], Array(257).fill(last)]) {
    expect(validTuning({ ...data, reviews })).toBe(false)
  }
})

test('validTuning remains backwards-compatible with legacy v1, v2 and v3 payloads', () => {
  const v4 = contribution({ ...session, reviews: [tie] })
  const { sessionId: _s, build: _b, finishedEarly: _fe, imported: _imp, stereo: _st, export: _ex, ...v3Body } = v4
  const v3 = { ...v3Body, version: 3 }
  expect(validTuning(v3)).toBe(true)

  const { sweepMode: _sm, estimatedStrengths: _es, ...v2Body } = v3
  const v2 = { ...v2Body, version: 2 }
  expect(validTuning(v2)).toBe(true)

  const { reviews: _r, compensation: _c, ...v1Body } = v2
  const v1 = { ...v1Body, version: 1 }
  expect(validTuning(v1)).toBe(true)

  // Stimulus is only allowed in v4, not legacy versions.
  expect(validTuning({ ...v1, marks: [{ ...v1.marks[0], stimulus: 'noise' }, ...v1.marks.slice(1)] })).toBe(false)
  expect(validTuning({ ...v4, marks: [{ ...v4.marks[0], stimulus: 'noise' }, ...v4.marks.slice(1)] })).toBe(true)
})
