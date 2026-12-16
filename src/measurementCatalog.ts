export const autoEqRepository = 'jaakkopasanen/AutoEq'

// A stale autoeq.txt with the same number of rows must not silently swap rigs.
export function catalogFingerprint(names: readonly string[]) {
  let hash = 0x811c9dc5
  for (const name of names) {
    for (let i = 0; i < name.length; i++) hash = Math.imul(hash ^ name.charCodeAt(i), 0x01000193)
    hash = Math.imul(hash ^ 10, 0x01000193)
  }
  return hash >>> 0
}
