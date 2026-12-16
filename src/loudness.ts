import { clamp, type Curve } from './grid'
import { maxMusicTrimDb, musicTrimDb, type LoopPower, type Spectrum } from './playback-dsp'

type Power = Spectrum | LoopPower
export type Match = { power: Power; comparison: object; offsetDb: number }
type Playing = { match: Match; active: { curve: Curve; right?: Curve; trimDb: number } }

// Only the playing voice owns this offset. The cached excerpt keeps the
// passage spectrum, never a gain inherited from before a pause or song change.
export function matchLoop(power: Power, comparison: object, playing?: Playing): Match {
  if (!playing || playing.match.comparison !== comparison) return { power, comparison, offsetDb: 0 }
  if (playing.match.power === power) return playing.match // Seek within this loop.
  const { curve, right, trimDb } = playing.active
  // Keep the audible side fixed. Apply the same offset to every other EQ,
  // including slider positions that haven't been auditioned yet. Alternating
  // sides and moving the loop repeatedly must not ratchet up the volume.
  const offsetDb = clamp(trimDb - musicTrimDb(power, curve, right), -6, 6)
  return { power, comparison, offsetDb }
}

export function playbackTrim(match: Match, trimDb: number) {
  return Math.min(maxMusicTrimDb, trimDb + match.offsetDb)
}
