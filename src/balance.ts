import { clamp, flat, index, N, OCT, type Curve } from './grid'
import type { Choice } from './inference'
import { bassOnly, center, move, peak, present, scramble } from './directions'

export const balanceLimit = 12, refinementLimit = 4

// Work in dB at quarter-octave knots. This is a quadrature grid, not a
// list of questions. Every measurement is invariant to common gain.
export const stride = OCT / 4, size = (N - 1) / stride + 1
export const vector = () => new Float64Array(size)
const shape = (f: (x: number) => number) => Float64Array.from({ length: size }, (_, i) => f(i / 4))

// Prior covariances. A listener can like the broad balance and still have a
// bad seal or a pair of opposed resonances, so broad and local power vary
// independently. Large moves can be due to a bad start OR imprecise judgments:
// pair each prior with precise and imprecise answers, and let the session tell.
function makePriors() {
  const bass = shape(x => 2.7 / (1 + 2 ** (3.2 * (x - 2.8))))
  const high = shape(x => 2.7 / (1 + 2 ** (4 * (7.6 - x))))
  const seal = shape(x => 1.6 / (1 + 2 ** (5 * (x - 1.5))))
  const detail = shape(x => 1.8 / (1 + 2 ** (5 * (7 - x))) / (1 + 2 ** (6 * (x - 9.8))))
  // Each pair depends on its two knots and the distance between them.
  const broadAt = shape(d => 1.55 ** 2 * Math.exp(-0.5 * (d / 1.08) ** 2))
  const fineAt = shape(d => 0.7 ** 2 * Math.exp(-0.5 * (d / 0.46) ** 2))
  const detailAt = shape(d => Math.exp(-0.5 * (d / 0.26) ** 2))
  return [0.22, 1.8].flatMap(scale => [[0.42, 0.3], [1.8, 0.2]].flatMap(([local, weight]) => {
    const K = new Float64Array(size * size)
    for (let i = 0; i < size; i++) for (let j = 0; j <= i; j++) {
      const d = i - j
      const broad = bass[i] * bass[j] + high[i] * high[j] + broadAt[d]
      const fine = seal[i] * seal[j] + fineAt[d] + detail[i] * detail[j] * detailAt[d]
      K[i * size + j] = K[j * size + i] = scale * broad + local * fine
    }
    return [{ K, weight: weight * 0.72, floor: 0.11 ** 2 }, { K, weight: weight * 0.28, floor: 0.58 ** 2 }]
  }))
}
export const priors = makePriors()

// How much each knot counts: less at the ends of hearing, not at all above the limit.
export function audibility(upperHz?: number) {
  const end = upperHz === undefined ? size - 1 : index(upperHz) / stride
  const w = vector()
  let total = 0
  for (let i = 0; i < size; i++) {
    w[i] = Math.min(1, 0.65 + 0.075 * i, 0.4 + 0.14 * (size - 1 - i)) * (i ? clamp(end - i + 0.5, 0, 1) : 0.5)
    total += w[i]
  }
  for (let i = 0; i < size; i++) w[i] /= total
  return w
}

// Cubic interpolation from the knots to the full grid.
function expand(knots: Curve, upperHz?: number) {
  const out = flat()
  for (let j = 0; j < size - 1; j++) {
    const a = knots[j], b = knots[j + 1]
    const left = (b - (knots[j - 1] ?? a)) / 2, right = ((knots[j + 2] ?? b) - a) / 2
    for (let i = 0; i < stride; i++) {
      const t = i / stride
      out[j * stride + i] = a + t * (left + t * (3 * (b - a) - 2 * left - right + t * (2 * (a - b) + left + right)))
    }
  }
  out[N - 1] = knots[size - 1]
  center(out, upperHz)
  return out
}

export function dot(a: Curve, b: Curve) {
  let sum = 0
  for (let i = 0; i < size; i++) sum += a[i] * b[i]
  return sum
}

function variance(w: Curve, a: Curve) {
  const mean = dot(w, a)
  let sum = 0
  for (let i = 0; i < size; i++) sum += w[i] * (a[i] - mean) ** 2
  return sum
}

// A line normalized to unit RMS measures h' target, with h = w (line - weighted mean).
export function projection(w: Curve, line: Curve, h: Curve) {
  const mean = dot(w, line), rms = Math.sqrt(variance(w, line))
  if (rms > 1e-8) for (let i = 0; i < size; i++) h[i] = w[i] * (line[i] - mean) / rms
  return rms
}

export function product(K: Curve, h: Curve, out: Curve) {
  for (let i = 0, k = 0; i < size; i++) {
    let sum = 0
    for (let j = 0; j < size; j++) sum += K[k++] * h[j]
    out[i] = sum
  }
  return dot(h, out)
}

function trace(K: Curve, w: Curve) {
  let sum = 0
  for (let i = 0; i < size; i++) sum += w[i] * K[i * size + i]
  return sum
}

// Whatever is still wrong in the REST of the mix also sways an answer. As the
// mix improves, a fresh answer can outweigh an early one.
function noise(rest: number, travel: number, support = 0.8) {
  return (0.035 * travel) ** 2 + (0.45 * (1 - support) ** 1.5) ** 2 + 0.12 ** 2 * Math.max(0, rest)
}

// How likely an answer says nothing about what the listener wants. The first
// question comes before they know what to listen for, and someone who can't
// tell leaves the slider in the center.
function doubt(answer: number, value: number) {
  return (answer === 1 ? 0.3 : answer <= 3 ? 0.15 : 0.05) * (value ? 1 : 2)
}

export type Heard = {
  h: Curve; travel: number; y: number; choice: Choice; tracks?: NonNullable<Choice['balance']>['tracks']
}

// Saving an answer needs the same replay for the sound, the next question and
// its ranking by song. Keep the latest one. Treat it as read-only.
let latest: { history: Choice[]; result: ReturnType<typeof replayAll> } | undefined
export function replay(history: Choice[]) {
  if (latest?.history.length !== history.length || latest.history.some((choice, i) => choice !== history[i])) {
    latest = { history: [...history], result: replayAll(history) }
  }
  return latest.result
}

// Go through every answer in order. The curve moves to the best estimate after each one.
function replayAll(history: Choice[]) {
  const curve = flat(), next = flat(), line = vector(), k = vector()
  // Each mean is the change still wanted from the current curve.
  let models = priors.map(({ K, weight, floor }) => ({ K: K.slice(), mean: vector(), weight, floor, ignored: 0 }))
  const heard: Heard[] = []
  // Each run starts with the sound before Fine tune. Keep the actual changes
  // (including the soft knee), and never merge across a listening answer.
  const editRuns: Curve[][] = []
  let run: Curve[] | undefined, beforeLast: Curve | undefined
  // Rounds after an edit already had their say about it. Count those runs, and
  // keep the sound they led to before the first extra comparison.
  let settled = 0, beforeRefine: Curve | undefined
  for (const choice of history) {
    const { direction, value, balance, fineTune } = choice
    // Untagged answers and hand edits mean exactly the movement that was
    // heard. They shift the curve, and are never evidence for the model.
    if (fineTune || !balance || value === null) {
      if (fineTune && value) {
        if (!run) editRuns.push(run = [curve.slice()])
        move(curve, direction, value)
        run.push(curve.slice())
      } else if (value) move(curve, direction, value)
      continue
    }
    run = undefined
    const w = audibility(balance.upperHz), h = vector()
    for (let i = 0; i < size; i++) line[i] = direction[i * stride]
    const travel = projection(w, line, h)
    if (travel < 1e-8) continue
    if (balance.refine) beforeRefine ??= curve.slice()
    else settled = editRuns.length
    // Repeats on the same music are correlated, not independent votes.
    let shared = 0
    for (const earlier of heard) {
      if (earlier.tracks?.some(t => balance.tracks?.includes(t))) shared += (dot(line, earlier.h) / travel) ** 2
    }

    let chosen = 0
    if (value) {
      next.set(curve)
      move(next, direction, value)
      for (let i = 0; i < size; i++) chosen += h[i] * (next[i * stride] - curve[i * stride])
    }
    // Capture the absolute projection while the actual slider center is still
    // available. A later refit must not replay answers around its own estimates.
    const selected = value ? next : curve
    let y = 0
    for (let i = 0; i < size; i++) y += h[i] * selected[i * stride]
    heard.push({ h, travel, y, choice, tracks: balance.tracks })
    if (balance.refine && choice === history[history.length - 1]) beforeLast = curve.slice()
    const edge = Math.abs(value) === 1
    // Listeners stop slightly short of their optimum.
    const level = chosen * (edge ? 1 : 1.06)
    // Keep the possibility that this answer was wrong as a model of its own,
    // for up to two answers. Later answers decide which one holds.
    const ignoring: typeof models = [], wrong = doubt(heard.length, value)
    for (const model of models) {
      if (model.ignored < 2) ignoring.push({ ...model, K: model.K.slice(), mean: model.mean.slice(), ignored: model.ignored + 1,
        weight: model.weight * wrong * (edge ? 0.1 : 1.3 / travel) })
      model.weight *= 1 - wrong
    }
    for (const model of models) {
      const { K, mean } = model
      const total = trace(K, w) - product(K, w, k)
      const v = product(K, h, k), rest = total - v
      const predictive = v + (model.floor + noise(rest, travel, balance.support)) * (1 + 0.6 * shared)
      const error = level - dot(h, mean), z = clamp(error / Math.sqrt(predictive), -4, 4)
      let gain = error / predictive, shrink = 1 / predictive
      if (edge) {
        // An end stop is a lower bound (approximate normal tail likelihood).
        // Don't move beyond it, but leave more variance for an extension.
        const side = Math.sign(value)
        model.weight /= 1 + Math.exp(side * (1.596 * z + 0.0714 * z ** 3))
        if (side * error <= 0) gain = shrink = 0
        else shrink *= 0.45
      } else model.weight *= (1 + z ** 2 / 5) ** -3 / Math.sqrt(predictive)
      const common = dot(w, k)
      for (let i = 0, n = 0; i < size; i++) {
        const step = k[i] * shrink
        for (let j = 0; j < size; j++) K[n++] -= step * k[j]
        mean[i] += gain * (k[i] - common)
      }
    }
    models = [...models, ...ignoring].sort((a, b) => b.weight - a.weight).slice(0, 60)
    const mass = models.reduce((sum, model) => sum + model.weight, 0)
    line.fill(0)
    for (const model of models) {
      model.weight /= mass
      for (let i = 0; i < size; i++) line[i] += model.weight * model.mean[i]
    }
    // Relative to this decision's estimate, not the played curve: gain that
    // was clipped never becomes a pending edit.
    for (const { mean } of models) for (let i = 0; i < size; i++) mean[i] -= line[i]
    // The upper limit decides what counts as evidence, not where the curve ends.
    // Above it this is the best guess from below. The app cuts it off on top.
    const change = expand(line)
    next.set(curve)
    move(next, change, Math.min(1, 7 / peak(change)))
    // The soft knee and re-centering can change the largest step.
    let limit = 7
    for (let i = 0; i < N; i++) limit = Math.max(limit, Math.abs(next[i] - curve[i]))
    for (let i = 0; i < N; i++) curve[i] = limit === 7 ? next[i] : curve[i] + (next[i] - curve[i]) * (7 / limit)
  }
  return { curve, models, heard, editRuns, settled, beforeRefine: beforeRefine ?? curve, beforeLast }
}

// Questions a person can name: one shelf or one bump, in octaves above 20 Hz.
const shelf = (at: number) => ({ at, line: shape(x => 1 / (1 + 2 ** (3.5 * (x - at)))) })
const bump = (at: number, width: number) => ({ at, line: shape(x => 2 ** (-4 * ((x - at) / width) ** 2)) })
const steps = (from: number, to: number, by: number) => Array.from({ length: (to - from) / by + 1 }, (_, i) => from + i * by)
const bassShelves = steps(1.25, 3, 0.25).map(shelf), trebleShelves = steps(5.5, 9, 0.25).map(shelf)
// No shelf corner from 190 to 760 Hz: it would be one more bass question, and not a pure one.
const questions = [...bassShelves, ...trebleShelves,
  ...steps(0.75, 9.5, 0.25).map(at => bump(at, 0.6)), ...[1.1, 2].flatMap(width => steps(0.75, 9.25, 0.5).map(at => bump(at, width)))]
// Two bass questions are enough. More of them annoy and tell next to nothing.
const beyondBass = questions.filter(({ line }) => !bassOnly(expand(line)))

export function nextQuestion(history: Choice[], seed: number, upperHz?: number, coverage?: (direction: number[]) => number) {
  const rounds = history.length
  const { models, heard, curve } = replay(history)

  // Pool the models. Where they disagree, a line is worth rechecking.
  const w = audibility(upperHz), mean = vector(), k = vector(), h = vector()
  const K = new Float64Array(size * size)
  let floor = 0
  for (const model of models) {
    floor += model.weight * model.floor
    for (let i = 0, n = 0; i < size; i++) for (let j = 0; j < size; j++, n++)
      K[n] += model.weight * (model.K[n] + model.mean[i] * model.mean[j])
  }
  const common = product(K, w, mean)
  for (let i = 0, n = 0; i < size; i++) for (let j = 0; j < size; j++) K[n++] += common - mean[i] - mean[j]
  const total = trace(K, w)

  // Bass alone, then treble alone, then whatever tells the most. One answer
  // never settles the bass: ask a second and last time by the fourth question.
  const bass = history.filter(({ direction, balance }) => balance && bassOnly(direction, balance.upperHz)).length
  const pool = !rounds || rounds === 3 && bass < 2 ? bassShelves : rounds === 1 ? trebleShelves.filter(({ at }) => at >= 6.5)
    : bass < 2 ? questions : beyondBass
  const options: { line: Curve; score: number; travel: number; side: number }[] = []
  for (const { at, line } of pool) {
    if (!w[Math.round(at * 4)]) continue // Above the limit.
    const length = projection(w, line, h), v = product(K, h, k)
    let level = 0
    for (let j = 0; j < size; j++) level += h[j] * curve[j * stride]
    const travel = Math.min(3, Math.max(2.35 * Math.sqrt(v), 1.05 + Math.abs(level)))
    // Expected reduction in squared error over the whole curve. Also value
    // half-octave contrast: adjacent errors can cancel on broad lines and
    // still leave a conspicuous peak beside a trough.
    let risk = variance(w, k)
    for (let j = 2; j < size; j++) risk += 0.75 * w[j] * (k[j] - k[j - 2]) ** 2
    const score = risk / (v + floor + noise(total - v, travel))
    let side = scramble(seed + rounds), asked = 0
    for (const { h: previous } of heard) {
      const overlap = dot(previous, line) / length
      if (Math.abs(overlap) > 0.72) side = Number(overlap > 0)
      if (Math.abs(overlap) > 0.8) asked++
    }
    // Nobody wants the same question a third time.
    if (asked < 2) options.push({ line, score, travel, side })
  }
  options.sort((a, b) => b.score - a.score)
  // A question has to be worth more than its fatigue, in squared RMS dB.
  const cost = 0.25 ** 2 + (0.04 * rounds) ** 2
  if (rounds >= 4 && (!options.length || options[0].score < cost)) return { direction: [], done: true, reason: 'stable' as const }

  // The current song only reorders the best few distinct lines. It never
  // decides whether the session is finished.
  const tried: Curve[] = []
  let best = -1, direction: number[] = []
  for (const option of options) {
    if (option.score <= best || tried.length >= 3) break
    const rms = projection(w, option.line, h)
    if (tried.some(previous => Math.abs(dot(previous, option.line)) > 0.86 * rms)) continue
    const line = expand(option.line, upperHz), p = peak(line)
    const proposal = present(line, clamp(option.travel * p / rms, 3, 7 - 1e-12) / p, option.side)
    const score = option.score * (coverage ? 0.3 + 0.7 * coverage(proposal) : 1)
    if (score > best) { best = score; direction = proposal }
    if (!coverage) break
    tried.push(h.slice())
  }
  return { direction, done: false }
}
