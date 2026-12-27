// Offline counterfactual: continue from the sound the listener has accepted.
// A policy can see only the saved answers, never the simulated listener.
import assert from 'node:assert/strict'
import { size, stride } from '../src/balance'
import { contrastQuestion } from '../src/balanceContrast'
import type { Curve } from '../src/grid'
import { audition, preference, roundLimit, type Choice } from '../src/inference'
import { pool, survey } from './balanceFusion'
import { decisionTime, explore, loss, rms, sub, type Conditions, type Taste } from './balanceListener'

const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length
const midpoint = (a: Curve, b: Curve) => a.map((v, i) => (v + b[i]) / 2)
const policies = ['local', 'principal', 'dispute', 'adaptive', 'contrast'] as const
type Policy = typeof policies[number]
type Pass = { history: Choice[]; selected: Curve[]; end: Curve; separate: number; clock: number[] }
type Estimate = { curve: Curve; seconds: number; rounds: number }
type Estimates = Record<string, Estimate>

// Alternate navigation: fewer auditions and a systematic pull toward the
// initially presented sound. This affects the original pass and restarts too.
export function anchored(taste: Taste, render: (p: number[]) => Curve, key: number, c: Conditions) {
  const [p] = explore(taste, [0.5], 1, render, key, c, 8)
  return [0.5 + 0.9 * (p - 0.5)]
}

export function refine(first: Pass, second: Pass, songs: Taste[], seed: number, conditions: Conditions, scenario: string) {
  const sameMusic = scenario === 'same'
  const a = survey(first.history, first.selected, first.end), b = survey(second.history, second.selected, second.end)
  const estimates: Estimates = {}
  const record = (name: string, curve: Curve, seconds = 0, rounds = 0) => { estimates[name] = { curve, seconds, rounds } }
  record('one', first.end)
  record('refit', pool(a))
  const regular = pool(a, undefined, false, undefined, true)
  record('quiet', regular)
  const avg = midpoint(a.curve, b.curve)
  record('average', avg, second.separate, second.history.length)
  record('twice', midpoint(avg, pool(a, b, sameMusic)), second.separate, second.history.length)
  record('quietTwice', pool(a, b, sameMusic, undefined, true), second.separate, second.history.length)
  assert(second.history.length >= 4)
  for (let n = 1; n <= 4; n++) {
    const prefix = { ...b, answers: b.answers.slice(0, n) }
    record(`restart${n}`, pool(a, prefix, sameMusic), second.clock[n - 1], n)
    record(`quietRestart${n}`, pool(a, prefix, sameMusic, undefined, true), second.clock[n - 1], n)
  }
  for (const policy of policies) {
    const history = first.history.slice(), selected = first.selected.slice(), used: Curve[] = []
    const K = new Float64Array(size * size)
    const adaptive = policy === 'adaptive' || policy === 'contrast'
    const gateName = (gate: number) => `${policy}Gate${gate}`
    const c = scenario === 'complex' && (policy === 'principal' || policy === 'contrast')
      ? { ...conditions, judgment: conditions.judgment * 1.5 } : conditions
    let current = first.end, refit = pool(a, undefined, false, K, adaptive), seconds = 0
    // Each gate commits before hearing the next answer. Continue the
    // counterfactual trajectory only for comparison with fixed budgets.
    const gates = adaptive ? [0.10, 0.15, 0.20] : []
    for (let n = 1; n <= 4; n++) {
      const key = seed + (n - 1) * 65537, slot = (n - 1) % songs.length
      if (policy === 'dispute') {
        // Add one plausible direction of model error to the covariance.
        const delta = sub(refit, current)
        for (let i = 0, k = 0; i < size; i++) for (let j = 0; j < size; j++)
          K[k++] += delta[i * stride] * delta[j * stride]
      }
      const principal = policy === 'principal' || policy === 'contrast'
      const question = contrastQuestion(K, current, refit, used, key, { principal })
      assert(question)
      const { direction, benefit } = question
      for (const gate of gates) {
        const name = gateName(gate)
        if (!estimates[name] && (benefit < gate || history.length >= roundLimit)) record(name, refit, seconds, n - 1)
      }
      const render = ([p]: number[]) => audition(current, direction, Math.round((2 * p - 1) * 100) / 100)
      const pick = scenario === 'anchor' ? anchored(songs[slot], render, key, c) : explore(songs[slot], [0.5], 1, render, key, c)
      seconds += decisionTime(songs[slot], pick, render, c).separate
      const value = Math.round((2 * pick[0] - 1) * 100) / 100
      selected.push(render(pick))
      history.push({ direction, value, balance: { version: 3, tracks: [slot + 1 + (sameMusic ? 0 : songs.length)] } })
      current = preference(history)
      const evidence = survey(history, selected, current)
      refit = pool(evidence, undefined, false, K, adaptive)
      if (policy === 'local') record(`quietLocal${n}`, pool(evidence, undefined, false, undefined, true), seconds, n)
      record(`${policy}${n}`, midpoint(current, refit), seconds, n)
      record(`${policy}Live${n}`, current, seconds, n)
      record(`${policy}Fit${n}`, refit, seconds, n)
    }
    for (const gate of gates) {
      const name = gateName(gate)
      if (!estimates[name]) record(name, refit, seconds, 4)
      assert(first.history.length + estimates[name].rounds <= roundLimit)
    }
  }
  return estimates
}

export type Refinement = { family: string; rounds: number; seconds: number; scores: Record<string, number[]> }
export function measure(family: string, target: Taste, first: Pass, a: Estimates, b: Estimates): Refinement {
  const scores: Record<string, number[]> = {}
  for (const [name, x] of Object.entries(a)) {
    const y = b[name]
    scores[name] = [Math.sqrt(loss(target, x.curve)), Math.sqrt(loss(target, y.curve)), rms(sub(x.curve, y.curve)),
      (x.seconds + y.seconds) / 2, (x.rounds + y.rounds) / 2]
    assert(scores[name].every(Number.isFinite), name)
  }
  return { family, scores, rounds: first.history.length, seconds: first.separate }
}
export function reportRefinement(rows: Refinement[], paired: (differences: number[]) => number[]) {
  const fmt = (n: number) => n.toFixed(3)
  const error = (row: Refinement, name: string) => (row.scores[name][0] + row.scores[name][1]) / 2
  const first = (name: string) => mean(rows.map(r => r.scores[name][0]))
  console.log('Cases, first rounds, first seconds:', rows.length, fmt(mean(rows.map(r => r.rounds))), fmt(mean(rows.map(r => r.seconds))))
  console.log('Method | first pair | both pairs | p95 | retest | extra seconds | extra rounds | paired diff vs twice [95% CI]')
  for (const name of Object.keys(rows[0].scores)) {
    const sorted = rows.flatMap(r => r.scores[name].slice(0, 2)).sort((a, b) => a - b)
    const diff = rows.map(r => error(r, name) - error(r, 'twice'))
    console.log(name, ...[first(name), mean(sorted), sorted[Math.ceil(sorted.length * 0.95) - 1],
      ...[2, 3, 4].map(i => mean(rows.map(r => r.scores[name][i]))), ...paired(diff)].map(fmt))
  }
  const names = ['one', 'twice', 'quiet', 'quietTwice', 'adaptiveFit3', 'contrastFit3', 'adaptiveGate0.1', 'contrastGate0.1']
  for (const name of ['adaptiveGate0.1', 'contrastGate0.1', 'adaptiveFit3', 'contrastFit3']) {
    const diff = (control: string) => paired(rows.map(r => error(r, name) - error(r, control))).map(fmt)
    const wins = rows.flatMap(r => [0, 1].map(i => Number(r.scores[name][i] < r.scores.one[i])))
    console.log('Paired', name, 'vs refit restart', ...diff('quietTwice'), 'vs single', ...diff('one'), 'wins vs single', fmt(mean(wins)))
  }
  console.log('Families, both pairs:', ...names)
  for (const family of new Set(rows.map(r => r.family))) {
    const group = rows.filter(r => r.family === family)
    console.log(family, ...names.map(name => fmt(mean(group.map(r => error(r, name))))))
  }
}
