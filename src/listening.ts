import type { Choice } from './inference'

export const picks = [
  { id: 'fRh_vgS2dFE', title: 'Sorry', artist: 'Justin Bieber', genre: 'Pop' },
  { id: 'Z5NoQg8LdDk', title: 'Playing God', artist: 'Polyphia', genre: 'Instrumental rock' },
  { id: 'nmDbC9IsWgw', start: 140, title: 'Flips and Flops, Drips and Drops', artist: 'Electric Mantis', genre: 'Electronic' },
  { id: 'fuhHU_BZXSk', title: 'What About Me?', artist: 'Snarky Puppy', genre: 'Jazz fusion' },
]

export const musicEvents = new Set([
  'add:files', 'add:preview', 'connect:tab', 'click:playlist', ...picks.map(p => `click:${p.id}`),
  'play:file', 'play:tab',
])

// File numbers are local to a tuning. A shared tab is a source, not a song count.
export type TrackKey = 'tab' | number
type Round = { music?: TrackKey[]; balance?: Choice['balance'] }
export function isTrackKey(value: unknown): value is TrackKey {
  return value === 'tab' || typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function fileNumbers(history: Round[]) {
  let last = 0
  const reserved = new Set<number>()
  function reserve(keys?: TrackKey[]) {
    if (keys) for (const key of keys) if (typeof key === 'number') {
      reserved.add(key)
      last = Math.max(last, key)
    }
  }
  for (const { music, balance } of history) {
    reserve(music)
    reserve(balance?.tracks)
  }
  // Match a file picked twice while the deck is open. Never persist this map.
  const files = new Map<string, number>()
  return (file: File) => {
    const key = `${file.size}:${file.lastModified}:${file.name}`
    let number = files.get(key)
    if (!number) {
      // Imported IDs can reach the safe integer limit. Wrap to the first
      // hole, skipping only IDs actually present in this tuning.
      do {
        last = last === Number.MAX_SAFE_INTEGER ? 1 : last + 1
      } while (reserved.has(last))
      number = last
      files.set(key, number)
    }
    return number
  }
}

export type ListeningSummary = { rounds: number; files: number; tab: boolean }

export function listeningSummary(choices: Round[]): ListeningSummary | null {
  const heard = new Set<TrackKey>()
  let rounds = 0
  for (const { music } of choices) {
    if (!music?.length) continue
    rounds++
    for (const key of music) heard.add(key)
  }
  if (!rounds) return null
  const tab = heard.delete('tab')
  return { rounds, files: heard.size, tab }
}
