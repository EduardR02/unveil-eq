import { expect, test } from 'bun:test'
import { replay } from '../src/balance'
import { balanceFlow, finishRefining, revertRefinement, saveRefinement, stagePreference, startRefining, undoRefinement } from '../src/balanceFlow'
import { audition, preference, propose, rangeDirection, roundLimit, type Choice } from '../src/inference'
import { flat, hz } from '../src/grid'
import { fresh, stages, type Session } from '../src/session'
import { retryBalance, editSession, importSession, initialLibrary, sessionJSON } from '../src/sessions'
import { ownGraph, toSharedEQ } from '../src/sharedSession'
import { tuningPayload } from '../src/tuningResearch'

function completed() {
  const session: Session = { ...fresh(), resume: 'Balance', seed: 33 }
  const target = flat().map((_, i) => {
    const f = hz(i)
    return 5 / (1 + (f / 150) ** 3) - 3 / (1 + (4200 / f) ** 4) + 2 * Math.exp(-(Math.log2(f / 850) ** 2))
  })
  const { choices, seed } = session
  for (;;) {
    const { direction, done } = propose(choices, seed)
    if (done) break
    const heard = preference(choices)
    const offset = direction.reduce((s, d, i) => s + d * (target[i] - heard[i]), 0)
    const value = Math.max(-1, Math.min(1, offset / direction.reduce((s, d) => s + d * d, 0)))
    choices.push({ direction, value, balance: { version: 3, support: 0.9, tracks: [choices.length % 3 + 1] } })
  }
  expect(balanceFlow(session).phase).toBe('offer')
  return initialLibrary(session).active.session
}

const edit = (s: Session, patch: Partial<Session>) => editSession(initialLibrary(s), patch).active.session
const reopen = (s: Session) => importSession(initialLibrary(fresh()), sessionJSON(initialLibrary(s).active)).active.session
const start = (s: Session) => edit(s, startRefining(s))
function answer(s: Session, value: number) {
  const { phase, plan, completed, limit } = balanceFlow(s)
  expect(phase).toBe('refining')
  expect(plan!.remaining).toBeGreaterThan(0)
  expect(plan!.remaining).toBeLessThanOrEqual(limit - completed)
  return edit(s, saveRefinement(s, { direction: plan!.direction, value, balance: { version: 3, tracks: [4] } }))
}

test('a pause, an early finish or a legacy choice never masquerades as a refinement offer', () => {
  const full = completed(), partial = { ...full, choices: full.choices.slice(0, 3) }
  expect(balanceFlow(partial).phase).toBe('normal')
  expect(balanceFlow({ ...full, balanceEnd: full.choices.length, finishedEarly: true }).phase).toBe('normal')
  expect(balanceFlow({ ...full, choices: full.choices.map(({ direction, value }) => ({ direction, value })) }).phase).toBe('normal')
  expect(balanceFlow({ ...full, choices: Array(roundLimit).fill(full.choices[0]) }).phase).toBe('normal')
})

test('refinement survives a session switch, stops automatically, and Undo reopens the question actually heard', () => {
  const base = completed(), original = preference(base.choices)
  let current = reopen(start(base)), prior = current
  expect(preference(current.choices)).toEqual(original)
  for (let i = 0; i < 4 && current.refining; i++) {
    prior = current
    current = reopen(answer(current, i % 2 ? 0 : -0.3))
  }
  expect(current.choices.length).toBeLessThanOrEqual(roundLimit)
  const flow = balanceFlow(current)
  expect(flow.phase).toBe('refined')
  expect(flow.plan).toBeUndefined()
  expect(preference(flow.before!)).toEqual(original)
  expect(preference(current.choices)).not.toEqual(original)
  expect(propose(current.choices, current.seed).done).toBe(true)
  const undone = reopen(edit(current, undoRefinement(current)))
  expect(balanceFlow(undone).plan).toEqual(balanceFlow(prior).plan)
  expect(preference(undone.choices)).toEqual(preference(prior.choices))
  const retry = retryBalance(initialLibrary(undone)).active.session
  expect(balanceFlow(retry).phase).toBe('normal')
  expect(retry.refining).toBeUndefined()
  expect(preference(retry.choices)).toEqual(flat())
})

test('finishing without an answer keeps the exact EQ; finishing with one commits the refit and preserves its audition', () => {
  const base = completed(), begun = start(base)
  const canceled = reopen(edit(begun, finishRefining(begun)))
  expect(preference(canceled.choices)).toEqual(preference(base.choices))
  expect(balanceFlow(canceled).phase).toBe('offer')
  const first = answer(begun, 0.4)
  expect(first.refining).toBe(true)
  const paused = reopen(edit(first, { resume: 'Compare' }))
  expect(balanceFlow(paused).plan).toEqual(balanceFlow(first).plan)
  const finished = reopen(edit(first, finishRefining(first)))
  const next = reopen(edit(paused, { resume: 'Fine tune' }))
  const newLimit = reopen(edit(first, { upperHz: 12000 }))
  expect(balanceFlow(newLimit).phase).toBe('refined')
  expect(preference(newLimit.choices)).toEqual(preference(finished.choices))
  expect(balanceFlow(finished).phase).toBe('refined')
  expect(preference(next.choices)).toEqual(preference(finished.choices))
  const restored = reopen(edit(next, revertRefinement(next)))
  expect(restored.choices).toEqual(base.choices)
  expect(preference(restored.choices)).toEqual(preference(base.choices))
})

test('an EQ handed out between extra comparisons is the finished one, while Balance keeps the center that was heard', () => {
  const first = answer(start(completed()), 0.4)
  const paused = reopen(edit(first, { resume: 'Export' }))
  const finished = edit(first, finishRefining(first)), final = preference(finished.choices)
  for (const stage of stages) if (stage !== 'Balance') expect(stagePreference(paused, stage)).toEqual(final)
  expect(toSharedEQ(paused)).toEqual(toSharedEQ(finished))
  expect(ownGraph(paused)).toEqual(ownGraph(finished))
  const ref = '123e4567-e89b-42d3-a456-426614174000'
  const [sent, expected] = [paused, finished].map(s => tuningPayload(s, flat(), stagePreference(s, 'Export'), [], ref, undefined, ref)!)
  expect({ ...sent, balanceEnd: null }).toEqual({ ...expected, balanceEnd: null })

  // Going back continues the same comparison around the same sound.
  const back = reopen(edit(paused, { resume: 'Balance' }))
  expect(balanceFlow(back)).toEqual(balanceFlow(first))
  expect(balanceFlow(back).phase).toBe('refining')
  const heard = stagePreference(back, 'Balance')
  expect(heard).toEqual(replay(first.choices).curve)
  expect(heard).not.toEqual(final)
  const second = answer(back, -0.2)
  expect(second.choices).toHaveLength(first.choices.length + 1)
  const both = edit(second, finishRefining(second))
  expect(stagePreference(second, 'Export')).toEqual(preference(both.choices))
  expect(stagePreference(both, 'Balance')).toEqual(preference(both.choices))
})

test('revert preserves later manual decisions and keeps review indices valid on disk', () => {
  const base = completed()
  base.marks = [{ lo: 1200, hi: 1300, db: -2, pass: 1, excluded: false }]
  const first = answer(start(base), -0.45), finished = edit(first, finishRefining(first))
  const adjustment: Choice = { fineTune: true, direction: rangeDirection(300, 700, 0), value: 0.4 }
  const choices = [...finished.choices, adjustment]
  const edited = reopen(edit(finished, { choices, reviews: [
    { indices: [0], strength: 0.25, local: 'set', after: choices.length, guided: false },
  ] }))
  const preview = audition(preference(finished.choices), adjustment.direction, 0.4)
  expect(preference(edited.choices)).toEqual(preview)
  expect(preference(finished.choices)).not.toEqual(preview)
  const reverted = reopen(edit(edited, revertRefinement(edited)))
  expect(reverted.reviews?.[0].after).toBe(reverted.choices.length)
  expect(reverted.reviews?.[0].strength).toBe(0.25)
  expect(preference(reverted.choices)).toEqual(audition(preference(base.choices), adjustment.direction, 0.4))
  expect(preference(balanceFlow(edited).before!)).toEqual(preference(reverted.choices))
  expect(reverted.balanceEnd).toBe(base.choices.length)
  expect(balanceFlow(reverted).phase).toBe('offer')
})

const range: Choice = { fineTune: true, direction: rangeDirection(1650, 2150, 0), value: 0.5, range: { lowHz: 1650, highHz: 2150 } }
function edited() {
  const base = completed()
  return edit(base, { choices: [...base.choices, range], balanceEnd: base.choices.length, resume: 'Fine tune' })
}

test('Fine tune edits leave the offer and stay in the sound through the comparisons, undo and revert', () => {
  const base = edited(), rounds = base.choices.length - 1, original = preference(base.choices)
  const offer = balanceFlow(base)
  expect(offer.phase).toBe('offer')
  expect(offer.limit).toBe(balanceFlow({ ...base, choices: base.choices.slice(0, -1) }).limit)
  let current = reopen(edit(start(base), { resume: 'Balance' }))
  expect(current.refining).toBe(true)
  expect(current.version).toBe(3)
  const trail = [current]
  while (current.refining) {
    expect(balanceFlow(current).completed).toBe(trail.length - 1)
    expect(stagePreference(current, 'Export')).toEqual(preference(current.choices))
    current = reopen(answer(current, trail.length % 2 ? 0.3 : -0.2))
    trail.push(current)
  }
  expect(current.version).toBe(4)
  const flow = balanceFlow(current)
  expect(flow.phase).toBe('refined')
  expect(flow.completed).toBe(trail.length - 1)
  expect(preference(flow.before!)).toEqual(original)
  // A later edit applies in full, on top of both.
  const later = reopen(edit(current, { choices: [...current.choices, range], resume: 'Fine tune' }))
  expect(preference(later.choices)).toEqual(audition(preference(current.choices), range.direction, 0.5))
  expect(balanceFlow(later).phase).toBe('refined')

  const reverted = reopen(edit(current, revertRefinement(current)))
  expect(reverted.choices).toEqual(base.choices)
  expect(reverted.balanceEnd).toBe(rounds)
  for (let i = trail.length - 2; i >= 0; i--) {
    current = reopen(edit(current, undoRefinement(current)))
    expect(current.choices).toEqual(trail[i].choices)
    expect(stagePreference(current, 'Balance')).toEqual(stagePreference(trail[i], 'Balance'))
    expect(preference(current.choices)).toEqual(preference(trail[i].choices))
  }
  // Back in Fine tune, its own edit is the next to undo.
  const fine = reopen(edit(current, { resume: 'Fine tune' }))
  expect(fine.refining).toBeUndefined()
  expect(fine.balanceEnd).toBe(rounds)
  expect(preference(fine.choices)).toEqual(original)
  expect(fine.choices.at(-1)!.fineTune).toBe(true)
})

test('an edit never makes up for a round, an early finish or an old answer', () => {
  const base = edited(), guided = base.choices.slice(0, -1)
  const phase = (choices: Session['choices'], rest: Partial<Session> = {}) => balanceFlow({ ...base, choices, ...rest }).phase
  expect(phase(base.choices, { finishedEarly: true })).toBe('normal')
  expect(phase([...guided.slice(0, 3), range, range])).toBe('normal')
  expect(phase([...guided.map(({ direction, value }) => ({ direction, value })), range])).toBe('normal')
  expect(phase([...guided.slice(0, -1), { ...guided.at(-1)!, value: null }, range])).toBe('normal')
  expect(phase([...Array(roundLimit).fill(guided[0]), range])).toBe('normal')
})

test('moves reviews back past the comparisons only', () => {
  const base = edited()
  base.marks = [{ lo: 1200, hi: 1300, db: -2, pass: 1, excluded: false }]
  const before = base.choices.length
  const review = (after: number, strength: number) => ({ indices: [0], strength, local: 'set' as const, after, guided: false as const })
  base.reviews = [review(before, 0.5)]
  const first = answer(edit(start(base), { resume: 'Balance' }), 0.4), finished = edit(first, finishRefining(first))
  const more = reopen(edit(finished, { reviews: [...finished.reviews!, review(finished.choices.length, 0.25)] }))
  const reverted = reopen(edit(more, revertRefinement(more)))
  expect(reverted.reviews?.map(r => [r.after, r.strength])).toEqual([[before, 0.5], [before, 0.25]])
})

test('bad refinement blocks cannot silently replay as ordinary answers', () => {
  const first = answer(start(completed()), 0.4)
  const finished = edit(first, finishRefining(first))
  const saved = JSON.parse(sessionJSON(initialLibrary(finished).active))
  const load = (data: unknown) => importSession(initialLibrary(fresh()), JSON.stringify(data))
  expect(() => load({ ...saved, version: 3 })).toThrow()
  expect(() => load({ ...saved, choices: [...saved.choices, saved.choices.at(-1)] })).toThrow()
  expect(() => load({ ...saved, choices: saved.choices.slice(0, -1) })).toThrow()
  expect(() => load({ ...saved, refining: true, balanceEnd: undefined })).toThrow()
  const block = saved.choices.length - 1, withChoices = (choices: unknown[]) => load({ ...saved, choices, balanceEnd: choices.length })
  expect(() => withChoices([...saved.choices.slice(0, block), range, saved.choices[block]])).not.toThrow()
  const two = [...saved.choices.slice(0, block), { ...saved.choices[block], balance: { ...saved.choices[block].balance, refine: 'step' } }]
  expect(() => withChoices([...two, saved.choices[block]])).not.toThrow()
  expect(() => withChoices([...two, range, saved.choices[block]])).toThrow()
  const { balance: _, ...untagged } = saved.choices[0]
  expect(() => withChoices([untagged, ...saved.choices.slice(1, block), range, saved.choices[block]])).toThrow()
  expect(() => withChoices([...saved.choices.slice(0, 3), range, saved.choices[block]])).toThrow()
  saved.choices.at(-1).balance.refine = 'unknown'
  expect(() => load(saved)).toThrow()
})
