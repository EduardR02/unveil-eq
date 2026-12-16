import { clamp, hz, N } from './grid'
import type { ChoiceRange } from './inference'

export const floorHz = hz(0), ceilingHz = hz(N - 1)
export const minRatio = 2 ** (1 / 6)
export type Grip = 'lowHz' | 'band' | 'highHz'

// Translate a log interval as a unit at either stop. Round only after moving,
// and keep at least a sixth of an octave even at whole-Hz resolution.
function place(low: number, ratio: number): ChoiceRange {
  const start = clamp(low, floorHz, ceilingHz / ratio)
  const lowHz = Math.min(Math.round(start), Math.floor(ceilingHz / minRatio))
  const highHz = Math.max(Math.round(start * ratio), Math.ceil(lowHz * minRatio))
  return { lowHz, highHz }
}

// Match the narrowest adjustment that rangeDirection can audition.
export function normalizeRange(range: ChoiceRange): ChoiceRange {
  const { lowHz, highHz } = range
  if (highHz >= lowHz * minRatio) return range
  return place(Math.sqrt(lowHz * highHz / minRatio), minRatio)
}

// Map continuously: snapping to the sampled EQ grid can miss an endpoint by
// dozens of Hz in the treble.
export const frequencyAt = (fraction: number) => Math.round(hz(clamp(fraction, 0, 1) * (N - 1)))

export function drawRange(anchor: number, end: number): ChoiceRange {
  const a = frequencyAt(anchor), b = frequencyAt(end)
  return normalizeRange({ lowHz: Math.min(a, b), highHz: Math.max(a, b) })
}

export function moveRange({ lowHz, highHz }: ChoiceRange, grip: Grip, octaves: number): ChoiceRange {
  const factor = 2 ** octaves
  if (grip === 'lowHz') return { lowHz: clamp(Math.round(lowHz * factor), floorHz, Math.floor(highHz / minRatio)), highHz }
  if (grip === 'highHz') return { lowHz, highHz: clamp(Math.round(highHz * factor), Math.ceil(lowHz * minRatio), ceilingHz) }
  return place(lowHz * factor, highHz / lowHz)
}
