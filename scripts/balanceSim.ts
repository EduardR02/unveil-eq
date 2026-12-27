// bun scripts/balanceSim.ts [replicates per target family] [seed]
// bun scripts/balanceSim.ts --session "path/to/session.json" [paired runs]
// bun scripts/balanceSim.ts --repeat [replicates per family] [seed]
// bun scripts/balanceSim.ts --repeat --session "path/to/session.json" [paired runs]
// bun scripts/balanceSim.ts --refine [per family] [seed] [standard|tired|same|fresh|interaction|modes|headphones|anchor|complex]
// Paired synthetic sessions or a local saved-session replay. No audio or network access.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { parentPort, Worker, workerData } from 'node:worker_threads'
import { correctionFor } from '../src/diamond'
import { center, dot, move } from '../src/directions'
import { add, at, clamp, flat, hz, N, OCT, type Curve } from '../src/grid'
import { audition as slider, preference, propose, roundLimit, type Choice } from '../src/inference'
import { decodeSession } from '../src/session'
import { reviewedLayers } from '../src/sweepReview'
import { limitEQ } from '../src/upperEQ'
import { decisionTime, explore, loss, normal, probes, rms, rng, scale, standard, sub, type Conditions, type Taste } from './balanceListener'
import { bestFit, diamondControls, squareCurve, threeSquares } from './threeSquare'
import { byConfidence, pool, survey, type Survey } from './balanceFusion'
import { anchored, measure, refine, reportRefinement, type Refinement } from './balanceRefine'

const job: { seed: number; reps: number; start: number; stride: number; repeat: boolean; path?: string; scenario?: string } | null = workerData
const repeat = job?.repeat ?? process.argv[2] === '--repeat'
const scenario = job ? job.scenario : process.argv[2] === '--refine' ? process.argv[5] ?? 'standard' : undefined
if (scenario) assert(['standard', 'tired', 'same', 'fresh', 'interaction', 'modes', 'headphones', 'anchor', 'complex'].includes(scenario))
const args = process.argv.slice(repeat || scenario ? 3 : 2)
const sessionPath = job ? job.path : args[0] === '--session' ? args[1] : undefined
const reps = job?.reps ?? Number(sessionPath ? args[2] ?? 48 : args[0] ?? 12)
const seed = job?.seed ?? (sessionPath ? 48271 : Number(args[1] ?? 48271))
assert(Number.isSafeInteger(reps) && reps > 0 && Number.isSafeInteger(seed))
const zero = flat()
function shape(db: (f: number) => number) {
  const x = flat().map((_, i) => db(hz(i)))
  center(x)
  return x
}
const bell = (f: number, fc: number, width: number) => Math.exp(-0.5 * (Math.log2(f / fc) / width) ** 2)
const bass = shape(f => 1 / (1 + (f / 125) ** 3)), treble = shape(f => 1 / (1 + (4200 / f) ** 4))
const low = scale(bass, 1 / rms(bass)), orthogonal = sub(treble, scale(low, dot(treble, low)))
const high = scale(orthogonal, 1 / rms(orthogonal))
const families = ['exact', 'near', 'mild V', 'in-family', 'warm', 'broad', 'detailed', 'far']
const count = sessionPath ? reps : reps * families.length

function target(family: string, key: number) {
  const rand = rng(key), vary = (v: number) => v * (2 * rand() - 1)
  if (family === 'exact') return zero
  // Positive control: drawn directly from the continuous three-filter family.
  if (family === 'in-family') return squareCurve(diamondControls.map((x, i) => clamp(x + vary(i % 2 ? 0.18 : 0.25), 0, 1)))
  const [b, t, m] = ({ near: [vary(1), vary(1), vary(1)], 'mild V': [1.5, 1, -0.5], warm: [2, -2, 0],
    broad: [vary(4), vary(4), vary(3)], detailed: [2, 1, -1], far: [6, -4, 3] } as Record<string, number[]>)[family]
  const fb = 125 * 2 ** vary(0.65), ft = 4200 * 2 ** vary(0.6), fm = 1050 * 2 ** vary(0.9)
  const boost = 1 + vary(0.3), fc = 5300 * 2 ** vary(0.45), sign = rand() < 0.5 ? -1 : 1
  return shape(f => boost * (b / (1 + (f / fb) ** 3) + t / (1 + (ft / f) ** 4) + m * bell(f, fm, 0.72))
    + (family === 'detailed' ? sign * (4 * bell(f, fc, 0.26) - 3 * bell(f, fc * 1.65, 0.23) + 2 * bell(f, 210, 0.35)) : 0))
}

// Synthetic headphone errors, independent of taste. Use the actual starting
// EQ smoothing and gain limits, but don't claim to sample real headphones.
function headphone(key: number) {
  const rand = rng(key), vary = (v: number) => v * (2 * rand() - 1)
  const b = vary(6), h = vary(5), m = vary(3), fc = 6200 * 2 ** vary(0.65), level = 3 + vary(1.5)
  const raw = shape(f => b / (1 + (f / 150) ** 4) + m * bell(f, 1700, 0.75) + h / (1 + (4100 / f) ** 4)
    + level * (bell(f, fc, 0.21) - bell(f, fc * 1.5, 0.19)))
  const residual = add(raw, correctionFor(scale(raw, -1)))
  center(residual)
  return { raw, residual }
}
function passages(taste: Taste, key: number, c: Conditions, schedule?: Choice[]) {
  const rand = rng(key), offsets = new Map<number | 'tab', Curve>()
  return Array.from({ length: schedule?.length ?? 3 }, (_, i) => {
    const tracks = schedule?.[i].balance?.tracks
    const ids = tracks?.length ? tracks : [i + 1]
    let offset = zero
    for (const id of ids) {
      let shift = offsets.get(id)
      if (!shift) {
        shift = add(scale(bass, c.song * normal(rand)), scale(treble, c.song * normal(rand)))
        offsets.set(id, shift)
      }
      offset = add(offset, scale(shift, 1 / ids.length))
    }
    return { ...taste, ideal: add(taste.ideal, offset), other: taste.other && add(taste.other, offset) }
  })
}
const methods = ['1D', '2→1', '2D', '3→1', '3D'] as const
type Method = typeof methods[number]
function balance(method: Method, songs: Taste[], start: Curve, key: number, c: Conditions, schedule?: Choice[], timed = !!schedule, selected?: Curve[], clock?: number[]) {
  const history: Choice[] = []
  let separate = 0, shareable = 0, extras = 0
  let eq = zero, rounds = 0, six = zero, four = zero
  while (history.length < roundLimit) {
    const n = method.includes('→') && rounds ? 1 : Number(method[0])
    const axes: Curve[] = [], plan = history.slice()
    const slot = schedule ? Math.min(history.length, songs.length - 1) : rounds % songs.length
    const tag = schedule?.[slot].balance ?? { version: 3 as const, tracks: [songs.indexOf(songs[slot]) + 1] }
    const upperHz = tag.upperHz
    // No lookahead: plan additional axes using tentative center answers only.
    for (let i = 0; i < n; i++) {
      const q = propose(plan, key, upperHz)
      if (q.done) break
      axes.push(new Float64Array(q.direction))
      plan.push({ direction: q.direction, balance: tag, value: 0 })
    }
    if (!axes.length) break
    const travel = flat()
    function audition(p: number[]) {
      travel.fill(0)
      for (let j = 0; j < axes.length; j++) {
        const v = Math.round((2 * p[j] - 1) * 100) / 100
        for (let i = 0; i < N; i++) travel[i] += axes[j][i] * v
      }
      const curve = eq.slice()
      move(curve, travel, 1)
      return add(start, limitEQ(curve, upperHz))
    }
    assert(history.length + axes.length <= roundLimit)
    const song = songs[slot]
    const probeSeed = key + history.length * 65537
    const pick = scenario === 'anchor' ? anchored(song, audition, probeSeed, c)
      : explore(song, axes.map(() => 0.5), axes.length, audition, probeSeed, c)
    if (timed) {
      const time = decisionTime(song, pick, audition, c)
      separate += time.separate
      clock?.push(separate)
      shareable += time.shareable
      extras += Math.max(0, (plan[history.length].balance?.tracks?.length ?? 1) - 1)
    }
    const chosen = sub(audition(pick), start)
    if (selected) {
      // Capture the absolute slider selection before the production estimator
      // shrinks it. The projection weights already exclude the inaudible tail.
      assert.equal(axes.length, 1)
      selected.push(slider(eq, plan[history.length].direction, Math.round((2 * pick[0] - 1) * 100) / 100))
    }
    for (const [j, a] of axes.entries()) {
      // Project from each updated center so overlapping axes aren't counted twice.
      const value = axes.length === 1 ? Math.round((2 * pick[j] - 1) * 100) / 100
        : clamp(dot(a, sub(chosen, limitEQ(eq, upperHz))) / dot(a, a), -1, 1)
      history.push({ ...plan[history.length], value })
      eq = preference(history)
    }
    rounds++
    if (rounds <= 4) four = eq
    if (history.length <= 6) six = eq
  }
  const end = add(start, limitEQ(eq, schedule?.[0].balance?.upperHz))
  return { end, six: add(start, six), four: add(start, four), rounds, axes: history.length, separate, shareable, extras, history }
}

function score(t: Taste, x: Curve) {
  const error = sub(x, t.ideal), width = OCT / 3
  let worst = 0, sum = 0
  for (let i = 0; i < N; i++) {
    sum += error[i]
    if (i >= width) sum -= error[i - width]
    if (i >= width - 1) worst = Math.max(worst, Math.abs(sum / width))
  }
  const regret = loss(t, x)
  return { error: rms(error), worst, rootLoss: Math.sqrt(regret), global: Number(!t.other || loss({ ...t, other: undefined }, x) <= regret) }
}
type Result = { name: string; error: number; worst: number; rootLoss: number; global: number; retest: number; rounds: number; visits: number; four: number; six: number; averaged: number }
type Timing = { rounds: number; axes: number; separate: number; shareable: number; extras: number }
type Row = { family: string; results: Result[]; stress: Record<string, number[]>; times: Timing[] }
const mainNames = [...methods, '3sq', '3sq-warm']
// Keep the first three runs identical across the original and repeat benchmarks.
const runSeeds = [0x34abd17, 0x7314b52, 0x29687bc, 0x5d1a462]
const songSeed = (key: number) => key ^ 0x8cf56
function simulate(id: number): Row {
  const family = families[id % families.length], key = (seed + 65537 * id) | 0
  const ideal = target(family, key), t: Taste = { ideal, low, high, correlation: 0 }
  assert.equal(loss(t, ideal), 0)
  const { raw, residual } = headphone(key ^ 0x772abc31)
  const keys = runSeeds.slice(0, 3).map(x => key ^ x)
  const songs = keys.map(k => passages(t, songSeed(k), standard))
  const results: Result[] = [], stress: Record<string, number[]> = {}
  function record(name: string, end: Curve, repeat = end, rounds = 0, visits = 0, four = end, six = end, averaged = end) {
    const row = { name, ...score(t, end), rounds, visits, retest: rms(sub(end, repeat)),
      four: rms(sub(four, ideal)), six: rms(sub(six, ideal)), averaged: rms(sub(averaged, ideal)) }
    assert(Object.values(row).every(v => typeof v === 'string' || Number.isFinite(v)))
    results.push(row)
  }
  record('Diamond', zero)
  record('smoothed', residual)
  record('raw', raw)
  record('bestFit', bestFit(t, key))
  const plane = (i: number) => {
    const render = ([x, y]: number[]) => add(scale(bass, 12 * (x - 0.5)), scale(treble, 12 * (y - 0.5)))
    return render(explore(songs[i][0], [0.5, 0.5], 2, render, keys[i], standard))
  }
  record('fixedXY', plane(0), plane(1), 1, 2 * probes)
  const times: Timing[] = []
  for (const method of methods) {
    const [a, b, d] = keys.map((k, i) => balance(method, songs[i], zero, k, standard, undefined, i === 0))
    const { rounds, axes, separate, shareable, extras } = a
    times.push({ rounds, axes, separate, shareable, extras })
    record(method, a.end, b.end, a.rounds, a.axes * probes, a.four, a.six, scale(add(add(a.end, b.end), d.end), 1 / 3))
  }
  for (const warm of [false, true]) {
    const [a, b] = [0, 1].map(i => threeSquares(songs[i], zero, keys[i], standard, warm))
    record(warm ? '3sq-warm' : '3sq', a.end, b.end, 3, 18 * probes, a.end, a.first)
    if (!warm) {
      record('3sq-curveMean', a.curveMean, b.curveMean, 3, 18 * probes)
      const short = threeSquares(songs[0], zero, keys[0], standard, false, 4)
      record('3sq-short', short.end, threeSquares(songs[1], zero, keys[1], standard, false, 4).end, 3, 72)
    }
  }
  for (const [prefix, start] of [['smoothed', residual], ['raw', raw]] as const) {
    for (const m of ['1D', '2→1'] as const) {
      const a = balance(m, songs[0], start, keys[0], standard)
      record(`${prefix}/${m}`, a.end, balance(m, songs[1], start, keys[1], standard).end, a.rounds, a.axes * probes, a.four, a.six)
    }
  }
  record('smoothed/3sq', threeSquares(songs[0], residual, keys[0], standard).end,
    threeSquares(songs[1], residual, keys[1], standard).end, 3, 18 * probes)
  // Report sensitivities separately: no arbitrary mixing of mutually
  // incompatible models of preference into the primary comparison.
  const subset = ['1D', '2→1', '2D', '3D'] as const
  function scenario(label: string, taste: Taste, c: Conditions, sameSong = false) {
    const clips = passages(taste, keys[0] ^ 0x8cf56, c)
    if (sameSong) clips.fill(clips[0])
    const runs = subset.map(m => balance(m, clips, zero, keys[0], c).end)
    runs.push(threeSquares(clips, zero, keys[0], c).end, threeSquares(clips, zero, keys[0], c, true).end)
    stress[label] = runs.map(x => rms(sub(x, ideal)))
    if (taste.other || taste.correlation) stress[`${label}:rootLoss`] = runs.map(x => Math.sqrt(loss(taste, x)))
    if (taste.other) stress[`${label}:global`] = runs.map(x => score(taste, x).global)
    assert(stress[label].every(Number.isFinite))
  }
  scenario('no noise', t, { ...standard, judgment: 0, motor: 0, song: 0 })
  scenario('precise', t, { ...standard, judgment: 0.045, motor: 0.004 })
  scenario('noisy', t, { ...standard, judgment: 0.2 })
  scenario('pad noise ×1.5', t, { ...standard, load: 1.5 })
  scenario('no diagonals', t, { ...standard, diagonal: false })
  scenario('shaky', t, { ...standard, motor: 0.05 })
  scenario('shaky+fine', t, { ...standard, motor: 0.05, zoom: true })
  scenario('one song', t, standard, true)
  const sign = Math.floor(id / families.length) % 2 ? 1 : -1
  for (const rho of [0.4, 0.8]) scenario(`interaction ${rho}`, { ...t, correlation: sign * rho }, standard)
  if (family !== 'exact') scenario('two basins', { ...t, other: add(scale(ideal, 0.2), scale(low, 0.12)) }, standard)
  return { family, results, stress, times }
}

const mean = (a: number[]) => a.reduce((s, v) => s + v, 0) / a.length
const fmt = (x: number) => x.toFixed(3)
const quantile = (a: number[], p: number) => a.slice().sort((x, y) => x - y)[Math.ceil(a.length * p) - 1]
function paired(d: number[]) {
  const rand = rng(seed)
  // Resample within target families, always retaining method pairs.
  const groups = sessionPath ? 1 : families.length
  const boots = Array.from({ length: 1500 }, () => {
    let sum = 0
    for (let i = 0; i < d.length; i++) sum += d[i % groups + groups * Math.floor(rand() * reps)]
    return sum / d.length
  })
  return [mean(d), quantile(boots, 0.025), quantile(boots, 0.975)]
}
function timingReport(pairs: Timing[][], extraSeconds: number) {
  console.log('Mean rounds, coordinates, core seconds, total seconds (p10, median, p90) at half early overlap')
  const totals = (runs: Timing[], share: number, extra: number) =>
    runs.map(r => r.separate - share * r.shareable + extra * r.extras)
  for (let i = 0; i < pairs[0].length; i++) {
    const runs = pairs.map(p => p[i]), total = totals(runs, 0.5, extraSeconds)
    const stats = [mean(runs.map(x => x.rounds)), mean(runs.map(x => x.axes)), mean(totals(runs, 0.5, 0)),
      mean(total), ...[0.1, 0.5, 0.9].map(p => quantile(total, p))]
    assert(stats.every(Number.isFinite))
    console.log(methods[i], ...stats.map(fmt))
  }
  console.log('2→1 savings vs 1D: shared early fraction | sec/extra track | mean s | median s | faster fraction')
  for (const extra of extraSeconds ? [0, extraSeconds] : [0]) for (const share of [0, 0.5, 1]) {
    const savings = pairs.map(pair => {
      const [a, b] = totals(pair, share, extra)
      return a - b
    })
    console.log(share, extra, ...[mean(savings), quantile(savings, 0.5), mean(savings.map(x => Number(x > 0)))].map(fmt))
  }
}

function report(rows: Row[]) {
  const names = rows[0].results.map(r => r.name)
  const get = (name: string) => rows.map(row => row.results[names.indexOf(name)])
  const base = get('1D')
  console.log(`Seed ${seed}. ${count} paired cases, ${reps} per family. dB RMS unless indicated. Primary: single optimum, no interaction.`)
  timingReport(rows.map(r => r.times), 0)
  console.log('method mean median p95 worstThird retest rounds auditions after4rounds after72auditions')
  for (const name of names) {
    const r = get(name), e = r.map(x => x.error)
    const stats = [mean(e), quantile(e, 0.5), quantile(e, 0.95), mean(r.map(x => x.worst))]
    const fields = r[0].rounds ? [mean(r.map(x => x.retest)), mean(r.map(x => x.rounds)), mean(r.map(x => x.visits))] : []
    if (mainNames.includes(name)) fields.push(mean(r.map(x => x.four)), mean(r.map(x => x.six)))
    console.log(name, ...[...stats, ...fields].map(fmt))
  }
  console.log('3 independent sessions averaged:', ...methods.map(m => `${m} ${fmt(mean(get(m).map(x => x.averaged)))}`))
  console.log('paired delta vs 1D, bootstrap 95% interval, wins vs 1D, improved over unmodified Diamond')
  for (const name of mainNames) {
    const r = get(name), d = r.map((x, i) => x.error - base[i].error), start = get('Diamond')
    console.log(name, ...paired(d).map(fmt), d.filter(v => v < 0).length, r.filter((x, i) => x.error < start[i].error).length)
  }
  const columns = ['Diamond', ...mainNames, 'bestFit', 'smoothed', 'smoothed/1D', 'smoothed/2→1', 'smoothed/3sq']
  console.log('family:', ...columns)
  for (const family of families) console.log(family, ...columns.map(name => fmt(mean(get(name).flatMap((x, i) => rows[i].family === family ? [x.error] : [])))))
  console.log('sensitivity: 1D 2→1 2D 3D 3sq 3sq-warm')
  for (const label of new Set(rows.flatMap(r => Object.keys(r.stress)))) {
    const scores = rows.flatMap(r => r.stress[label] ? [r.stress[label]] : [])
    console.log(label, ...scores[0].map((_, i) => fmt(mean(scores.map(s => s[i])))))
  }
}

function refinementCase(id: number) {
  const family = families[id % families.length], key = (seed + 65537 * id) | 0
  let ideal = target(family, key)
  if (scenario === 'headphones') ideal = sub(ideal, headphone(key ^ 0x772abc31).residual)
  const t: Taste = { ideal, low, high, correlation: 0 }
  if (scenario === 'interaction') t.correlation = Math.floor(id / families.length) % 2 ? 0.6 : -0.6
  if (scenario === 'modes') t.other = add(scale(ideal, 0.2), scale(low, 0.12))
  const same = scenario === 'same'
  const initial = same || scenario === 'fresh' ? { ...standard, song: 0.4 } : standard
  const later = scenario === 'tired' ? { ...standard, judgment: 0.18, motor: 0.022 } : initial
  function run(offset: number) {
    const k = key ^ runSeeds[offset], next = key ^ runSeeds[offset + 1]
    const songs = passages(t, songSeed(k), initial)
    const more = same ? songs : passages(t, songSeed(next), later)
    function pass(tracks: Taste[], s: number, c: Conditions) {
      const selected: Curve[] = [], clock: number[] = []
      return { ...balance('1D', tracks, zero, s, c, undefined, true, selected, clock), selected, clock }
    }
    const first = pass(songs, k, initial), second = pass(more, next, later)
    return { first, estimates: refine(first, second, more, next, later, scenario!) }
  }
  const a = run(0), b = run(2)
  return measure(family, t, a.first, a.estimates, b.estimates)
}

type RepeatCase = { family: string; rounds: number; results: Record<string, number[]> }
function repeatCase(id: number, schedule?: Choice[], saved?: Curve): RepeatCase {
  const family = saved ? 'session' : families[id % families.length], key = (seed + 65537 * id) | 0
  const ideal = saved ?? target(family, key)
  const t: Taste = { ideal, low, high, correlation: 0 }
  function listen(run: number, music = run, conditions = standard, taste = t) {
    const k = key ^ runSeeds[run]
    const songs = passages(taste, songSeed(key ^ runSeeds[music]), conditions, schedule)
    const selected: Curve[] = []
    const { end, history } = balance('1D', songs, zero, k, conditions, schedule, false, selected)
    return survey(history, selected, end)
  }
  function combine(a: Survey, b: Survey, shared = false) {
    const average = scale(add(a.curve, b.curve), 0.5), joint = pool(a, b, shared)
    return {
      single: a.curve, second: b.curve, average, confidence: byConfidence(a, b), joint,
      blend: scale(add(average, joint), 0.5),
    }
  }
  // Two independent pairs measure test–retest error of the combined result.
  const a = listen(0), b = listen(1), c = listen(2), d = listen(3)
  function primary(x: Survey, y: Survey) {
    const pair = combine(x, y)
    // Separate gains from changing the estimator vs pooling the evidence.
    const singleRefit = pool(x)
    return { ...pair, singleRefit, refitAverage: scale(add(singleRefit, pool(y)), 0.5) }
  }
  const first = primary(a, b), again = primary(c, d)
  const error = (x: Curve, y = ideal) => { const diff = sub(x, y); center(diff); return rms(diff) }
  assert(error(first.joint, pool(b, a)) < 1e-8, 'Swapping the runs changed the fit')
  const results: Record<string, number[]> = {}
  for (const name of Object.keys(first) as (keyof typeof first)[]) {
    results[name] = [error(first[name]), error(again[name]), error(first[name], again[name])]
  }
  // Same music keeps its original tonal offset; decisions and motor noise
  // are freshly sampled. A separate stress case degrades only the second run.
  const same = combine(a, listen(1, 0), true)
  const noisy = combine(a, listen(1, 1, { ...standard, judgment: 0.24, motor: 0.035 }))
  for (const name of ['average', 'confidence', 'joint', 'blend'] as const) {
    results[name].push(error(same[name]), error(noisy[name]))
  }
  // If two sounds are attractive, proximity to their midpoint isn't the goal.
  const multi = { ...t, other: add(scale(ideal, 0.2), scale(low, 0.12)) }
  const modes = combine(listen(0, 0, standard, multi), listen(1, 1, standard, multi))
  results.modes = [modes.single, modes.average, modes.joint].map(x => Math.sqrt(loss(multi, x)))
  // A second pass on top of the first solution, not a second fresh start.
  const secondKey = key ^ runSeeds[1]
  const nextSongs = passages(t, songSeed(secondKey), standard, schedule)
  const continued = balance('1D', nextSongs, a.curve, secondKey, standard, schedule, false)
  results.continued = [error(continued.end), continued.rounds]
  assert(Object.values(results).every(xs => xs.every(Number.isFinite)))
  return { family, rounds: (a.answers.length + b.answers.length + c.answers.length + d.answers.length) / 4, results }
}

function repeatReport(rows: RepeatCase[]) {
  // Cluster by target. Use both disjoint pairs, not individual answers, to
  // compare the errors. The single-run baseline averages errors, not curves.
  function errors(row: RepeatCase, method: string) {
    const r = row.results
    if (method === 'one') return mean([...r.single.slice(0, 2), ...r.second.slice(0, 2)])
    return mean(r[method].slice(0, 2))
  }
  const names = ['one', 'average', 'confidence', 'joint', 'blend', 'singleRefit', 'refitAverage']
  console.log(`Seed ${seed}, ${rows.length} paired cases × 2 independent pairs. Mean fresh rounds ${fmt(mean(rows.map(r => r.rounds)))}`)
  console.log('Mean RMS, median, p95, retest RMS, paired delta vs average (95% bootstrap), fraction beating average')
  for (const method of names) {
    const values = rows.flatMap(({ results: r }) => method === 'one'
      ? [...r.single.slice(0, 2), ...r.second.slice(0, 2)] : r[method].slice(0, 2))
    const retest = rows.map(({ results: r }) => method === 'one' ? (r.single[2] + r.second[2]) / 2 : r[method][2])
    const diff = rows.map(r => errors(r, method) - errors(r, 'average'))
    const wins = rows.flatMap(({ results: r }) => (method === 'one' ? ['single', 'second'] : [method])
      .flatMap(m => [0, 1].map(i => Number(r[m][i] < r.average[i]))))
    console.log(method, ...[mean(values), quantile(values, 0.5), quantile(values, 0.95), mean(retest), ...paired(diff), mean(wins)].map(fmt))
  }
  console.log('Original benchmark, first pair only: mean RMS, p95, paired delta vs average (95% bootstrap)')
  for (const name of ['single', 'second', ...names.slice(1), 'continued']) {
    const values = rows.map(r => r.results[name][0])
    console.log(name, ...[mean(values), quantile(values, 0.95), ...paired(values.map((v, i) => v - rows[i].results.average[0]))].map(fmt))
  }
  console.log('Extra rounds on top:', fmt(mean(rows.map(r => r.results.continued[1]))))
  console.log('Stress: mean RMS on same songs, then noisy second run')
  for (const name of ['average', 'confidence', 'joint', 'blend']) console.log(name, ...[3, 4].map(i => fmt(mean(rows.map(row => row.results[name][i])))))
  console.log('Two basins, mean root loss: one, average, joint', ...[0, 1, 2].map(i => fmt(mean(rows.map(r => r.results.modes[i])))))
  console.log('Paired joint-minus-refitAverage and joint-minus-one, 95% bootstrap:',
    ...['refitAverage', 'one'].flatMap(m => paired(rows.map(r => errors(r, 'joint') - errors(r, m))).map(fmt)))
  console.log('Family:', ...names)
  for (const family of new Set(rows.map(r => r.family))) {
    const subset = rows.filter(r => r.family === family)
    console.log(family, ...names.map(name => fmt(mean(subset.map(row => errors(row, name))))))
  }
}

function sessionTiming(path: string) {
  const session = decodeSession(JSON.parse(readFileSync(path, 'utf8')))
  const guided = session.choices.filter(x => !x.fineTune)
  assert(guided.length >= 2 && guided.every(x => x.balance), 'Need at least two recorded Balance questions')
  const { correction, compensation } = reviewedLayers(session, undefined, session.upperHz)
  const base = session.base.length ? new Float64Array(session.base) : zero
  const sweep = sub(correction, session.startingTarget === 'Imported' ? base : limitEQ(base, session.upperHz))
  const raw = preference(session.choices), guidedEQ = preference(guided)
  const tonal = limitEQ(raw, session.upperHz)
  const after = limitEQ(guidedEQ, session.upperHz)
  const fine = sub(tonal, after)
  const rebalance = sub(limitEQ(add(raw, compensation), session.upperHz), tonal)
  const layers = [sweep, after, fine, rebalance, add(sweep, add(tonal, rebalance))]
  console.log('Hz | reviewed Sweep | Balance | Fine tune | compensation | total (excluding base/manual)')
  for (const f of [40, 100, 500, 1000, 1450, 1500, 2000, 4000, 8000, 12000, 15000]) {
    console.log(f, ...layers.map(a => fmt(at(a, f))))
  }
  console.log('Centered RMS:', ...[...layers, tonal].map(a => { const x = a.slice(); center(x); return fmt(rms(x)) }), '(last: Balance+Fine)')
  // Use only the guided layer as a proxy for the preferred change from the
  // common post-Sweep starting sound. Never train on subsequent Fine tune.
  const taste = { ideal: limitEQ(guidedEQ, guided[0].balance?.upperHz), low, high, correlation: 0 }
  const times = guided.map((x, i) => {
    const current = preference(guided.slice(0, i))
    const render = ([p]: number[]) => limitEQ(slider(current, x.direction, 2 * p - 1), x.balance?.upperHz)
    return decisionTime(taste, [((x.value ?? 0) + 1) / 2], render, standard).separate
  })
  const tracks = guided.map(x => x.balance?.tracks ?? [])
  const extra = tracks.reduce((n, ids) => n + Math.max(0, ids.length - 1), 0)
  const core = times.reduce((a, b) => a + b)
  console.log('Recorded rounds / distinct tracks per round / core seconds per round:', guided.length, tracks.map(t => t.length).join(','), times.map(fmt).join(','))
  console.log('Recorded replay total seconds at 0, 6, 10, 14 seconds per extra track:', ...[0, 6, 10, 14].map(s => fmt(core + extra * s)))
  // Don't extrapolate a long final track list into every additional round.
  const typical = guided.slice().sort((a, b) => (a.balance!.tracks?.length ?? 0) - (b.balance!.tracks?.length ?? 0))[Math.floor(guided.length / 2)]
  const schedule = guided.slice()
  while (schedule.length < roundLimit) schedule.push(typical)
  // Count each track once on the opening pad, for both the perceived
  // optimum and the clock. Averaging the two rounds overweights shared tracks.
  const padTracks = [...new Set([...tracks[0], ...tracks[1]])]
  const padSchedule = schedule.map((x, i) => i >= 2 ? x : { ...x, balance: { ...x.balance!, tracks: padTracks } })
  const pairs = Array.from({ length: reps }, (_, i) => {
    const key = seed + i * 65537
    return (['1D', '2→1'] as const).map(method => {
      const plan = method === '1D' ? schedule : padSchedule
      return balance(method, passages(taste, key ^ 0x8cf56, standard, plan), zero, key, standard, plan)
    })
  })
  console.log(`${reps} paired re-tunes; RMS miss vs recorded Balance:`, ...[0, 1].map(i => fmt(mean(pairs.map(p => rms(sub(p[i].end, taste.ideal)))))))
  timingReport(pairs, 10)
}

if (sessionPath && !repeat) {
  sessionTiming(sessionPath)
} else if (job) {
  const rows: (Row | RepeatCase | Refinement)[] = []
  const guided = sessionPath ? decodeSession(JSON.parse(readFileSync(sessionPath, 'utf8'))).choices.filter(x => !x.fineTune) : undefined
  const saved = guided && limitEQ(preference(guided), guided[0].balance?.upperHz)
  if (guided) {
    assert(guided.length >= 2 && guided.every(x => x.balance), 'Need at least two recorded Balance questions')
    const typical = guided.slice().sort((a, b) => (a.balance!.tracks?.length ?? 0) - (b.balance!.tracks?.length ?? 0))[Math.floor(guided.length / 2)]
    while (guided.length < roundLimit) guided.push(typical)
  }
  for (let i = job.start; i < count; i += job.stride)
    rows.push(scenario ? refinementCase(i) : repeat ? repeatCase(i, guided, saved) : simulate(i))
  parentPort!.postMessage(rows)
} else {
  assert(rms(squareCurve(diamondControls)) < 1e-8)
  assert(Math.abs(dot(low, high)) < 1e-9)
  const stride = Math.min(12, availableParallelism(), count)
  const rows: Row[] = [], repeats: RepeatCase[] = [], refinements: Refinement[] = []
  await Promise.all(Array.from({ length: stride }, async (_, start) => {
    const worker = new Worker(new URL(import.meta.url), { workerData: { seed, reps, start, stride, repeat, path: sessionPath, scenario } })
    const [slice] = await once(worker, 'message')
    if (scenario) slice.forEach((row: Refinement, i: number) => { refinements[start + i * stride] = row })
    else if (repeat) slice.forEach((row: RepeatCase, i: number) => { repeats[start + i * stride] = row })
    else slice.forEach((row: Row, i: number) => { rows[start + i * stride] = row })
  }))
  assert.equal((scenario ? refinements : repeat ? repeats : rows).filter(Boolean).length, count)
  if (scenario) {
    console.log(`Refinement: ${scenario}, seed ${seed}. Root loss (dB RMS in standard case)`)
    reportRefinement(refinements, paired)
  } else if (repeat) repeatReport(repeats)
  else report(rows)
}
