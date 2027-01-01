import type { Part } from './fineDemoScript'
import type { Session } from './session'

const keys = { sweep: 'overtone.sweepDemo', range: 'overtone.rangeDemo', marks: 'overtone.marksDemo' } // The last two are on Fine tune.
const popupKey = 'overtone.sweepIntro' // `popupKey` is from the text popup before the demo.
const seenHere = new Set<string>() // where nothing can be saved

/** Every browser gets each demo once by itself, whatever is saved in it. After that only Replay shows it. */
export function demoDue(demo: keyof typeof keys = 'sweep') {
  if (seenHere.has(demo)) return false
  try { return !localStorage.getItem(keys[demo]) } catch { return true }
}
export function demoSeen(demo: keyof typeof keys = 'sweep') {
  seenHere.add(demo)
  try { localStorage.setItem(keys[demo], 'seen') } catch { /* Remember for this page only. */ }
}
/** What Fine tune still has to show. Someone without sweep marks gets that half once they have some. */
export function fineDue(marks: boolean): Part | undefined {
  const rest = marks && demoDue('marks')
  return demoDue('range') ? rest ? 'all' : 'range' : rest ? 'marks' : undefined
}
/** Whether the words for beginners follow the demo: not for someone who has used Sweep or closed the old popup. */
export function newToSweep({ marks, sweepUndo, pass }: Pick<Session, 'marks' | 'sweepUndo' | 'pass'>) {
  if (!demoDue() || marks.length || sweepUndo?.length || pass > 1) return false
  try { return !localStorage.getItem(popupKey) } catch { return true }
}
