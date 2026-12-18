import { index, OCT, type Curve } from './grid'
import { audition } from './inference'

export const minUpperHz = 8000, maxUpperHz = 20000

// Keep both interpolation samples at the limit flat, and both at the
// beginning of the fade untouched. Ease between them in log frequency.
function fade(curve: Curve, upperHz: number, copy: boolean) {
  const cutoff = index(upperHz)
  const start = Math.ceil(cutoff - OCT / 12), end = Math.floor(cutoff)
  let i = start + 1
  while (i < curve.length && curve[i] === 0) i++
  if (i === curve.length) return curve
  const out = copy ? curve.slice() : curve
  for (; i < end; i++) {
    const t = (end - i) / (end - start)
    out[i] *= t * t * (3 - 2 * t)
  }
  return out.fill(0, end)
}

export function limitEQ(curve: Curve, upperHz?: number): Curve {
  return upperHz === undefined ? curve : fade(curve, upperHz, true)
}

// Only the learned curve moves with the slider. Apply manual filters last,
// outside the upper limit and the preference model's gain constraints.
export function previewEQ(correction: Curve, rawPreference: Curve, direction: number[], value: number, upperHz?: number,
  manual?: Curve | null, compensation?: Curve): Curve {
  const next = audition(rawPreference, direction, value)
  // Rebalancing a sweep must not change the slider's nonlinear gain limits.
  if (compensation) for (let i = 0; i < next.length; i++) next[i] += compensation[i]
  if (upperHz !== undefined) fade(next, upperHz, false)
  for (let i = 0; i < next.length; i++) next[i] += correction[i]
  if (manual) for (let i = 0; i < next.length; i++) next[i] += manual[i]
  return next
}
