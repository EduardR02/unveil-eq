import { dot, priors, product, size, stride, vector, type Heard } from './balance'
import { center } from './directions'
import { flat, hz, type Curve } from './grid'

// The original Balance priors assume appreciable EQ is still needed. Also
// allow two quieter scales and let the answers choose scale and precision.
let multiscale: typeof priors | undefined
function scales() {
  return multiscale ??= [0.04, 0.25, 1].flatMap(power => priors.map(({ K, weight, floor }) => ({
    K: power === 1 ? K : K.map(x => power * x), weight: weight / 3, floor,
  })))
}

// Absolute, gain-invariant measurements. Don't penalize an early answer just
// because it was early. Shared music is accounted for in the joint likelihood.
export type Observation = {
  h: Curve; y: number; noise: number; bound: number; tracks: NonNullable<Heard['tracks']>; bass: number; high: number
}
export function observation({ h, y, travel, choice, tracks }: Heard): Observation {
  let bass = 0, high = 0
  if (tracks?.length) for (let j = 0; j < size; j++) {
    const f = hz(j * stride)
    bass += h[j] / (1 + (f / 125) ** 3)
    high += h[j] / (1 + (4200 / f) ** 4)
  }
  const noise = (0.035 * travel) ** 2 + 0.45 ** 2 * (1 - (choice.balance?.support ?? 0.8)) ** 3
  const bound = Math.abs(choice.value!) === 1 ? choice.value! : 0
  return { h, y, noise, bound, tracks: tracks ?? [], bass, high }
}

export function interpolate(a: Curve) {
  const out = flat()
  for (let i = 0; i < out.length; i++) {
    const j = Math.min(size - 2, Math.floor(i / stride)), t = i / stride - j
    out[i] = a[j] + t * (a[j + 1] - a[j])
  }
  return out
}

// Standard-normal upper tail and inverse Mills ratio. For a slider parked
// at its stop, observe an inequality, not an exact preference for the limit.
function tail(z: number) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z))
  const ratio = t * (0.31938153 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))))
  const logPdf = -0.5 * z * z - 0.5 * Math.log(2 * Math.PI)
  if (z > 6) {
    const shift = z + 1 / z - 2 / z ** 3 + 10 / z ** 5
    return { logMass: logPdf - Math.log(shift), shift }
  }
  const logMass = z >= 0 ? logPdf + Math.log(ratio) : Math.log1p(-Math.exp(logPdf) * ratio)
  return { logMass, shift: Math.exp(logPdf - logMass) }
}

// Condition in observation space; process censored endpoints last since only
// those require a moment approximation. Consumes the supplied row ordering.
// Separate experimental runs may have independent track numbering.
export function fit(rows: Observation[], regularize: boolean, covariance?: Curve, separate?: Observation[], song = 0.12) {
  rows.sort((x, y) => Math.abs(x.bound) - Math.abs(y.bound) || x.y - y.y)
  const n = rows.length, music = new Float64Array(n * n)
  for (let i = 0; i < n; i++) {
    const x = rows[i]
    if (!x.tracks.length) continue
    for (let j = i; j < n; j++) {
      const y = rows[j]
      if (!y.tracks.length || separate && separate.includes(x) !== separate.includes(y)) continue
      let shared = 0
      for (const a of x.tracks) for (const b of y.tracks) if (a === b) shared++
      const overlap = shared / (x.tracks.length * y.tracks.length)
      music[i * n + j] = song ** 2 * overlap * (x.bass * y.bass + x.high * y.high)
    }
  }

  // cross[j] = Cov(target, observation j). V holds only the upper triangle.
  const cross = rows.map(() => vector()), V = rows.map(() => new Float64Array(n)), predicted = new Float64Array(n)
  const fits = (regularize ? scales() : priors).map(({ K, weight, floor }) => {
    for (let i = 0; i < n; i++) {
      V[i][i] = product(K, rows[i].h, cross[i]) + music[i * n + i]
      V[i][i] += floor + rows[i].noise
      for (let j = 0; j < i; j++) V[j][i] = dot(rows[j].h, cross[i]) + music[j * n + i]
    }
    let logWeight = Math.log(weight)
    const mean = vector(), posterior = covariance && K.slice()
    predicted.fill(0)
    for (let i = 0; i < n; i++) {
      const { y, bound } = rows[i], variance = V[i][i], error = y - predicted[i]
      let gain = error / variance, shrink = 1 / variance
      if (bound) {
        const z = bound * error / Math.sqrt(variance), { shift, logMass } = tail(z)
        gain = bound * shift / Math.sqrt(variance)
        shrink = shift * (shift - z) / variance
        logWeight += logMass
      } else logWeight -= 0.5 * (Math.log(variance) + error * gain)
      for (let k = 0; k < size; k++) mean[k] += gain * cross[i][k]
      if (posterior) {
        for (let j = 0, index = 0; j < size; j++) {
          const step = shrink * cross[i][j]
          for (let k = 0; k < size; k++) posterior[index++] -= step * cross[i][k]
        }
      }
      for (let j = i + 1; j < n; j++) {
        predicted[j] += gain * V[i][j]
        const step = shrink * V[i][j]
        for (let k = 0; k < size; k++) cross[j][k] -= step * cross[i][k]
        for (let k = j; k < n; k++) V[j][k] -= step * V[i][k]
      }
    }
    return { mean, logWeight, posterior }
  })
  const max = Math.max(...fits.map(f => f.logWeight)), knots = vector()
  let mass = 0
  if (covariance) covariance.fill(0)
  for (const { mean, logWeight, posterior } of fits) {
    const weight = Math.exp(logWeight - max)
    mass += weight
    for (let i = 0; i < size; i++) knots[i] += weight * mean[i]
    if (covariance && posterior) {
      for (let j = 0, index = 0; j < size; j++) for (let k = 0; k < size; k++, index++)
        covariance[index] += weight * (posterior[index] + mean[j] * mean[k])
    }
  }
  for (let i = 0; i < size; i++) knots[i] /= mass
  if (covariance) {
    for (let j = 0, index = 0; j < size; j++) for (let k = 0; k < size; k++, index++)
      covariance[index] = covariance[index] / mass - knots[j] * knots[k]
  }
  const out = interpolate(knots)
  center(out)
  return out
}
