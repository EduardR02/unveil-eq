// Offline comparison only. Inputs are two fresh Balance runs on the SAME
// starting sound. Never treat a second run's first slider as an edit to run 1.
import assert from 'node:assert/strict'
import { replay, size, stride, vector } from '../src/balance'
import { fit, interpolate, observation, type Observation } from '../src/balanceFit'
import type { Curve } from '../src/grid'
import type { Choice } from '../src/inference'
import { limitEQ } from '../src/upperEQ'
import { standard } from './balanceListener'

export type Survey = { curve: Curve; uncertainty: Curve; answers: Observation[]; upperHz?: number }
export function survey(history: Choice[], selected: Curve[], curve: Curve): Survey {
  const { models, heard } = replay(history)
  const uncertainty = vector()
  // Posterior variance at each knot, with the arbitrary overall gain removed.
  for (const { K, mean, weight } of models) {
    const row = vector()
    let common = 0
    for (let i = 0; i < size; i++) {
      for (let j = 0; j < size; j++) row[i] += K[i * size + j] / size
      common += row[i] / size
    }
    for (let i = 0; i < size; i++) uncertainty[i] += weight * (K[i * size + i] - 2 * row[i] + common + mean[i] ** 2)
  }
  // Check replay against the independently rendered, pre-shrink slider picks.
  assert.equal(heard.length, selected.length)
  for (const [i, { h, y }] of heard.entries()) {
    let pick = 0
    for (let j = 0; j < size; j++) pick += h[j] * selected[i][j * stride]
    assert(Math.abs(pick - y) < 1e-9)
  }
  return { curve, uncertainty, answers: heard.map(observation), upperHz: history[0].balance?.upperHz }
}
export function byConfidence(a: Survey, b: Survey) {
  const weight = interpolate(a.uncertainty.map((v, i) => v / (v + b.uncertainty[i])))
  return a.curve.map((x, i) => x + weight[i] * (b.curve[i] - x))
}

// Two identical stops can be correlated with different songs in their own
// runs. Break these ties by the whole history, never by which run came first.
function compareHistory(a: Survey, b: Survey) {
  if (a.answers.length !== b.answers.length) return a.answers.length - b.answers.length
  for (let i = 0; i < a.answers.length; i++) {
    const x = a.answers[i], y = b.answers[i]
    const order = x.y - y.y || x.bound - y.bound || x.noise - y.noise
    if (order) return order
    for (let j = 0; j < size; j++) if (x.h[j] !== y.h[j]) return x.h[j] - y.h[j]
    const tx = x.tracks.join(','), ty = y.tracks.join(',')
    if (tx !== ty) return tx < ty ? -1 : 1
  }
  return 0
}

export function pool(a: Survey, b?: Survey, sharedMusic = false, covariance?: Curve, regularize = false) {
  const rows = b && compareHistory(a, b) > 0 ? [...b.answers, ...a.answers] : [...a.answers, ...(b?.answers ?? [])]
  return limitEQ(fit(rows, regularize, covariance, sharedMusic ? undefined : b?.answers, standard.song), a.upperHz)
}
