import { guidedCount } from './inference'
import type { Session, Stage } from './session'

type Part = { step: Stage; count: number; one: string; many: string }

/** What's been done in a session, in the order and colors of the steps. */
export function progressOf({ marks, choices, manual }: Session): Part[] {
  const rounds = guidedCount(choices)
  const parts: Part[] = [
    { step: 'Sweep', count: marks.length, one: 'Sweep mark', many: 'Sweep marks' },
    { step: 'Balance', count: rounds, one: 'Balance round', many: 'Balance rounds' },
    { step: 'Fine tune', count: choices.length - rounds, one: 'fine adjustment', many: 'fine adjustments' },
    { step: 'Fine tune', count: manual?.length ?? 0, one: 'manual filter', many: 'manual filters' },
  ]
  return parts.filter(part => part.count)
}

export function Progress({ session }: { session: Session }) {
  return progressOf(session).map(({ step, count, one, many }) =>
    <span key={one} data-step={step}><strong>{count}</strong> {count === 1 ? one : many}</span>)
}
