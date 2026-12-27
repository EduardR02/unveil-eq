import { audibility, product, projection, size, stride, vector } from './balance'
import { interpolate } from './balanceFit'
import { center, dot, normalize, peak, present, scramble } from './directions'
import { clamp, flat, index, OCT, type Curve } from './grid'

type Axis = { line: Curve; h: Curve }
let bank: { upperHz?: number; axes: Axis[] } | undefined

// Simple shapes provide both the baseline information score and a starting
// vector for power iteration. Their projections use the same weights as replay.
function candidates(upperHz?: number) {
  if (bank && bank.upperHz === upperHz) return bank.axes
  const axes: Axis[] = [], w = audibility(upperHz), knots = vector()
  function add(shape: (x: number) => number) {
    const line = flat()
    for (let i = 0; i < line.length; i++) line[i] = shape(i / OCT)
    center(line, upperHz)
    normalize(line)
    for (let i = 0; i < size; i++) knots[i] = line[i * stride]
    const h = vector()
    if (projection(w, knots, h) > 1e-8) axes.push({ line, h })
  }
  for (let at = 0.75; at <= 9.5; at += 0.25) {
    if (!w[at * 4]) break
    if (at >= 1.25 && at <= 3 || at >= 5.5 && at <= 9)
      add(x => 1 / (1 + 2 ** (3.5 * (x - at))))
    for (const width of [0.6, 1.1, 2]) add(x => 2 ** (-4 * ((x - at) / width) ** 2))
  }
  bank = { upperHz, axes }
  return axes
}

// Only integrate uncertainty over audible knots, modulo their common gain.
function project(K: Curve, h: Curve, out: Curve, count: number) {
  const variance = product(K, h, out)
  let common = 0
  for (let i = 0; i < count; i++) common += out[i] / count
  for (let i = 0; i < count; i++) out[i] -= common
  out.fill(0, count)
  return variance
}

export function contrastQuestion(K: Curve, current: Curve, refit: Curve, used: Curve[], key: number,
  { upperHz, principal = true, gate = 0 }: { upperHz?: number; principal?: boolean; gate?: number } = {}) {
  const count = upperHz === undefined ? size : Math.ceil(index(upperHz) / stride)
  const v = vector()
  let best = 0, line: Curve | undefined
  for (const candidate of candidates(upperHz)) {
    if (used.some(prev => Math.abs(dot(prev, candidate.line)) > 0.85)) continue
    const variance = project(K, candidate.h, v, count)
    let reduction = 0
    for (let i = 0; i < count; i++) reduction += v[i] * v[i]
    const score = reduction / (variance + 0.12 ** 2)
    if (score > best) { best = score; line = candidate.line }
  }
  const benefit = Math.sqrt(best / count)
  if (!line || benefit < gate) return

  const h = vector()
  if (principal) {
    // The dominant remaining uncertainty can be a contrast (e.g. presence
    // versus air), rather than a single shelf or bell.
    for (let i = 0; i < count; i++) h[i] = line[i * stride]
    for (let it = 0; it < 8; it++) {
      project(K, h, v, count)
      const p = peak(v)
      if (!p) return
      for (let i = 0; i < count; i++) h[i] = v[i] / p
    }
    h.fill(h[count - 1], count)
    line = interpolate(h)
    center(line, upperHz)
    if (!normalize(line)) return
  }
  for (let i = 0; i < count; i++) h[i] = line[i * stride] / count
  h.fill(0, count)
  const sd = Math.sqrt(Math.max(0, project(K, h, v, count)))
  let delta = 0
  for (let i = 0; i < line.length; i++) delta += (refit[i] - current[i]) * line[i]
  const travel = Math.min(6 / peak(line), clamp(2.5 * sd + Math.abs(delta / line.length), 0.6, 1.8))
  used.push(line)
  return { direction: present(line, travel, scramble(key)), benefit }
}
