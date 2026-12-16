export const picks = [
  { id: 'fRh_vgS2dFE', title: 'Sorry', artist: 'Justin Bieber', genre: 'Pop' },
  { id: 'Z5NoQg8LdDk', title: 'Playing God', artist: 'Polyphia', genre: 'Instrumental rock' },
  { id: 'nmDbC9IsWgw', start: 140, title: 'Flips and Flops, Drips and Drops', artist: 'Electric Mantis', genre: 'Electronic' },
  { id: 'fuhHU_BZXSk', title: 'What About Me?', artist: 'Snarky Puppy', genre: 'Jazz fusion' },
]

export const musicEvents = new Set([
  'choose:builtIn', 'add:files', 'connect:tab', 'click:playlist', ...picks.map(p => `click:${p.id}`),
  'play:bugablue', 'play:marriage-of-figaro', 'play:file', 'play:tab',
])

// Only the two public assets have names. File numbers are local to a tuning;
// a shared tab is a source, never evidence of a particular song or song count.
export type TrackKey = 'bugablue' | 'marriage-of-figaro' | 'tab' | number
type Round = { music?: TrackKey[] }
export function isTrackKey(value: unknown): value is TrackKey {
  return value === 'bugablue' || value === 'marriage-of-figaro' || value === 'tab'
    || typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function fileNumbers(history: Round[]) {
  let last = 0
  for (const round of history) {
    for (const key of round.music ?? []) if (typeof key === 'number') last = Math.max(last, key)
  }
  // Match a file picked twice while the deck is open. Never persist this map.
  const files = new Map<string, number>()
  return (file: File) => {
    const key = `${file.size}:${file.lastModified}:${file.name}`
    let number = files.get(key)
    if (!number) {
      number = ++last
      files.set(key, number)
    }
    return number
  }
}

export type ListeningSummary = { rounds: number; builtIns: number; files: number; tab: boolean }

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
  let files = 0
  for (const key of heard) if (typeof key === 'number') files++
  return { rounds, builtIns: heard.size - files, files, tab }
}
