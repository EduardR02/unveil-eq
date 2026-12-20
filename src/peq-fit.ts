import { N, OCT, clamp, hz, index } from './grid'
import type { Curve, Filter } from './grid'
import { Band, warp } from './biquad'

type Problem = {
  curve: Curve; x: Curve; end: number; rate: number; tolerance: number; peakLimit: Curve
  jacobian: Float64Array; signs: Int8Array
}
type Result = { filters: Filter[]; residual: Curve; rms: number; peakExcess: number; spill: number; loss: number }
const maxGain = 15, penalty = 16, peakKnee = 2.65 / 3
// Hold the neutral band to 0.1 dB per layer even at loose fit tolerances.
// Start penalizing earlier and leave room for APO rounding and off-grid peaks.
const spillThreshold = 0.05, maxSpill = 0.09

// Match a first-order (zero-gain) digital section to the current residual.
// A sparse search covers broad shapes. Narrow seeds come from the actual
// extrema and half-height widths, not a prescribed set of center frequencies.
function pursuit({ x, end, tolerance, peakLimit }: Problem, residual: Curve): Filter | undefined {
  const weight = new Float64Array(x.length)
  for (let i = 0; i < x.length; i++) {
    const threshold = i < end ? peakLimit[i] * 2 / 3 : spillThreshold
    // Give a short miss enough weight to compete with a broad residual
    // or the many neutral samples just beyond the upper limit.
    const pressure = i >= end ? penalty : peakLimit[i] < tolerance ? 8 : 4
    weight[i] = 1 + pressure * Math.max(0, 1 - threshold / Math.abs(residual[i]))
  }
  let best = 0, seed: Filter | undefined
  function tryBand(type: Filter['type'], center: number, q: number) {
    const k = x[center], v = 1 / (q * q)
    let rr = 0, ry = 0
    for (let i = 0; i < x.length; i++) {
      const y = x[i] / k, d = v * y
      const denominator = (1 - y) * (1 - y) + d
      const basis = type === 'PK' ? d / denominator :
        ((type === 'LSC' ? 1 : y * y) + 0.5 * (v - 2) * y) / denominator
      const w = weight[i] * basis
      rr += w * basis
      ry += w * residual[i]
    }
    const gain = clamp(ry / rr, -maxGain, maxGain)
    const improvement = gain * (2 * ry - gain * rr)
    if (improvement > best) {
      best = improvement
      seed = { type, freq: hz(center), gain, q }
    }
  }
  for (let i = 0; i < end; i += OCT / 2) {
    tryBand('LSC', i, Math.SQRT1_2)
    // Only PK and LSC are guaranteed to return to unity at Nyquist.
    if (end === x.length) tryBand('HSC', i, Math.SQRT1_2)
    tryBand('PK', i, 0.45)
    tryBand('PK', i, 1.2)
  }
  if (end < x.length) {
    // A broad section's return to zero may have no local extremum below
    // the limit. Include that boundary in the sparse search as well.
    tryBand('PK', end - 1, 8)
  }
  for (let i = 0; i < end; i++) {
    const height = Math.abs(residual[i])
    if (height < tolerance / 2 || (i > 0 && height < Math.abs(residual[i - 1])) ||
      (i < end - 1 && height <= Math.abs(residual[i + 1]))) continue
    let lo = i, hi = i
    const sign = Math.sign(residual[i])
    while (lo > 0 && residual[lo] * sign > height / 2) lo--
    while (hi < end - 1 && residual[hi] * sign > height / 2) hi++
    const width = Math.sqrt(x[hi] / x[lo])
    const q = Math.sqrt(width) / (width - 1)
    tryBand('PK', i, clamp(q, 0.2, 40))
    if (q < 30) tryBand('PK', i, clamp(1.7 * q, 0.2, 40))
  }
  return seed
}

// Symmetric positive definite normal equations, lower triangle only.
function factor(matrix: Float64Array, lower: Float64Array, n: number, damping: number) {
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let v = matrix[i * n + j]
      if (i === j) v += damping * (v + 1e-6)
      for (let k = 0; k < j; k++) v -= lower[i * n + k] * lower[j * n + k]
      lower[i * n + j] = i === j ? Math.sqrt(v) : v / lower[j * n + j]
    }
  }
}

function solve(lower: Float64Array, rhs: Float64Array, step: Float64Array) {
  const n = step.length
  for (let i = 0; i < n; i++) {
    let v = rhs[i]
    for (let k = 0; k < i; k++) v -= lower[i * n + k] * step[k]
    step[i] = v / lower[i * n + i]
  }
  for (let i = n - 1; i >= 0; i--) {
    let v = step[i]
    for (let k = i + 1; k < n; k++) v -= lower[k * n + i] * step[k]
    step[i] = v / lower[i * n + i]
  }
}

// Bounded Levenberg-Marquardt. Refit all sections together after each
// insertion/removal. Penalize the tail of the error distribution separately:
// a clearly audible narrow miss can have almost no effect on ten-octave RMS.
function refine(data: Problem, start: Filter[], penalty: number, overlap: number): Result {
  const { curve, x, end, rate, peakLimit } = data
  const p = 3 * start.length, ceiling = hz(end - 1)
  if (data.jacobian.length < x.length * p) {
    data.jacobian = new Float64Array(x.length * p * 2)
    data.signs = new Int8Array(x.length * start.length * 2)
  }
  const { jacobian: j, signs } = data
  const matrix = new Float64Array(p * p), lower = new Float64Array(p * p)
  const rhs = new Float64Array(p), step = new Float64Array(p)
  // Large opposing sections can approximate a small bump almost perfectly
  // but make it painful to edit. Charge for total absolute dB beyond the
  // requested shape plus 2 dB of overlap, not for genuine large corrections.
  const excess = new Float64Array(x.length), signed = new Float64Array(p)
  function evaluate(filters: Filter[], residual: Curve): Result {
    residual.set(curve)
    excess.fill(0)
    for (let k = 0; k < filters.length; k++) {
      const band = new Band(filters[k], rate)
      for (let i = 0; i < x.length; i++) {
        const db = band.db(x[i], j, p * i + 3 * k)
        residual[i] -= db
        excess[i] += Math.abs(db)
        signs[i * filters.length + k] = Math.sign(db)
      }
    }
    let sse = 0, tail = 0, peakExcess = 0, spill = 0, cancellation = 0
    for (let i = 0; i < x.length; i++) {
      const e = Math.abs(residual[i])
      if (i >= end) spill = Math.max(spill, e)
      else peakExcess = Math.max(peakExcess, e - peakLimit[i])
      sse += e * e
      const limit = i < end ? peakKnee * peakLimit[i] : spillThreshold
      if (e > limit) tail += (e - limit) ** 2
      excess[i] = Math.max(0, excess[i] - Math.abs(curve[i]) - 2)
      cancellation += excess[i] ** 2
    }
    return { filters, residual, peakExcess, spill, rms: Math.sqrt(sse / N), loss: sse + penalty * tail + overlap * cancellation }
  }

  let current = evaluate(start, new Float64Array(x.length))
  if (!p || current.loss < 1e-10) return current
  let scratch = new Float64Array(x.length), damping = 0.01
  for (let iter = 0; iter < 14; iter++) {
    matrix.fill(0)
    rhs.fill(0)
    for (let i = 0; i < x.length; i++) {
      const e = current.residual[i], offset = p * i
      const limit = i < end ? peakKnee * peakLimit[i] : spillThreshold
      const weight = 1 + penalty * Math.max(0, 1 - limit / Math.abs(e))
      for (let a = 0; a < p; a++) {
        const v = weight * j[offset + a]
        rhs[a] += v * e
        for (let b = 0; b <= a; b++) matrix[a * p + b] += v * j[offset + b]
      }
      if (overlap && excess[i] > 0) {
        // d(sum |section|) is the same Jacobian with signed columns.
        for (let k = 0; k < start.length; k++) {
          const s = signs[i * start.length + k]
          for (let a = 3 * k; a < 3 * k + 3; a++) signed[a] = s * j[offset + a]
        }
        for (let a = 0; a < p; a++) {
          const v = overlap * signed[a]
          rhs[a] -= v * excess[i]
          for (let b = 0; b <= a; b++) matrix[a * p + b] += v * signed[b]
        }
      }
    }
    // A center pinned against the limit cannot move up. Solve for the
    // other parameters without depending on that infeasible step.
    if (end < x.length) {
      for (let i = 0; i < current.filters.length; i++) {
        const k = 3 * i + 1
        if (current.filters[i].freq < ceiling || rhs[k] <= 0) continue
        rhs[k] = 0
        for (let a = 0; a < k; a++) matrix[k * p + a] = 0
        for (let a = k + 1; a < p; a++) matrix[a * p + k] = 0
      }
    }
    // Rejected steps reuse the same normal equations. Only the damping changes.
    for (;;) {
      factor(matrix, lower, p, damping)
      solve(lower, rhs, step)
      const trial = current.filters.map(({ type, gain, freq, q }, i) => {
        const k = Math.tan(Math.PI * freq / rate) * Math.exp(clamp(step[3 * i + 1], -0.6, 0.6))
        const nextQ = q * Math.exp(clamp(step[3 * i + 2], -0.8, 0.8))
        return {
          type, gain: clamp(gain + step[3 * i], -maxGain, maxGain),
          freq: clamp(rate / Math.PI * Math.atan(k), hz(0), ceiling),
          q: type === 'PK' ? clamp(nextQ, 0.2, 40) : clamp(nextQ, 0.3, 1.5),
        }
      })
      const next = evaluate(trial, scratch)
      if (next.loss < current.loss) {
        if (next.loss < 1e-10 || next.loss > current.loss * 0.99995) return next
        scratch = current.residual
        current = next
        damping = Math.max(1e-6, damping / 3)
        break
      }
      damping *= 8
      if (damping > 1000) return current
    }
  }
  return current
}

// Estimate which section is most replaceable by the others. If G is the
// Gram matrix of their responses, dropping i and optimally rescaling the
// rest costs 1 / inv(G)[i,i]. Then try the actual nonlinear fit without it.
function redundant({ rate, x }: Problem, filters: Filter[]) {
  const n = filters.length, gram = new Float64Array(n * n), lower = new Float64Array(n * n)
  const column = new Float64Array(n), step = new Float64Array(n)
  const bands = filters.map(f => new Band(f, rate))
  for (let i = 0; i < x.length; i++) {
    for (let a = 0; a < n; a++) {
      column[a] = bands[a].db(x[i])
      for (let b = 0; b <= a; b++) gram[a * n + b] += column[a] * column[b]
    }
  }
  factor(gram, lower, n, 0.001)
  let index = 0, best = 0
  for (let i = 0; i < n; i++) {
    column.fill(0)
    column[i] = 1
    solve(lower, column, step)
    if (step[i] > best) {
      best = step[i]
      index = i
    }
  }
  return index
}

export function fitBands(curve: Curve, rate: number, tolerance: number, upperHz?: number): Filter[] {
  const end = upperHz === undefined ? N : Math.ceil(index(upperHz))
  const x = new Float64Array(upperHz === undefined ? N : end + OCT)
  for (let i = 0; i < end; i++) x[i] = warp(hz(i), rate)
  if (upperHz !== undefined) {
    // Replace the zero tail with samples from the exact limit to Nyquist,
    // dense at the transition and progressively sparser in reciprocal
    // bilinear frequency. The endpoint itself is zero by construction.
    const edge = warp(upperHz, rate)
    for (let i = 0; i < OCT; i++) x[end + i] = edge / (1 - (i / OCT) ** 2) ** 2
    const target = new Float64Array(x.length)
    target.set(curve.subarray(0, end))
    curve = target
  }
  // Leave a little room for rounding on export.
  const rmsLimit = tolerance * 0.995
  const peakLimit = new Float64Array(end).fill(3 * rmsLimit)
  if (tolerance < 0.5) {
    // A peak or dip stands out from its local mean even on a sloping EQ.
    // Protect both shoulders too: fitting just the tip can flatten the
    // contrast. Smooth regions and Compact keep the looser peak budget.
    // Allow some headroom for the other independently fitted layer.
    const radius = OCT / 8, detailLimit = 0.8 * rmsLimit
    let sum = 0, lo = 0, hi = 0
    for (let i = 0; i < end; i++) {
      while (hi < end && hi <= i + radius) sum += curve[hi++]
      if (lo < i - radius) sum -= curve[lo++]
      if (Math.abs(curve[i] - sum / (hi - lo)) > tolerance / 2) peakLimit.fill(detailLimit, lo, hi)
    }
  }
  const data: Problem = {
    curve, x, end, rate, tolerance: rmsLimit, peakLimit,
    jacobian: new Float64Array(0), signs: new Int8Array(0),
  }
  const meets = (r: Result) => r.rms <= rmsLimit && !r.peakExcess && r.spill <= maxSpill
  let overlap = 0.02
  let result = refine(data, [], penalty, overlap)
  while (!meets(result)) {
    const seed = pursuit(data, result.residual)
    if (!seed) break
    const next = refine(data, [...result.filters, seed], penalty, overlap)
    if (next.loss >= result.loss * 0.999) {
      if (!overlap) break
      // Precision wins when reproducing a shape actually needs cancellation.
      overlap = 0
      result = refine(data, result.filters, penalty, overlap)
      continue
    }
    result = next
    if (!meets(result) && result.rms < 1.1 * tolerance && result.peakExcess < tolerance) {
      const pressure = result.peakExcess > 0 || result.spill > maxSpill ? 160 : 0
      const balanced = refine(data, result.filters, pressure, overlap / 10)
      if (meets(balanced)) result = balanced
    }
  }
  while (meets(result) && result.filters.length > 1) {
    const drop = redundant(data, result.filters)
    const smaller = refine(data, result.filters.filter((_, i) => i !== drop), penalty, overlap)
    if (!meets(smaller)) break
    result = smaller
  }
  return result.filters
}
