// Chala, An Optimized Headphone Target Response Curve, §§2.1, 2.4, Table 1.
// https://purl.stanford.edu/bp189zs9642 — not the Neural Circle method.
import { center } from '../src/directions'
import { add, type Curve, type Filter } from '../src/grid'
import { response } from '../src/peq'
import { explore, loss, probes, rng, standard, sub, type Conditions, type Taste } from './balanceListener'

// Frequency/gain bounds and fixed Q from Table 1. Last two columns: our fit
// to PEQdB Studio's non-beta Diamond minus its Diffuse Field (384 log samples,
// index-DtE4aa55.js, 48 kHz RBJ, free offset; 0.00028 dB RMS residual).
const bands: [Filter['type'], number, number, number, number, number, number, number][] = [
  ['LSC', 80, 245, 2, 18, 0.6, 106.15105, 12.97976],
  ['PK', 2000, 4500, -11, 3, 1.2, 2480.75228, -2.19501],
  ['HSC', 2500, 6400, -6, 10, 0.7, 4733.48731, 3.09454],
]
export const diamondControls = bands.flatMap(([, lo, hi, min, max, , f, g]) =>
  [Math.log(f / lo) / Math.log(hi / lo), (g - min) / (max - min)])
function filters(p: number[]) {
  return bands.map(([type, lo, hi, min, max, q], i) => ({
    type, freq: lo * (hi / lo) ** p[2 * i], gain: min + (max - min) * p[2 * i + 1], q,
  }))
}
const diamond = response(filters(diamondControls), 48000)
export function relativeToDiamond(settings: Filter[]) {
  const curve = sub(response(settings, 48000), diamond)
  center(curve)
  return curve
}
export function squareCurve(p: number[]) {
  return relativeToDiamond(filters(p))
}

// With a common residual headphone error, DF calibration plus these three
// filters is equivalent to Diamond calibration plus the difference above.
// The paper describes averaging settings to derive the group target; the
// site's per-user aggregation isn't public. Report both parameter and curve
// averages, not an assertion about the site's finalization code.
export function threeSquares(songs: Taste[], residual: Curve, seed: number, c: Conditions, warm = false, budget = probes) {
  const render = (x: number[]) => add(residual, squareCurve(x))
  const trials = songs.map((song, i) => {
    const rand = rng(seed + i * 8191)
    const start = warm ? diamondControls : diamondControls.map(() => rand())
    return explore(song, start, 2, render, seed + i * 65537, c, budget, true)
  })
  const settings = trials.map(filters)
  const mean = settings[0].map((band, j) => ({ ...band,
    freq: settings.reduce((s, f) => s + f[j].freq, 0) / settings.length,
    gain: settings.reduce((s, f) => s + f[j].gain, 0) / settings.length,
  }))
  const curves = trials.map(render)
  return { end: add(residual, relativeToDiamond(mean)), first: curves[0],
    curveMean: curves[0].map((_, j) => curves.reduce((s, x) => s + x[j], 0) / curves.length) }
}

// Approximate attainable error, not a certified global minimum. Give an
// informed optimizer three starts and finer resolution than the human runs.
export function bestFit(taste: Taste, seed: number) {
  const rand = rng(seed), clean = { ...standard, judgment: 0, motor: 0 }
  let best = squareCurve(diamondControls)
  for (let i = 0; i < 3; i++) {
    let x = i ? diamondControls.map(() => rand()) : diamondControls
    for (let j = 0; j < 3; j++) x = explore(taste, x, 2, squareCurve, seed + i * 3 + j, clean, 24, true)
    const candidate = squareCurve(x)
    if (loss(taste, candidate) < loss(taste, best)) best = candidate
  }
  return best
}
