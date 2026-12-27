import { audibility, balanceLimit, projection, refinementLimit, replay, size, stride, vector, type Edit } from './balance'
import { contrastQuestion } from './balanceContrast'
import { fit, observation } from './balanceFit'
import { center, dot, move, normalize, peak } from './directions'
import { clamp, type Curve } from './grid'
import type { Choice } from './inference'

type Plan = { direction: number[]; remaining: number }
const gate = 0.10

// Cache against replay's immutable result, not a possibly appended history.
const plans = new WeakMap<Curve, { seed: number; upperHz?: number; plan?: Plan }>()
const fitted = new WeakMap<Curve, Curve>()

// Forecast an answer at the posterior mean, subject to the actual slider's
// range, resolution and soft knee. Assume fresh music of ordinary coverage.
function forecast(direction: number[], current: Curve, target: Curve, upperHz?: number) {
  const h = vector(), line = vector()
  for (let i = 0; i < size; i++) line[i] = direction[i * stride]
  const travel = projection(audibility(upperHz), line, h)
  let delta = 0
  for (let i = 0; i < size; i++) delta += h[i] * (target[i * stride] - current[i * stride])
  const value = clamp(Math.round(100 * delta / travel) / 100, -1, 1)
  const selected = value ? current.slice() : current
  if (value) move(selected, direction, value)
  let y = 0
  for (let i = 0; i < size; i++) y += h[i] * selected[i * stride]
  return observation({ h, travel, y, choice: { direction, value } })
}

// The answers already hold part of what a hand edit fixed, but smooth a narrow
// one away. Add only what the fit lacks to get back to the level heard after
// each edit, never more than the edit itself.
function restore(curve: Curve, edits: Edit[], upperHz?: number) {
  for (const { choice: { direction, value }, after } of edits) {
    const axis = new Float64Array(direction), line = axis.slice()
    center(line, upperHz)
    const travel = dot(line, axis)
    // An edit entirely above the limit can't be compared. Keep it whole.
    const missing = travel > 1e-8 ? (dot(line, after) - dot(line, curve)) / travel : value!
    move(curve, direction, clamp(missing, Math.min(0, value!), Math.max(0, value!)))
  }
  return curve
}

export function refinementPlan(history: Choice[], seed: number, upperHz?: number): Plan | undefined {
  const guided = history.filter(choice => !choice.fineTune)
  if (!guided.length || guided.length >= balanceLimit) return
  let extra = 0
  for (const { balance, value } of guided) {
    if (balance?.version !== 3 || value === null || balance.refine === 'end') return
    if (balance.refine) extra++
  }
  const budget = Math.min(balanceLimit - guided.length, refinementLimit - extra)
  if (budget <= 0 || extra === guided.length) return
  const { heard, edits, curve } = replay(history)
  if (heard.length !== guided.length || heard.some(x => !(x.travel > 1e-8))) return
  const cached = plans.get(curve)
  if (cached && cached.seed === seed && cached.upperHz === upperHz) return cached.plan

  const used: Curve[] = []
  for (const { direction, balance } of guided) if (balance?.refine) {
    const line = new Float64Array(direction)
    center(line)
    normalize(line)
    used.push(line)
  }
  const K = new Float64Array(size * size), answers = heard.map(observation)
  let current = curve, plan: Plan | undefined
  for (let i = 0; i < budget; i++) {
    const refit = restore(fit(answers, true, K), edits, upperHz)
    const next = contrastQuestion(K, current, refit, used, seed + (extra + i) * 65537, { upperHz, gate })
    if (!next) break
    const { direction } = next
    if (!plan) plan = { direction, remaining: 1 }
    else plan.remaining++
    if (i + 1 < budget) {
      // Project shrinkage, not a fixed number of rounds. After the first
      // forecast use the expected fit as the center. Only real answers ever
      // reach replay, and each of them replaces the entire forecast.
      answers.push(forecast(direction, current, refit, upperHz))
      current = refit
    }
  }
  plans.set(curve, { seed, upperHz, plan })
  return plan
}

// A fresh raw preference for subsequent edits. As with ordinary Balance, the
// cutoff affected each measurement, but the live EQ applies its fade only once.
export function refinedCurve(history: Choice[]): Curve {
  const { curve, beforeLast, heard, edits } = replay(history)
  if (!heard.length) return curve.slice()
  const cached = fitted.get(curve)
  if (cached) return cached.slice()
  const out = fit(heard.map(observation), true)
  const p = peak(out)
  if (p > 12) for (let i = 0; i < out.length; i++) out[i] *= 12 / p
  restore(out, edits, history.at(-1)!.balance?.upperHz)
  if (beforeLast) {
    let step = 7
    for (let i = 0; i < out.length; i++) step = Math.max(step, Math.abs(out[i] - beforeLast[i]))
    if (step > 7) for (let i = 0; i < out.length; i++) out[i] = beforeLast[i] + (out[i] - beforeLast[i]) * (7 / step)
  }
  fitted.set(curve, out)
  return out.slice()
}
