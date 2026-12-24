import { models } from './baseline'
import { diamondReference } from './diamond-reference'
import fixtures from './fixtures.json'
import { clamp, flat, hz, index, OCT, type Curve } from './grid'
import { alignedResponse, fixtureAt, loadMeasurement, measurementSource } from './measurement'

export const diamondSource = 'https://peqdb.com/studio/'

const { sources, calibration }: { sources: Record<string, string>; calibration: Record<string, number[]> } = fixtures
const step = OCT / 6 // scripts/diamond.ts: six calibration points per octave

// Diamond is an acoustic response, not the smoothed starting EQ.
export function diamondTarget(source: string | null) {
  const rig = source && sources[source]
  if (!rig) return null
  const offset = rig === 'native' ? null : calibration[rig]
  return (i: number) => {
    const target = diamondReference(hz(i))
    if (!offset) return target
    const p = i / step, a = Math.floor(p)
    return target + offset[a] + (p - a) * ((offset[a + 1] ?? offset[a]) - offset[a])
  }
}

export async function hasDiamond(name: string) {
  return !!diamondTarget(await measurementSource(name))
}

// Every model for which hasDiamond is true.
export async function diamondModels() {
  return (await models()).filter((_, row) => diamondTarget(fixtureAt(row)?.[1] ?? null))
}

const boostStep = 36 / OCT
const broadStart = index(2000), broadEnd = index(10000), end = Math.floor(index(16000))

// The EQ that takes a measurement to the target, from their difference. Both
// have an arbitrary level, so 0 dB is the average from 300 to 3000 Hz.
//
// Where a treble peak or dip lands depends on the ear, the seating and the rig,
// but the balance around it is mostly the headphone's. So the correction gets
// broader with frequency instead of weaker. The widths, limits and upper end
// were chosen by correcting about 700 models from one source and checking the
// result on other sources' measurements of the same models.
export function correctionFor(difference: Curve): Curve {
  const delta = alignedResponse(difference)
  const broad = (i: number) => clamp((i - broadStart) / (broadEnd - broadStart), 0, 1)
  for (let i = 0; i <= end; i++) delta[i] = clamp(delta[i], -12, 10 - 2 * broad(i))

  // Limit boosts from both sides: a narrow cancellation cannot justify
  // a big boost, but a broad deficit can. Leave cuts intact.
  for (let i = 1; i <= end; i++)
    delta[i] = Math.min(delta[i], Math.max(0, delta[i - 1]) + boostStep)
  for (let i = end - 1; i >= 0; i--)
    delta[i] = Math.min(delta[i], Math.max(0, delta[i + 1]) + boostStep)

  // A triangular average on the log grid, reaching 0.2 octave to each side
  // up to 2 kHz and 0.75 octave from 10 kHz.
  const curve = flat()
  for (let i = 0; i <= end; i++) {
    const radius = OCT * (0.2 + 0.55 * broad(i))
    const first = Math.max(0, Math.ceil(i - radius)), last = Math.min(end, Math.floor(i + radius))
    let sum = 0, weight = 0
    for (let j = first; j <= last; j++) {
      const w = radius - Math.abs(j - i)
      sum += w * delta[j]
      weight += w
    }
    curve[i] = sum / weight
  }
  // Measurements say little above 16 kHz, so keep the level reached there.
  return curve.fill(curve[end], end)
}

export async function diamond(name: string): Promise<Curve | null> {
  const target = diamondTarget(await measurementSource(name))
  if (!target) return null
  const { curve: measured } = await loadMeasurement(name)
  return correctionFor(measured.map((db, i) => target(i) - db))
}
