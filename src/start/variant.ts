import type { Library } from '../sessions'
import { progressOf } from '../Progress'

// Prototypes of the Start page: ?start=a, b or c. Without it, nothing changes.
export type StartVariant = 'a' | 'b' | 'c'
const asked = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('start')
export const startVariant: StartVariant | null = asked === 'a' || asked === 'b' || asked === 'c' ? asked : null

/** Nothing saved yet, so there is nothing to come back to. */
export function firstVisit({ active, others }: Library) {
  return !others.length && !(active.session.resume && progressOf(active.session).length)
}
