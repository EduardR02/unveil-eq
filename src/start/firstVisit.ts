import type { Library } from '../sessions'

const key = 'eq.startSeen'
let seenHere = false // where nothing can be saved

/** Every browser gets the story once by itself, whatever is saved in it. After that only Replay tells it. */
export function storyDue() {
  if (seenHere) return false
  try { return !localStorage.getItem(key) } catch { return true }
}
export function storySeen() {
  if (seenHere) return
  seenHere = true
  try { localStorage.setItem(key, '1') } catch { /* Remember for this page only. */ }
}

/** Never here before, and nothing saved either. Only then the story has the page to itself. */
export function firstVisit({ active: { session }, others }: Library) {
  return !others.length && !session.resume && !session.name && !session.base.length && storyDue()
}
