import type { Session } from './session'

const key = 'overtone.sweepDemo', popupKey = 'overtone.sweepIntro' // `popupKey` is from the text popup before the demo.
let seenHere = false // where nothing can be saved

/** Every browser gets the Sweep demo once by itself, whatever is saved in it. After that only Replay shows it. */
export function demoDue() {
  if (seenHere) return false
  try { return !localStorage.getItem(key) } catch { return true }
}
export function demoSeen() {
  seenHere = true
  try { localStorage.setItem(key, 'seen') } catch { /* Remember for this page only. */ }
}
/** Whether the words for beginners follow the demo: not for someone who has used Sweep or closed the old popup. */
export function newToSweep({ marks, sweepUndo, pass }: Pick<Session, 'marks' | 'sweepUndo' | 'pass'>) {
  if (!demoDue() || marks.length || sweepUndo?.length || pass > 1) return false
  try { return !localStorage.getItem(popupKey) } catch { return true }
}
