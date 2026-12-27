import { audibility, balanceLimit, projection, refinementLimit, replay, size, stride, vector, type Heard } from './balance'
import { contrastQuestion } from './balanceContrast'
import { fit, observation } from './balanceFit'
import { center, dot, move, normalize, peak } from './directions'
import { clamp, type Curve } from './grid'
import type { Choice } from './inference'

type Plan = { direction: number[]; remaining: number }
type Replay = ReturnType<typeof replay>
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
  return observation({ h, travel, y: project(h, selected), choice: { direction, value } })
}

// Combine changes on the same slider, even if it was widened or reversed.
// Independent edits must not share one scale: the fit can already account
// for the bass while missing a narrow treble change entirely.
function netEdits(run: Curve[]) {
  const edits: { line: Curve; amount: number }[] = []
  for (let i = 1; i < run.length; i++) {
    const line = run[i].slice(), previous = run[i - 1]
    for (let j = 0; j < line.length; j++) line[j] -= previous[j]
    const amount = normalize(line)
    if (amount <= 1e-8) continue
    const same = edits.find(e => Math.abs(dot(e.line, line)) > 1 - 1e-10)
    if (same) same.amount += dot(same.line, line) * amount
    else edits.push({ line, amount })
  }
  return edits
}

function project(h: Curve, curve: Curve) {
  let sum = 0
  for (let i = 0; i < size; i++) sum += h[i] * curve[i * stride]
  return sum
}

function editTargets({ editRuns, settled, beforeRefine }: Replay, checks: Heard[], upperHz?: number) {
  const edits = []
  for (const [i, run] of editRuns.entries()) {
    const after = run[0].slice()
    for (const { line, amount } of netEdits(run)) {
      if (Math.abs(amount) <= 1e-8) continue
      for (let i = 0; i < after.length; i++) after[i] += amount * line[i]
      const axis = line.slice()
      center(axis, upperHz)
      const travel = dot(axis, line), target = dot(axis, i < settled ? beforeRefine : after)
      const effect = checks.map(x => project(x.h, line))
      const power = effect.reduce((sum, x) => sum + x * x, 0)
      edits.push({ line, amount, axis, travel, target, effect, power })
    }
  }
  return edits
}

// Restore only what the joint fit missed. Only real extra comparisons
// can contradict an edit, never the forecast or the earlier rounds.
function editRestorer(replayed: Replay, upperHz?: number) {
  if (!replayed.editRuns.length) return
  const checks = replayed.heard.filter(x => x.choice.balance?.refine)
  const edits = editTargets(replayed, checks, upperHz)
  return (curve: Curve) => {
    const restored = []
    for (const edit of edits) {
      const { line, amount, axis, travel, target, power } = edit
      const missing = travel > 1e-8 ? (target - dot(axis, curve)) / travel : amount
      const gain = clamp(missing, Math.min(0, amount), Math.max(0, amount))
      if (!gain) continue
      move(curve, line, gain)
      if (power && travel > 1e-8) restored.push({ edit, gain, impact: gain * gain * power })
    }
    if (!restored.length) return

    // Resolve the most audible conflicts first. Leave a noise margin in dB
    // and don't extrapolate a tiny overlap into undoing an entire edit.
    const noise = 0.12
    restored.sort((a, b) => b.impact - a.impact)
    const error = checks.map(x => project(x.h, curve) - x.y)
    for (const { edit: { line, effect }, gain, impact } of restored) {
      let conflict = 0
      for (let i = 0; i < checks.length; i++) {
        const value = checks[i].choice.value!
        if (Math.abs(value) === 1 && value * error[i] > 0) continue // Already beyond the slider stop.
        conflict += error[i] * effect[i] * gain
      }
      const fraction = clamp((conflict - noise * Math.sqrt(impact)) / Math.max(impact, noise ** 2), 0, 1)
      if (!fraction) continue
      move(curve, line, -fraction * gain)
      for (let i = 0; i < error.length; i++) error[i] -= fraction * gain * effect[i]
    }
  }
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
  const replayed = replay(history), { heard, curve } = replayed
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
  const restore = editRestorer(replayed, upperHz)
  let current = curve, plan: Plan | undefined
  for (let i = 0; i < budget; i++) {
    const refit = fit(answers, true, K)
    restore?.(refit)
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
  const replayed = replay(history), { curve, beforeLast, heard } = replayed
  if (!heard.length) return curve.slice()
  const cached = fitted.get(curve)
  if (cached) return cached.slice()
  const out = fit(heard.map(observation), true)
  const p = peak(out)
  if (p > 12) for (let i = 0; i < out.length; i++) out[i] *= 12 / p
  editRestorer(replayed, history.at(-1)!.balance?.upperHz)?.(out)
  if (beforeLast) {
    let step = 7
    for (let i = 0; i < out.length; i++) step = Math.max(step, Math.abs(out[i] - beforeLast[i]))
    if (step > 7) for (let i = 0; i < out.length; i++) out[i] = beforeLast[i] + (out[i] - beforeLast[i]) * (7 / step)
  }
  fitted.set(curve, out)
  return out.slice()
}
