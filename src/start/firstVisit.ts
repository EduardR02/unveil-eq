import type { Library } from '../sessions'

const key = 'eq.startSeen'

/** Never here before, and nothing saved either. True once: from then on the start page opens at rest. */
export function firstVisit({ active: { session }, others }: Library) {
  if (others.length || session.resume || session.name || session.base.length) return false
  try {
    if (localStorage.getItem(key)) return false
    localStorage.setItem(key, '1')
  } catch { /* Then it plays again next time. */ }
  return true
}
