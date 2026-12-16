import { diamondReference } from './diamond-reference'
import fixtures from './fixtures.json'
import { clamp, flat, hz, index, OCT, type Curve } from './grid'
import { loadMeasurement, measurementSource } from './measurement'

export const diamondSource = 'https://peqdb.com/studio/'

const { sources, calibration }: { sources: Record<string, string>; calibration: Record<string, number[]> } = fixtures

async function fixture(name: string) {
  const source = await measurementSource(name)
  return source && sources[source]
}

export async function hasDiamond(name: string) {
  return !!await fixture(name)
}

const fadeStart = index(4000), end = Math.floor(index(10000))
const boostStep = 36 / OCT

export async function diamond(name: string): Promise<Curve | null> {
  const rig = await fixture(name)
  if (!rig) return null
  const { curve: measured } = await loadMeasurement(name)
  const offset = rig === 'native' ? null : calibration[rig]

  // All three acoustic curves are relative to 1 kHz. Express Diamond in
  // the measurement rig's frame before taking the difference in dB.
  const delta = new Float64Array(end)
  for (let i = 0; i < end; i++) {
    const target = diamondReference(hz(i)) + (offset === null ? 0 : offset[i])
    delta[i] = clamp(target - measured[i], -12, 10)
  }

  // Limit boosts from both sides: a narrow cancellation cannot justify
  // a big boost, but a broad bass deficit can. Leave cuts intact.
  for (let i = 1; i < end; i++)
    delta[i] = Math.min(delta[i], Math.max(0, delta[i - 1]) + boostStep)
  for (let i = end - 2; i >= 0; i--)
    delta[i] = Math.min(delta[i], Math.max(0, delta[i + 1]) + boostStep)

  // A triangular average on the log grid widens from 0.1 to 0.4 octave
  // as fit becomes less reliable. Fade the entire correction to zero.
  const curve = flat()
  for (let i = 0; i < end; i++) {
    const t = Math.max(0, (i - fadeStart) / (end - fadeStart))
    const high = t * t * (3 - 2 * t)
    const radius = OCT * (0.1 + 0.3 * high)
    const first = Math.max(0, Math.ceil(i - radius)), last = Math.min(end - 1, Math.floor(i + radius))
    let sum = 0, weight = 0
    for (let j = first; j <= last; j++) {
      const w = radius - Math.abs(j - i)
      sum += w * delta[j]
      weight += w
    }
    curve[i] = (1 - high) * sum / weight
  }
  return curve
}
