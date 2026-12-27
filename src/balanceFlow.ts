import { refinementLimit, replay } from './balance'
import { refinementPlan } from './balanceRefine'
import type { Curve } from './grid'
import { guidedCount, guidedEnd, preference, propose, roundLimit, type Choice } from './inference'
import type { Session, Stage } from './session'

export type BalanceFlow = {
  phase: 'normal' | 'offer' | 'refining' | 'refined'
  plan?: ReturnType<typeof refinementPlan>
  completed: number
  limit: number
  before?: Choice[]
}

const normal: BalanceFlow = { phase: 'normal', completed: 0, limit: 0 }

// Fine tune sliders on either side still belong to both sounds.
function withoutRefinement(choices: Choice[], start: number, end: number) {
  return [...choices.slice(0, start), ...choices.slice(end)]
}

// The answers without the extra comparisons, if there are any. They may still be open.
export function unrefined(choices: Choice[]) {
  const start = choices.findIndex(c => c.balance?.refine)
  return start < 0 ? undefined : withoutRefinement(choices, start, choices.findLastIndex(c => c.balance?.refine) + 1)
}

export function balanceFlow({ choices, seed, upperHz, refining, finishedEarly }: Session, done?: boolean): BalanceFlow {
  const start = choices.findIndex(c => c.balance?.refine)
  const end = start < 0 ? 0 : choices.findIndex(c => c.balance?.refine === 'end') + 1
  if (end) {
    return { phase: 'refined', completed: end - start, limit: Math.min(refinementLimit, roundLimit - guidedCount(choices.slice(0, start))),
      before: withoutRefinement(choices, start, end) }
  }
  const rounds = guidedCount(choices)
  // Neither early finish nor pausing for Fine tune opts into a second pass.
  // Old untagged answers lack the measurements needed for a joint fit.
  if (finishedEarly || rounds < 4 || rounds >= roundLimit || choices.some(c => !c.fineTune && (!c.balance || c.value === null))
    || !refining && !(done ?? propose(choices, seed, upperHz).done)) return normal
  const plan = refinementPlan(choices, seed, upperHz)
  if (!plan) return normal
  const completed = start < 0 ? 0 : choices.length - start
  return { phase: refining ? 'refining' : 'offer', plan, completed,
    limit: Math.min(refinementLimit, roundLimit - rounds + completed) }
}

// During the extra comparisons Balance plays the sequential estimates that each
// slider is centered on. Every other stage gets the same EQ as finishing now.
export function stagePreference({ choices, refining }: Pick<Session, 'choices' | 'refining'>, stage: Stage): Curve {
  return refining && stage === 'Balance' ? replay(choices).curve.slice() : preference(choices)
}

export function startRefining({ choices }: Session): Partial<Session> {
  return { refining: true, balanceEnd: undefined, finishedEarly: undefined, choices }
}

// Marks where the comparisons end, so later edits apply on top of their fit.
export function finishRefining({ choices }: Session): Partial<Session> {
  const last = choices.at(-1)
  if (last?.balance?.refine !== 'step') return { refining: undefined, balanceEnd: guidedEnd(choices) }
  const next = choices.slice()
  next[next.length - 1] = { ...last, balance: { ...last.balance, refine: 'end' } }
  return { choices: next, refining: undefined, balanceEnd: next.length }
}

export function saveRefinement(session: Session, choice: Choice): Partial<Session> {
  const next: Choice = { ...choice, balance: { ...choice.balance!, refine: 'step' } }
  const choices = [...session.choices, next]
  if (!refinementPlan(choices, session.seed, session.upperHz)) return finishRefining({ ...session, choices })
  return { choices, refining: true, balanceEnd: undefined }
}

export function undoRefinement(session: Session): Partial<Session> {
  return startRefining({ ...session, choices: session.choices.slice(0, -1) })
}

export function revertRefinement(session: Session): Partial<Session> {
  const start = session.choices.findIndex(c => c.balance?.refine)
  const end = session.choices.findIndex(c => c.balance?.refine === 'end') + 1
  const choices = withoutRefinement(session.choices, start, end)
  // Reviews use absolute choice indices, including checks made after refinement.
  const reviews = session.reviews?.map(r => r.after <= start ? r : { ...r, after: Math.max(start, r.after - (end - start)) })
  return { choices, reviews, refining: undefined, balanceEnd: guidedEnd(choices) }
}
