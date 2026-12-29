import { N, OCT, clamp, hz, index } from './grid'
import type { Curve, Filter } from './grid'
import { Band, DB, quantize, warp } from './biquad'

const TWO_DB = 2 * DB
const FOUR_DB = 4 * DB

type Problem = {
  curve: Curve; x: Curve; end: number; rate: number; tolerance: number; peakLimit: Curve
  knots: Int32Array; mass: Curve
  jCol: Float64Array; resSigns: Int8Array
  jViews: Float64Array[]; jViewsBuf: Float64Array | null; jViewsK: number
  activeX: Float64Array; activeE: Float64Array; activeW: Float64Array
  activeEx: Float64Array; activeOW: Float64Array
  waBase0: Float64Array; waBase1: Float64Array; waBase2: Float64Array
  waPos0: Float64Array; waPos1: Float64Array; waPos2: Float64Array
  waNeg0: Float64Array; waNeg1: Float64Array; waNeg2: Float64Array
}
type Result = { filters: Filter[]; residual: Curve; rms: number; spill: number; loss: number }
type EvalResult = Result & { bands: Band[]; excess: Curve }

// Pause only at a budget boundary, before the next insertion. The rounded
// winner can be several slots behind the unpolished search bank. Neither
// the Jacobian workspace nor the trial bands are needed to continue.
export type FitCheckpoint = {
  filters: Filter[]; residual: Curve; loss: number
  best: Filter[]; bestRms: number; bestGrid: number; bestPeak: number
  overlap: number; checkpoint: number; stale: number
}
export type FitProgress = { resume?: FitCheckpoint; next?: FitCheckpoint }
const maxGain = 15, peakKnee = 0.6
// Hold the neutral band to 0.1 dB per layer even at loose fit tolerances.
// Start penalizing earlier and leave room for APO rounding and off-grid peaks.
const spillThreshold = 0.04, maxSpill = 0.096

// Match a first-order (zero-gain) digital section to the current residual.
// A sparse search covers broad shapes. Narrow seeds come from the actual
// extrema and half-height widths, not a prescribed set of center frequencies.
function pursuit({ x, end, tolerance, peakLimit }: Problem, residual: Curve): Filter | undefined {
  const weight = new Float64Array(x.length)
  for (let i = 0; i < x.length; i++) {
    const threshold = i < end ? peakLimit[i] * 2 / 3 : spillThreshold
    // Give a short miss enough weight to compete with a broad residual
    // or the many neutral samples just beyond the upper limit.
     const pressure = i >= end ? 16 : peakLimit[i] < 0.8 * tolerance ? 32 : 4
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
// Processes 2 rows at a time with 4-way inner unrolling to hide FMA latency.
function factor(matrix: Float64Array, lower: Float64Array, invDiag: Float64Array, n: number, damping: number) {
  let i = 0
  for (; i + 1 < n; i += 2) {
    const r0 = i * n, r1 = r0 + n
    for (let j = 0; j < i; j++) {
      const rj = j * n
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0
      let t0 = 0, t1 = 0, t2 = 0, t3 = 0
      let k = 0
      const j4 = j - 3
      for (; k < j4; k += 4) {
        const lj0 = lower[rj + k], lj1 = lower[rj + k + 1]
        const lj2 = lower[rj + k + 2], lj3 = lower[rj + k + 3]
        s0 += lower[r0 + k] * lj0; s1 += lower[r0 + k + 1] * lj1
        s2 += lower[r0 + k + 2] * lj2; s3 += lower[r0 + k + 3] * lj3
        t0 += lower[r1 + k] * lj0; t1 += lower[r1 + k + 1] * lj1
        t2 += lower[r1 + k + 2] * lj2; t3 += lower[r1 + k + 3] * lj3
      }
      let v0 = matrix[r0 + j] - ((s0 + s1) + (s2 + s3))
      let v1 = matrix[r1 + j] - ((t0 + t1) + (t2 + t3))
      for (; k < j; k++) {
        const lj = lower[rj + k]
        v0 -= lower[r0 + k] * lj
        v1 -= lower[r1 + k] * lj
      }
      const inv = invDiag[j]
      lower[r0 + j] = v0 * inv
      lower[r1 + j] = v1 * inv
    }
    let v00 = matrix[r0 + i]
    v00 += damping * (v00 + 1e-6)
    let v10 = matrix[r1 + i]
    for (let k = 0; k < i; k++) {
      const l0 = lower[r0 + k]
      v00 -= l0 * l0
      v10 -= lower[r1 + k] * l0
    }
    const d0 = Math.sqrt(v00), inv0 = 1 / d0
    lower[r0 + i] = d0
    invDiag[i] = inv0
    lower[r1 + i] = v10 * inv0

    let v11 = matrix[r1 + i + 1]
    v11 += damping * (v11 + 1e-6)
    for (let k = 0; k <= i; k++) {
      const l1 = lower[r1 + k]
      v11 -= l1 * l1
    }
    const d1 = Math.sqrt(v11)
    lower[r1 + i + 1] = d1
    invDiag[i + 1] = 1 / d1
  }
  if (i < n) {
    const rowI = i * n
    for (let j = 0; j < i; j++) {
      const rowJ = j * n
      let v = matrix[rowI + j]
      for (let k = 0; k < j; k++) v -= lower[rowI + k] * lower[rowJ + k]
      lower[rowI + j] = v * invDiag[j]
    }
    let v = matrix[rowI + i]
    v += damping * (v + 1e-6)
    for (let k = 0; k < i; k++) {
      const l = lower[rowI + k]
      v -= l * l
    }
    const d = Math.sqrt(v)
    lower[rowI + i] = d
    invDiag[i] = 1 / d
  }
}

function solve(lower: Float64Array, invDiag: Float64Array, rhs: Float64Array, step: Float64Array) {
  const n = step.length
  for (let i = 0; i < n; i++) {
    const rowI = i * n
    let v = rhs[i]
    for (let k = 0; k < i; k++) v -= lower[rowI + k] * step[k]
    step[i] = v * invDiag[i]
  }
  for (let i = n - 1; i >= 0; i--) {
    let v = step[i]
    for (let k = i + 1; k < n; k++) v -= lower[k * n + i] * step[k]
    step[i] = v * invDiag[i]
  }
}

function dot3x3(
  wa0: Float64Array, wa1: Float64Array, wa2: Float64Array,
  jb0: Float64Array, jb1: Float64Array, jb2: Float64Array,
  K: number, matrix: Float64Array, row0: number, row1: number, row2: number, cb0: number,
) {
  let m00 = 0, m01 = 0, m02 = 0
  let m10 = 0, m11 = 0, m12 = 0
  let m20 = 0, m21 = 0, m22 = 0
  let t = 0
  const K2 = K - 1
  for (; t < K2; t += 2) {
    let a0 = wa0[t], a1 = wa1[t], a2 = wa2[t]
    let b = jb0[t]; m00 += a0 * b; m10 += a1 * b; m20 += a2 * b
    b = jb1[t]; m01 += a0 * b; m11 += a1 * b; m21 += a2 * b
    b = jb2[t]; m02 += a0 * b; m12 += a1 * b; m22 += a2 * b
    const t1 = t + 1
    a0 = wa0[t1]; a1 = wa1[t1]; a2 = wa2[t1]
    b = jb0[t1]; m00 += a0 * b; m10 += a1 * b; m20 += a2 * b
    b = jb1[t1]; m01 += a0 * b; m11 += a1 * b; m21 += a2 * b
    b = jb2[t1]; m02 += a0 * b; m12 += a1 * b; m22 += a2 * b
  }
  if (t < K) {
    const a0 = wa0[t], a1 = wa1[t], a2 = wa2[t]
    let b = jb0[t]; m00 += a0 * b; m10 += a1 * b; m20 += a2 * b
    b = jb1[t]; m01 += a0 * b; m11 += a1 * b; m21 += a2 * b
    b = jb2[t]; m02 += a0 * b; m12 += a1 * b; m22 += a2 * b
  }
  matrix[row0 + cb0] = m00; matrix[row0 + cb0 + 1] = m01; matrix[row0 + cb0 + 2] = m02
  matrix[row1 + cb0] = m10; matrix[row1 + cb0 + 1] = m11; matrix[row1 + cb0 + 2] = m12
  matrix[row2 + cb0] = m20; matrix[row2 + cb0 + 1] = m21; matrix[row2 + cb0 + 2] = m22
}

// Bounded Levenberg-Marquardt. Refit all sections together after each
// insertion. Penalize the tail of the error distribution separately:
// a clearly audible narrow miss can have almost no effect on ten-octave RMS.
function refine(data: Problem, start: Filter[], penalty: number, overlap: number, iterations = 16,
  spillWeight = Math.max(8, penalty), spillKnee = spillThreshold, knee = 0): Result {
  const {
    curve, x, end, rate, peakLimit, knots, mass,
    activeX, activeE, activeW, activeEx, activeOW,
    waBase0, waBase1, waBase2, waPos0, waPos1, waPos2, waNeg0, waNeg1, waNeg2,
  } = data
  const m = start.length, p = 3 * m, ceiling = hz(end - 1)
  const matrix = new Float64Array(p * p), lower = new Float64Array(p * p)
  const rhs = new Float64Array(p), step = new Float64Array(p), invDiag = new Float64Array(p)
  const pkPosInv = new Float64Array(m), pkPosVa = new Float64Array(m), pkPosVia = new Float64Array(m)
  const pkNegInv = new Float64Array(m), pkNegVa = new Float64Array(m), pkNegVia = new Float64Array(m)
  const shPosInv = new Float64Array(m), shPosA = new Float64Array(m), shPosB = new Float64Array(m), shPosDir = new Int8Array(m)
  const shNegInv = new Float64Array(m), shNegA = new Float64Array(m), shNegB = new Float64Array(m), shNegDir = new Int8Array(m)
  const resBands: Band[] = []
  const bandSign = new Int8Array(m), bandResIdx = new Int32Array(m)

  // Large opposing sections can approximate a small bump almost perfectly
  // but make it painful to edit. Charge for total absolute dB beyond the
  // requested shape plus 5 dB of overlap, not for genuine large corrections.
  // Trial evaluation computes residual and excess only (no Jacobian writes).
  function evaluate(filters: Filter[], residual: Curve, excess: Curve): EvalResult {
    const bands = new Array<Band>(m)
    let nPkPos = 0, nPkNeg = 0, nShPos = 0, nShNeg = 0
    let basePos = 0, baseNeg = 0
    resBands.length = 0
    for (let k = 0; k < m; k++) {
      const band = new Band(filters[k], rate)
      bands[k] = band
      const g = band.gain
      if (!g) continue
      if (!band.direction) {
        if (g > 0) {
          pkPosInv[nPkPos] = band.invCenter
          pkPosVa[nPkPos] = band.va
          pkPosVia[nPkPos] = band.via
          nPkPos++
        } else {
          pkNegInv[nPkNeg] = band.invCenter
          pkNegVa[nPkNeg] = band.va
          pkNegVia[nPkNeg] = band.via
          nPkNeg++
        }
      } else if (band.b >= 0) {
        if (g > 0) {
          shPosInv[nShPos] = band.invCenter
          shPosA[nShPos] = band.a
          shPosB[nShPos] = band.b
          shPosDir[nShPos] = band.direction
          basePos += band.halfGain
          nShPos++
        } else {
          shNegInv[nShNeg] = band.invCenter
          shNegA[nShNeg] = band.a
          shNegB[nShNeg] = band.b
          shNegDir[nShNeg] = band.direction
          baseNeg += band.halfGain
          nShNeg++
        }
      } else {
        resBands.push(band)
      }
    }

    const hasPos = nPkPos > 0 || nShPos > 0
    const hasNeg = nPkNeg > 0 || nShNeg > 0
    const nRes = resBands.length
    let sse = 0, tail = 0, spill = 0, cancellation = 0
    for (let i = 0; i < x.length; i++) {
      const xi = x[i]
      let totalDb = 0, totalAbs = 0
      if (xi > 0 && xi < Infinity) {
        if (hasPos) {
          let prod = 1, logSum = 0
          for (let k = 0; k < nPkPos; k++) {
            const y = xi * pkPosInv[k], d1 = 1 - y, c = d1 * d1
            prod *= (c + pkPosVa[k] * y) / (c + pkPosVia[k] * y)
            if (prod > 1e100) { logSum += Math.log(prod); prod = 1 }
          }
          for (let k = 0; k < nShPos; k++) {
            const y = xi * shPosInv[k], y2 = y * y, t = shPosB[k] * y, a = shPosA[k]
            const n = y2 + t + a, d = a * y2 + t + 1
            prod *= shPosDir[k] === 1 ? n / d : d / n
            if (prod > 1e100 || prod < 1e-100) { logSum += Math.log(prod); prod = 1 }
          }
          const dbPos = basePos + DB * (logSum + Math.log(prod))
          totalDb += dbPos
          totalAbs += dbPos
        }
        if (hasNeg) {
          let prod = 1, logSum = 0
          for (let k = 0; k < nPkNeg; k++) {
            const y = xi * pkNegInv[k], d1 = 1 - y, c = d1 * d1
            prod *= (c + pkNegVa[k] * y) / (c + pkNegVia[k] * y)
            if (prod < 1e-100) { logSum += Math.log(prod); prod = 1 }
          }
          for (let k = 0; k < nShNeg; k++) {
            const y = xi * shNegInv[k], y2 = y * y, t = shNegB[k] * y, a = shNegA[k]
            const n = y2 + t + a, d = a * y2 + t + 1
            prod *= shNegDir[k] === 1 ? n / d : d / n
            if (prod > 1e100 || prod < 1e-100) { logSum += Math.log(prod); prod = 1 }
          }
          const dbNeg = baseNeg + DB * (logSum + Math.log(prod))
          totalDb += dbNeg
          totalAbs -= dbNeg
        }
        for (let k = 0; k < nRes; k++) {
          const band = resBands[k]
          const y = xi * band.invCenter, y2 = y * y, t = band.b * y, a = band.a
          const db = band.halfGain + band.direction * DB * Math.log((y2 + t + a) / (a * y2 + t + 1))
          totalDb += db
          totalAbs += Math.abs(db)
        }
      } else {
        for (let k = 0; k < m; k++) {
          const db = bands[k].db(xi)
          totalDb += db
          totalAbs += Math.abs(db)
        }
      }
      const r = curve[i] - totalDb
      residual[i] = r
      const e = Math.abs(r)
      if (i >= end && e > spill) spill = e
      if (i < N) sse += e * e
      const limit = i < end ? Math.max(knee, peakKnee * peakLimit[i]) : spillKnee
      if (e > limit) {
        const diff = e - limit
        tail += diff * diff * (i < end ? penalty : spillWeight)
      }
      const ex = totalAbs - Math.abs(curve[i]) - 5
      if (ex > 0) {
        excess[i] = ex
        cancellation += ex * ex
      } else {
        excess[i] = 0
      }
    }
    return { filters, bands, residual, excess, spill, rms: Math.sqrt(sse / N), loss: sse + tail + overlap * cancellation }
  }

  let current = evaluate(start, new Float64Array(x.length), new Float64Array(x.length))
  if (!p || current.loss < 1e-10) return current
  let scratch = new Float64Array(x.length), scratchEx = new Float64Array(x.length), damping = 0.01
  for (let iter = 0; iter < iterations; iter++) {
    // Gather active knots (weight > 0 || excess > 0) once per accepted outer step.
    let K = 0, hasOverlap = false
    const curRes = current.residual, curEx = current.excess
    for (let idx = 0; idx < knots.length; idx++) {
      const i = knots[idx]
      const e = curRes[i], absE = Math.abs(e)
      const limit = i < end ? Math.max(knee, peakKnee * peakLimit[i]) : spillKnee
      const pressure = i < end ? penalty : spillWeight
      const w = mass[i] * ((i < N ? 1 : 0) + (absE > limit ? pressure * (1 - limit / absE) : 0))
      const ex = overlap ? curEx[i] : 0
      if (w === 0 && ex <= 0) continue
      activeX[K] = x[i]
      activeE[K] = e
      activeW[K] = w
      activeEx[K] = ex
      if (ex > 0) {
        activeOW[K] = mass[i] * overlap
        hasOverlap = true
      } else {
        activeOW[K] = 0
      }
      K++
    }

    if (data.jCol.length < p * K) data.jCol = new Float64Array(p * K * 2)
    const jCol = data.jCol
    let nResJac = 0
    const curBands = current.bands
    for (let k = 0; k < m; k++) {
      const band = curBands[k]
      if (band.constantSign) {
        bandSign[k] = band.sign
        bandResIdx[k] = -1
      } else {
        bandSign[k] = 2
        bandResIdx[k] = nResJac++
      }
    }
    if (hasOverlap && nResJac > 0 && data.resSigns.length < nResJac * K) {
      data.resSigns = new Int8Array(nResJac * K * 2)
    }
    const resSigns = data.resSigns

    // Column-major Jacobian on active knots only, reusing 1/n and 1/m.
    for (let k = 0; k < m; k++) {
      const band = curBands[k]
      const o0 = 3 * k * K, o1 = o0 + K, o2 = o1 + K
      if (!band.direction) {
        const { invCenter, va, via } = band
        for (let t = 0; t < K; t++) {
          const xi = activeX[t]
          if (xi > 0 && xi < Infinity) {
            const y = xi * invCenter, d1 = 1 - y, c = d1 * d1
            const invN = 1 / (c + va * y), invM = 1 / (c + via * y)
            const u = va * y * invN, w = via * y * invM
            jCol[o0 + t] = 0.5 * (u + w)
            jCol[o1 + t] = TWO_DB * (1 - y * y) * (invN - invM)
            jCol[o2 + t] = TWO_DB * (w - u)
          } else {
            jCol[o0 + t] = 0; jCol[o1 + t] = 0; jCol[o2 + t] = 0
          }
        }
      } else {
        const { a, b, invCenter, direction, shelfQ } = band
        const fourDirDb = direction * FOUR_DB
        const halfDir = 0.5 * direction
        const baseGain = 0.5 - halfDir
        const needResSign = hasOverlap && bandResIdx[k] >= 0
        const rOff = needResSign ? bandResIdx[k] * K : 0
        const aMinus1 = a - 1, aPlus1 = a + 1
        for (let t = 0; t < K; t++) {
          const xi = activeX[t]
          if (xi > 0 && xi < Infinity) {
            const y = xi * invCenter, y2 = y * y, ty = b * y
            const invN = 1 / (y2 + ty + a), invM = 1 / (a * y2 + ty + 1)
            const halfT = 0.5 * ty
            const u = (a + halfT) * invN, w = (1 + halfT) * invM
            jCol[o0 + t] = baseGain + halfDir * (u + w)
            jCol[o1 + t] = fourDirDb * (u - w)
            jCol[o2 + t] = shelfQ * y * (invM - invN)
            if (needResSign) {
              const s = direction === 1 ? aMinus1 * (ty + aPlus1) : aMinus1 * (aPlus1 * y + b)
              resSigns[rOff + t] = s > 0 ? 1 : s < 0 ? -1 : 0
            }
          } else {
            jCol[o0 + t] = 0; jCol[o1 + t] = 0; jCol[o2 + t] = 0
            if (needResSign) {
              const db = xi === 0 ? (direction === 1 ? band.gain : 0) : (direction === -1 ? band.gain : 0)
              resSigns[rOff + t] = db > 0 ? 1 : db < 0 ? -1 : 0
            }
          }
        }
      }
    }

    // 3x3 band-tiled normal equation assembly over active knots.
    if (data.jViewsBuf !== jCol || data.jViewsK !== K || data.jViews.length < p) {
      const startCol = data.jViewsBuf === jCol && data.jViewsK === K ? data.jViews.length : 0
      if (!startCol) data.jViews.length = 0
      for (let c = startCol; c < p; c++) data.jViews[c] = jCol.subarray(c * K, (c + 1) * K)
      data.jViewsBuf = jCol
      data.jViewsK = K
    }
    const jViews = data.jViews
    if (!hasOverlap) {
      for (let A = 0; A < m; A++) {
        const ja0 = jViews[3 * A], ja1 = jViews[3 * A + 1], ja2 = jViews[3 * A + 2]
        let r0 = 0, r1 = 0, r2 = 0
        let d00 = 0, d10 = 0, d11 = 0, d20 = 0, d21 = 0, d22 = 0
        for (let t = 0; t < K; t++) {
          const wt = activeW[t], et = activeE[t]
          const j0 = ja0[t], j1 = ja1[t], j2 = ja2[t]
          const w0 = wt * j0, w1 = wt * j1, w2 = wt * j2
          waBase0[t] = w0; waBase1[t] = w1; waBase2[t] = w2
          r0 += w0 * et; r1 += w1 * et; r2 += w2 * et
          d00 += w0 * j0
          d10 += w1 * j0; d11 += w1 * j1
          d20 += w2 * j0; d21 += w2 * j1; d22 += w2 * j2
        }
        const ra0 = 3 * A, ra1 = ra0 + 1, ra2 = ra0 + 2
        rhs[ra0] = r0; rhs[ra1] = r1; rhs[ra2] = r2
        const row0 = ra0 * p, row1 = ra1 * p, row2 = ra2 * p
        matrix[row0 + ra0] = d00
        matrix[row1 + ra0] = d10; matrix[row1 + ra1] = d11
        matrix[row2 + ra0] = d20; matrix[row2 + ra1] = d21; matrix[row2 + ra2] = d22

        for (let B = 0; B < A; B++) {
          const cb0 = 3 * B
          dot3x3(waBase0, waBase1, waBase2, jViews[cb0], jViews[cb0 + 1], jViews[cb0 + 2],
            K, matrix, row0, row1, row2, cb0)
        }
      }
    } else {
      // Fuse the overlap term into the single 3x3 tiled pass.
      for (let A = 0; A < m; A++) {
        const ja0 = jViews[3 * A], ja1 = jViews[3 * A + 1], ja2 = jViews[3 * A + 2]
        const sA = bandSign[A]
        const rOffA = bandResIdx[A] * K
        let r0 = 0, r1 = 0, r2 = 0
        let d00 = 0, d10 = 0, d11 = 0, d20 = 0, d21 = 0, d22 = 0
        if (sA !== 2) {
          for (let t = 0; t < K; t++) {
            const wt = activeW[t], owt = activeOW[t]
            const j0 = ja0[t], j1 = ja1[t], j2 = ja2[t]
            const ows = owt * sA
            const wp = wt + ows, wm = wt - ows
            waBase0[t] = wt * j0; waBase1[t] = wt * j1; waBase2[t] = wt * j2
            waPos0[t] = wp * j0; waPos1[t] = wp * j1; waPos2[t] = wp * j2
            waNeg0[t] = wm * j0; waNeg1[t] = wm * j1; waNeg2[t] = wm * j2
            const rv = wt * activeE[t] - ows * activeEx[t]
            r0 += rv * j0; r1 += rv * j1; r2 += rv * j2
            const wd = sA ? wt + owt : wt
            const wd0 = wd * j0, wd1 = wd * j1, wd2 = wd * j2
            d00 += wd0 * j0
            d10 += wd1 * j0; d11 += wd1 * j1
            d20 += wd2 * j0; d21 += wd2 * j1; d22 += wd2 * j2
          }
        } else {
          for (let t = 0; t < K; t++) {
            const wt = activeW[t], owt = activeOW[t], s = resSigns[rOffA + t]
            const j0 = ja0[t], j1 = ja1[t], j2 = ja2[t]
            const ows = owt * s
            const wp = wt + ows, wm = wt - ows
            waBase0[t] = wt * j0; waBase1[t] = wt * j1; waBase2[t] = wt * j2
            waPos0[t] = wp * j0; waPos1[t] = wp * j1; waPos2[t] = wp * j2
            waNeg0[t] = wm * j0; waNeg1[t] = wm * j1; waNeg2[t] = wm * j2
            const rv = wt * activeE[t] - ows * activeEx[t]
            r0 += rv * j0; r1 += rv * j1; r2 += rv * j2
            const wd = s ? wt + owt : wt
            const wd0 = wd * j0, wd1 = wd * j1, wd2 = wd * j2
            d00 += wd0 * j0
            d10 += wd1 * j0; d11 += wd1 * j1
            d20 += wd2 * j0; d21 += wd2 * j1; d22 += wd2 * j2
          }
        }
        const ra0 = 3 * A, ra1 = ra0 + 1, ra2 = ra0 + 2
        rhs[ra0] = r0; rhs[ra1] = r1; rhs[ra2] = r2
        const row0 = ra0 * p, row1 = ra1 * p, row2 = ra2 * p
        matrix[row0 + ra0] = d00
        matrix[row1 + ra0] = d10; matrix[row1 + ra1] = d11
        matrix[row2 + ra0] = d20; matrix[row2 + ra1] = d21; matrix[row2 + ra2] = d22

        for (let B = 0; B < A; B++) {
          const cb0 = 3 * B
          const jb0 = jViews[cb0], jb1 = jViews[cb0 + 1], jb2 = jViews[cb0 + 2]
          const sB = bandSign[B]
          if (sB !== 2) {
            const wa0 = sB === 1 ? waPos0 : sB === -1 ? waNeg0 : waBase0
            const wa1 = sB === 1 ? waPos1 : sB === -1 ? waNeg1 : waBase1
            const wa2 = sB === 1 ? waPos2 : sB === -1 ? waNeg2 : waBase2
            dot3x3(wa0, wa1, wa2, jb0, jb1, jb2, K, matrix, row0, row1, row2, cb0)
          } else {
            const rOffB = bandResIdx[B] * K
            let m00 = 0, m01 = 0, m02 = 0
            let m10 = 0, m11 = 0, m12 = 0
            let m20 = 0, m21 = 0, m22 = 0
            for (let t = 0; t < K; t++) {
              const sb = resSigns[rOffB + t]
              const a0 = sb === 1 ? waPos0[t] : sb === -1 ? waNeg0[t] : waBase0[t]
              const a1 = sb === 1 ? waPos1[t] : sb === -1 ? waNeg1[t] : waBase1[t]
              const a2 = sb === 1 ? waPos2[t] : sb === -1 ? waNeg2[t] : waBase2[t]
              let b = jb0[t]; m00 += a0 * b; m10 += a1 * b; m20 += a2 * b
              b = jb1[t]; m01 += a0 * b; m11 += a1 * b; m21 += a2 * b
              b = jb2[t]; m02 += a0 * b; m12 += a1 * b; m22 += a2 * b
            }
            matrix[row0 + cb0] = m00; matrix[row0 + cb0 + 1] = m01; matrix[row0 + cb0 + 2] = m02
            matrix[row1 + cb0] = m10; matrix[row1 + cb0 + 1] = m11; matrix[row1 + cb0 + 2] = m12
            matrix[row2 + cb0] = m20; matrix[row2 + cb0 + 1] = m21; matrix[row2 + cb0 + 2] = m22
          }
        }
      }
    }

    // Rejected steps reuse the normal equations. Pin parameters only when
    // the *joint step* pushes out of bounds, not based on gradient alone.
    for (;;) {
      factor(matrix, lower, invDiag, p, damping)
      solve(lower, invDiag, rhs, step)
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
      const next = evaluate(trial, scratch, scratchEx)
      if (next.loss < current.loss) {
        if (next.loss < 1e-10 || next.loss > current.loss * 0.99998) return next
        scratch = current.residual
        scratchEx = current.excess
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

 // Protect both shoulders of a small peak, especially its tip. Don't
 // count the upperEQ fade as another sweep mark.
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
     for (let k = i - 1; k <= i + 1; k++) peak[k] = Math.min(peak[k], depth / (k === i ? 5 : 4))
   }
   return peak
 }
 
 // Polish each prefix independently. Penalize outliers relative to its
 // current RMS so the worst peaks still stand out with very few slots.
 // A bank spilling well past the cutoff can use the newest slot to
 // cancel the tail instead. Refit all sections as the constraint tightens.
 function polish(data: Problem, result: Result, overlap: number) {
   if (result.spill > 0.12 && result.filters.length > 1) {
     const edge: Filter = {
       type: 'PK', freq: hz(data.end - 1), gain: clamp(result.residual[N], -maxGain, maxGain), q: 3,
     }
     result = refine(data, [...result.filters.slice(0, -1), edge], 1, overlap, 10)
   } else if (result.spill <= 0.12) {
     result = refine(data, result.filters, 8, overlap / 5, 8, 64, 0.05, 2 * result.rms)
   }
   for (let weight = 256; result.spill > maxSpill && weight <= 2 ** 20; weight *= 16) {
     result = refine(data, result.filters, 1, 0.0002, 8, weight)
   }
   return result
 }

 export function fitBands(curve: Curve, rate: number, tolerance: number, upperHz?: number, maxFilters?: number,
   save?: (budget: number, best: Filter[]) => void, progress?: FitProgress): Filter[] {
   if (maxFilters === 0 && !progress) return []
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
  const mass = new Float64Array(x.length), knotList = [0]
  // Keep the entire stencil around sharp changes. A sparse gap next to
  // a turning point otherwise lets a narrow section hide between knots.
  let denseTo = 4
  for (let i = 1; i < N; i++) {
    const j = Math.min(i + 4, N - 2)
    if (Math.abs(2 * curve[j] - curve[j - 1] - curve[j + 1]) > 0.002) denseTo = j + 4
    if (i < denseFrom && i > denseTo && i % 5) continue
    const prev = knotList[knotList.length - 1], half = (i - prev) / 2
    knotList.push(i)
    mass[prev] += half
    mass[i] = half
  }
  mass[0] += 0.5
  mass[N - 1] += 0.5
  for (let i = N; i < x.length; i++) {
    knotList.push(i)
    mass[i] = 1
  }
  const knots = Int32Array.from(knotList)
  const kCap = knots.length
  const peakLimit = limits(curve, end, tolerance * 0.995)
  const data: Problem = {
    curve, x, end, rate, tolerance: tolerance * 0.995, peakLimit, knots, mass,
    jCol: new Float64Array(0), resSigns: new Int8Array(0),
    jViews: [], jViewsBuf: null, jViewsK: 0,
    activeX: new Float64Array(kCap), activeE: new Float64Array(kCap), activeW: new Float64Array(kCap),
    activeEx: new Float64Array(kCap), activeOW: new Float64Array(kCap),
    waBase0: new Float64Array(kCap), waBase1: new Float64Array(kCap), waBase2: new Float64Array(kCap),
    waPos0: new Float64Array(kCap), waPos1: new Float64Array(kCap), waPos2: new Float64Array(kCap),
    waNeg0: new Float64Array(kCap), waNeg1: new Float64Array(kCap), waNeg2: new Float64Array(kCap),
  }
  // Precompute log-grid midpoints once instead of calling hz/warp on every check().
  const midEnd = Math.min(end, N - 1)
  const midF = new Float64Array(midEnd + 1)
  const midX = new Float64Array(midEnd + 1)
  for (let i = 1; i <= midEnd; i++) {
    const f = hz(i - 0.5)
    midF[i] = f
    midX[i] = warp(f, rate)
  }
  // The two independently fitted layers can add coherently. Reserve
  // headroom in broad regions as well as at the protected extrema.
  const rmsLimit = tolerance < 0.2 ? 0.03 : tolerance < 0.4 ? 0.085 : 0.2

  // Keep the same search path for every budget, including after reserving
  // manual slots. Replace a viable prefix only if neither the rounded RMS
  // nor the worst error (including log-grid midpoints) gets worse.
  const resume = progress?.resume
  let { best = [], bestRms = Infinity, bestGrid = Infinity, bestPeak = Infinity } = resume ?? {}
  function check(r: Result) {
    if (r.spill > maxSpill) return false
    const filters = r.filters.map(quantize)
    const m = filters.length
    const bands = new Array<Band>(m)
    const pkInv = new Float64Array(m), pkVa = new Float64Array(m), pkVia = new Float64Array(m)
    const shInv = new Float64Array(m), shA = new Float64Array(m), shB = new Float64Array(m), shDir = new Int8Array(m)
    let nPk = 0, nSh = 0, baseGain = 0
    for (let k = 0; k < m; k++) {
      const band = new Band(filters[k], rate)
      bands[k] = band
      if (!band.gain) continue
      if (!band.direction) {
        pkInv[nPk] = band.invCenter
        pkVa[nPk] = band.va
        pkVia[nPk] = band.via
        nPk++
      } else {
        shInv[nSh] = band.invCenter
        shA[nSh] = band.a
        shB[nSh] = band.b
        shDir[nSh] = band.direction
        baseGain += band.halfGain
        nSh++
      }
    }
    const hasLog = nPk > 0 || nSh > 0
    function sumDb(xi: number) {
      if (xi > 0 && xi < Infinity) {
        if (!hasLog) return baseGain
        let prod = 1, logSum = 0
        for (let k = 0; k < nPk; k++) {
          const y = xi * pkInv[k], d1 = 1 - y, c = d1 * d1
          prod *= (c + pkVa[k] * y) / (c + pkVia[k] * y)
          if (prod > 1e100 || prod < 1e-100) { logSum += Math.log(prod); prod = 1 }
        }
        for (let k = 0; k < nSh; k++) {
          const y = xi * shInv[k], y2 = y * y, t = shB[k] * y, a = shA[k]
          const n = y2 + t + a, d = a * y2 + t + 1
          prod *= shDir[k] === 1 ? n / d : d / n
          if (prod > 1e100 || prod < 1e-100) { logSum += Math.log(prod); prod = 1 }
        }
        return baseGain + DB * (logSum + Math.log(prod))
      }
      let db = 0
      for (let k = 0; k < m; k++) db += bands[k].db(xi)
      return db
    }
    let sse = 0, grid = 0, peak = 0, accurate = true
    for (let i = 0; i < x.length; i++) {
      const error = curve[i] - sumDb(x[i])
      const absErr = Math.abs(error)
      if (i < end) {
        if (absErr > peakLimit[i]) accurate = false
      } else if (absErr > maxSpill) return false
      if (i < N) {
        sse += error * error
        if (absErr > grid) grid = absErr
      }
      if (absErr > peak) peak = absErr
      if (i >= 1 && i <= midEnd) {
        const miss = (curve[i - 1] + curve[i]) * 0.5 - sumDb(midX[i])
        const absMiss = Math.abs(miss)
        if (upperHz !== undefined && midF[i] >= upperHz && absMiss > maxSpill) return false
        if (absMiss > peak) peak = absMiss
      }
    }
    const rms = Math.sqrt(sse / N)
    if (best.length && (rms > bestRms || grid > bestGrid || peak > bestPeak)) return false
    best = filters
    bestGrid = grid
    bestPeak = peak
    bestRms = rms
    return accurate && rms <= rmsLimit && peak <= tolerance
  }

   // Grow under a gentle loss; polishing a tight budget must not trap the
   // next insertion in its local minimum. Stop on accuracy or stagnation,
   // even for an adaptive budget or an unattainable sub-grid feature.
   let { overlap = 0.001, checkpoint = Infinity, stale = 0 } = resume ?? {}
   let result: Pick<Result, 'filters' | 'residual' | 'loss'>
   if (resume) result = resume
   else {
     const initial = refine(data, [], 1, overlap)
     if (check(initial)) return best
     result = initial
   }
   const capacity = Math.floor(end / 3)
   while (result.filters.length < capacity && result.loss > 1e-10) {
     if (maxFilters !== undefined && result.filters.length >= maxFilters) {
       if (progress) {
         const { filters, residual, loss } = result
         progress.next = { filters, residual, loss, best, bestRms, bestGrid, bestPeak, overlap, checkpoint, stale }
       }
       break
     }
     // A cold fit capped here would return before attempting another insertion.
     save?.(result.filters.length, best)
     if (result.loss < checkpoint * 0.85) {
       checkpoint = result.loss
       stale = 0
     } else if (++stale >= 4) break
     if (best.length && result.filters.length >= best.length + 4) break
     const seed = pursuit(data, result.residual)
     if (!seed) break
     const next = refine(data, [...result.filters, seed], 1, overlap, upperHz === undefined ? 10 : 12)
     if (next.loss >= result.loss * 0.999) {
       if (!overlap) break
       overlap = 0
       const retry = refine(data, result.filters, 1, overlap)
       if (check(retry)) break
       result = retry
       continue
     }
     result = next
     if (check(next) || check(polish(data, next, overlap))) break
   }
   return best
 }
