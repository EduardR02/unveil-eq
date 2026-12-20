import { N, OCT, clamp, hz, index } from './grid'
import type { Curve, Filter } from './grid'
 import { Band, quantize, warp } from './biquad'

type Problem = {
  curve: Curve; x: Curve; end: number; rate: number; tolerance: number; peakLimit: Curve
   knots: number[]; mass: Curve; jacobian: Float64Array; signs: Int8Array
}
type Result = { filters: Filter[]; residual: Curve; rms: number; peakExcess: number; spill: number; loss: number }
 const maxGain = 15, peakKnee = 0.6
// Hold the neutral band to 0.1 dB per layer even at loose fit tolerances.
// Start penalizing earlier and leave room for APO rounding and off-grid peaks.
 const spillThreshold = 0.04, maxSpill = 0.09

// Match a first-order (zero-gain) digital section to the current residual.
// A sparse search covers broad shapes. Narrow seeds come from the actual
// extrema and half-height widths, not a prescribed set of center frequencies.
function pursuit({ x, end, tolerance, peakLimit }: Problem, residual: Curve): Filter | undefined {
  const weight = new Float64Array(x.length)
  for (let i = 0; i < x.length; i++) {
    const threshold = i < end ? peakLimit[i] * 2 / 3 : spillThreshold
    // Give a short miss enough weight to compete with a broad residual
    // or the many neutral samples just beyond the upper limit.
     const pressure = i >= end || peakLimit[i] < 0.8 * tolerance ? 8 : 4
     weight[i] = (i < N ? 1 : 0) + pressure * Math.max(0, 1 - threshold / Math.abs(residual[i]))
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
     if (height < 0.05 || (i > 0 && height < Math.abs(residual[i - 1])) ||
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
 function refine(data: Problem, start: Filter[], penalty: number, overlap: number, iterations = 16,
   spillWeight = Math.max(8, penalty), spillKnee = spillThreshold): Result {
   const { curve, x, end, rate, peakLimit, knots, mass } = data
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
   // requested shape plus 5 dB of overlap, not for genuine large corrections.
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
       if (i < N) sse += e * e
       const limit = i < end ? peakKnee * peakLimit[i] : spillKnee
       if (e > limit) tail += (e - limit) ** 2 * (i < end ? penalty : spillWeight)
       excess[i] = Math.max(0, excess[i] - Math.abs(curve[i]) - 5)
      cancellation += excess[i] ** 2
    }
     return { filters, residual, peakExcess, spill, rms: Math.sqrt(sse / N), loss: sse + tail + overlap * cancellation }
  }

  let current = evaluate(start, new Float64Array(x.length))
  if (!p || current.loss < 1e-10) return current
  let scratch = new Float64Array(x.length), damping = 0.01
   for (let iter = 0; iter < iterations; iter++) {
     matrix.fill(0)
     rhs.fill(0)
     for (const i of knots) {
       const e = current.residual[i], offset = p * i
       const limit = i < end ? peakKnee * peakLimit[i] : spillKnee
       const pressure = i < end ? penalty : spillWeight
       const weight = mass[i] * ((i < N ? 1 : 0) + pressure * Math.max(0, 1 - limit / Math.abs(e)))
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
           const v = mass[i] * overlap * signed[a]
          rhs[a] -= v * excess[i]
          for (let b = 0; b <= a; b++) matrix[a * p + b] += v * signed[b]
        }
      }
    }
     // Rejected steps reuse the normal equations. Pin parameters only when
     // the *joint step* pushes out of bounds, not based on gradient alone.
     for (;;) {
       factor(matrix, lower, p, damping)
       solve(lower, rhs, step)
       let constrained = false
       for (let k = 0; k < p; k++) {
         if (!step[k]) continue
         const { freq, gain, q, type } = current.filters[Math.floor(k / 3)]
         const up = step[k] > 0
         const blocked = k % 3 === 0 ? (up ? gain >= maxGain : gain <= -maxGain)
           : k % 3 === 1 ? (up ? freq >= ceiling : freq <= hz(0))
           : up ? q >= (type === 'PK' ? 40 : 1.5) : q <= (type === 'PK' ? 0.2 : 0.3)
         if (!blocked) continue
         constrained = true
         rhs[k] = 0
         for (let a = 0; a < k; a++) matrix[k * p + a] = 0
         for (let a = k + 1; a < p; a++) matrix[a * p + k] = 0
       }
       if (constrained) continue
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
         if (next.loss < 1e-10 || next.loss > current.loss * 0.99998) return next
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

 // Linearize each section as [scale of its response, log center, log Q].
 // Removing it fixes all three coordinates at [-1, 0, 0]. Given the free
 // least-squares step, the extra cost of that constraint is the squared
 // displacement in the inverse metric of its 3x3 covariance block. One
 // factorization screens every deletion, including moves of nearby peaks.
 function deletions({ rate, x, knots, mass, end }: Problem, { filters, residual }: Result) {
   const p = 3 * filters.length, bands = filters.map(f => new Band(f, rate))
   const matrix = new Float64Array(p * p), lower = new Float64Array(p * p)
   const row = new Float64Array(p), rhs = new Float64Array(p), step = new Float64Array(p)
   for (const i of knots) {
     const weight = i < end ? mass[i] : 8
     for (let k = 0; k < bands.length; k++) row[3 * k] = bands[k].db(x[i], row, 3 * k)
     for (let a = 0; a < p; a++) {
       const v = weight * row[a]
       rhs[a] += v * residual[i]
       for (let b = 0; b <= a; b++) matrix[a * p + b] += v * row[b]
     }
   }
   factor(matrix, lower, p, 0.01)
   solve(lower, rhs, step)
   const block = new Float64Array(9), root = new Float64Array(9)
   const move = new Float64Array(3), dual = new Float64Array(3)
   const scores = []
   for (let k = 0; k < p; k += 3) {
     for (let a = 0; a < 3; a++) {
       rhs.fill(0)
       rhs[k + a] = 1
       solve(lower, rhs, row)
       for (let b = 0; b <= a; b++) block[a * 3 + b] = row[k + b]
       move[a] = step[k + a] + (a === 0 ? 1 : 0)
     }
     factor(block, root, 3, 0)
     solve(root, move, dual)
     scores.push({ drop: k / 3, cost: move[0] * dual[0] + move[1] * dual[1] + move[2] * dual[2] })
   }
   return scores.sort((a, b) => a.cost - b.cost)
 }
 
 // Use both local shoulders, even in Compact. A quarter of the smaller
 // contrast at each end of a peak-to-dip pair leaves at least half the
 // difference intact. Don't count the upperEQ fade as another sweep mark.
 function limits(curve: Curve, end: number, tolerance: number) {
   const peak = new Float64Array(end).fill((tolerance < 0.2 ? 0.8 : 1) * tolerance)
   const last = end === N ? N - 1 : end - OCT / 12
   const turns = []
   for (let i = 1; i < last; i++) {
     if ((curve[i] - curve[i - 1]) * (curve[i] - curve[i + 1]) > 0) turns.push(i)
   }
   for (let j = 0; j < turns.length; j++) {
     const i = turns[j]
     const left = Math.max(i - OCT / 8, turns[j - 1] ?? 0)
     const right = Math.min(i + OCT / 8, turns[j + 1] ?? last)
     const depth = Math.min(Math.abs(curve[i] - curve[left]), Math.abs(curve[i] - curve[right]))
     if (depth < 0.24) continue
     const limit = Math.min(0.7 * tolerance, depth / 4)
     for (let k = i - 1; k <= i + 1; k++) peak[k] = Math.min(peak[k], limit)
   }
   return peak
 }
 
 // With no slots left, relax the in-band goal rather than letting a
 // treble boost spill past the cutoff. Increase pressure in stages so the
 // centers and widths can move before the neutral band pins the gains.
 function constrainSpill(data: Problem, result: Result) {
   for (let weight = 256; result.spill > maxSpill && weight <= 2 ** 20; weight *= 16) {
     result = refine(data, result.filters, 1, 0.0002, 16, weight)
   }
   return result
 }

 export function fitBands(curve: Curve, rate: number, tolerance: number, upperHz?: number, maxFilters?: number): Filter[] {
   if (maxFilters === 0) return []
   const end = upperHz === undefined ? N : Math.ceil(index(upperHz))
   const extra = upperHz === undefined ? 0 : OCT / 2
   const x = new Float64Array(N + extra)
   for (let i = 0; i < N; i++) x[i] = warp(hz(i), rate)
   if (upperHz !== undefined) {
     // Keep the entire export grid for RMS. Additional spill constraints
     // cover the exact limit through Nyquist, densely at the transition.
     const edge = warp(upperHz, rate)
     for (let i = 0; i < extra; i++) x[N + i] = edge / (1 - (i / extra) ** 2) ** 2
     const target = new Float64Array(x.length)
     target.set(curve.subarray(0, end))
     curve = target
   }
 
   // Thin only the expensive normal equations in smooth spans. Integrate
   // with trapezoid weights; every trial is still scored on the full grid.
   // Keep the approach to the cutoff dense too: even on a flat target the
   // sections turning back to unity can have steep, opposing shoulders.
   const denseFrom = upperHz === undefined ? N - 1 : end - OCT / 4
   const mass = new Float64Array(x.length), knots = [0]
   for (let i = 1; i < N; i++) {
     if (i < denseFrom && i % 5 && Math.abs(2 * curve[i] - curve[i - 1] - curve[i + 1]) <= 0.002) continue
     const prev = knots[knots.length - 1], half = (i - prev) / 2
     knots.push(i)
     mass[prev] += half
     mass[i] = half
   }
   mass[0] += 0.5
   mass[N - 1] += 0.5
   for (let i = N; i < x.length; i++) {
     knots.push(i)
     mass[i] = 1
   }
   const peakLimit = limits(curve, end, tolerance * 0.995)
   const data: Problem = {
     curve, x, end, rate, tolerance: tolerance * 0.995, peakLimit, knots, mass,
     jacobian: new Float64Array(0), signs: new Int8Array(0),
   }
   // The two independently fitted layers can add coherently. Reserve
   // headroom in broad regions as well as at the protected extrema.
   const rmsLimit = tolerance < 0.2 ? 0.03 : tolerance < 0.4 ? 0.085 : 0.2
 
   // Check APO rounding and the midpoints of the log-linear audition
   // curve. A very steep taper or sub-grid notch may never meet all three
   // goals. Retain the closest neutral fit, not the last insertion.
   let closest: Filter[] | undefined, distance = Infinity
   function checked(r: Result) {
     if (r.rms > tolerance || r.peakExcess > 3 * tolerance || r.spill > maxSpill) return
     const filters = r.filters.map(quantize)
     const bands = filters.map(f => new Band(f, rate))
     let sse = 0, worst = 0
     for (let i = 0; i < x.length; i++) {
       let error = curve[i]
       for (const band of bands) error -= band.db(x[i])
       if (i < end) worst = Math.max(worst, Math.abs(error) / peakLimit[i])
       else if (Math.abs(error) > maxSpill) return
       if (i < N) sse += error * error
       if (i && i <= end && i < N) {
         const f = hz(i - 0.5), mid = warp(f, rate)
         let miss = (curve[i - 1] + curve[i]) / 2
         for (const band of bands) miss -= band.db(mid)
         if (upperHz !== undefined && f >= upperHz && Math.abs(miss) > maxSpill) return
         worst = Math.max(worst, Math.abs(miss) / tolerance)
       }
     }
     worst = Math.max(worst, Math.sqrt(sse / N) / rmsLimit)
     if (worst <= 1) return filters
     // A fixed budget optimizes the joint fit, not the fewest sections
     // within a small margin of the tolerance.
     if (maxFilters === undefined && worst < distance * 0.99) {
       distance = worst
       closest = filters
     }
   }
 
   // Let the topology settle under a gentle loss before pressing on the
   // remaining misses. A failed high-pressure fit must not bias the next
   // insertion toward a poor local minimum.
   let overlap = 0.002
   let result = refine(data, [], 1, overlap)
   let rounded = checked(result)
   // Allow complex curves to keep growing while the fit improves. Stop
   // when four insertions fail to reduce loss by 10%, or when the three
   // parameters per section would outnumber the in-band observations.
   let checkpoint = Infinity, stale = 0
   let beforeLast: Result | undefined
   while (!rounded && result.loss > 1e-10 && 3 * (result.filters.length + 1) <= end) {
     if (maxFilters !== undefined) {
       if (result.filters.length >= maxFilters) break
     } else {
       if (closest && result.filters.length >= closest.length + 4) break
       if (result.loss < checkpoint * 0.9) {
         checkpoint = result.loss
         stale = 0
       } else if (++stale >= 4) break
     }
     const seed = pursuit(data, result.residual)
     if (!seed) break
     const next = refine(data, [...result.filters, seed], 1, overlap)
     if (next.loss >= result.loss * 0.999) {
       if (!overlap) break
       overlap = 0
       result = refine(data, result.filters, 1, overlap)
       rounded = checked(result)
       continue
     }
     if (next.filters.length === maxFilters) beforeLast = result
     result = next
     if (result.rms <= rmsLimit * 1.35 && result.peakExcess < tolerance * 0.75 && result.spill < 0.24) {
       const trial = refine(data, result.filters, 16, overlap / 5, 22)
       rounded = checked(trial)
       if (rounded) result = trial
     }
     rounded ??= checked(result)
   }
   for (let pass = 0; pass < 4 && rounded && result.filters.length > 1; pass++) {
     const candidates = deletions(data, result)
     let best: Result | undefined
     for (let k = 0; k < 2; k++) {
       const start = result.filters.filter((_, i) => i !== candidates[k].drop)
       const smaller = refine(data, start, 16, 0.00015, 12)
       if (best && best.loss <= smaller.loss) continue
       const reduced = checked(smaller)
       if (reduced) {
         best = smaller
         rounded = reduced
       }
     }
     if (!best) break
     result = best
   }
   if (result.spill > spillThreshold) {
     const cleaner = refine(data, result.filters, 16, 0.0002, 12, 48, spillThreshold / 2)
     if (cleaner.spill < result.spill) {
       rounded = checked(cleaner) ?? rounded
       result = cleaner
     }
   }
   if (maxFilters !== undefined && !rounded && result.spill > maxSpill) {
     result = constrainSpill(data, result)
     // Pursuit can spend every section on the same side of a broad
     // shelf. Try the final slot as an opposing peak at the exact limit
     // instead, then refit the entire bank under the same constraint.
     if (beforeLast && beforeLast.spill > spillThreshold) {
       const seed: Filter = { type: 'PK', freq: hz(end - 1), gain: clamp(beforeLast.residual[N], -maxGain, maxGain), q: 3 }
       const alternative = constrainSpill(data, refine(data, [...beforeLast.filters, seed], 1, overlap))
       if (alternative.spill <= maxSpill && (result.spill > maxSpill || alternative.rms < result.rms)) result = alternative
     }
     if (beforeLast && beforeLast.spill <= maxSpill && (result.spill > maxSpill || beforeLast.rms < result.rms)) result = beforeLast
   }
   return rounded ?? closest ?? result.filters.map(quantize)
 }
