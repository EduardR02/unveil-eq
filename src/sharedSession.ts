import { add, clamp, flat, OCT, type Curve, type Filter } from './grid'
import { diamond } from './diamond'
import { preference } from './inference'
import { overlapOffset } from './measurement'
import { createManualLayer, type ManualFilter } from './manual'
import { defaultSweepMode, fresh, startingFit, type Session } from './session'
import { carryOver, leastSwing, limitCurve, pack, safeCurve, sharedCurve, swing, toGraph, withinLimits, type SharedDetail, type SharedEQ, type SharedSummary } from './sharedEQ'
import { reviewedLayers } from './sweepReview'
import { limitEQ } from './upperEQ'

export const tryEQs = 'Try EQs'

// A published EQ with the Diamond EQs needed to carry it over to `model`.
export type TriedEQ = { detail: SharedDetail; model: string; from: Curve | null; to: Curve | null }

// A measurement exists but couldn't be loaded, so trying again can help.
export class MeasurementError extends Error {}

// The Diamond EQ of each model, for playing its EQs and for drawing them. A failed one is forgotten, so it can be asked for again.
const asked = new Map<string, Promise<Curve | null>>(), ready = new Map<string, Curve | null>()
export function loadDiamond(name: string): Promise<Curve | null> {
  let request = asked.get(name)
  if (!request) {
    asked.set(name, request = diamond(name).then(curve => {
      ready.set(name, curve)
      return curve
    }))
    request.catch(() => asked.delete(name))
  }
  return request
}

export async function tryOn(detail: SharedDetail, model: string): Promise<TriedEQ> {
  const { eq } = detail
  if (!model || model === eq.model) return { detail, model, from: null, to: null }
  const load = (name: string) => loadDiamond(name).catch(cause => { throw new MeasurementError('Couldn’t load the headphone measurement.', { cause }) })
  const [from, to] = await Promise.all([eq.start === 'none' ? load(eq.model) : null, load(model)])
  return { detail, model, from, to }
}

// How another headphone sounds without EQ. That's an empty EQ made on it, carried
// over like a published one. It has no id, because it isn't published.
export async function tryHeadphone(name: string, model: string): Promise<TriedEQ> {
  const eq: SharedEQ = { model: name, start: 'none', base: null, preference: pack(flat()), manual: [] }
  const tried = await tryOn({ id: '', name, by: '', model: name, published: 0, tries: 0, likes: 0, graph: [], eq }, model)
  return { ...tried, detail: { ...tried.detail, graph: toGraph(carryOver(eq, model, tried.from, tried.to)) } }
}

// Whether it could be adjusted for the listener's headphones. Undefined if there was no need.
export function adjusted({ detail: { eq }, model, from, to }: TriedEQ): boolean | undefined {
  if (model && model !== eq.model) return !!to && (eq.start === 'Diamond' || !!from)
}

// The server checks the EQ as published. On other headphones its starting EQ
// is replaced, and the listener's upper limit cuts everything but the manual filters, so
// parts that canceled there may no longer do so. Check what will really play.
// Ordinary EQs pass and stay exactly as they are.
function safeLayers(carried: Curve, manual: Filter[], upperHz?: number): { base: number[]; manual: Filter[] } {
  const curve = carried.map(db => clamp(db, -36, 36))
  const filters = createManualLayer(48000)(manual.map(filter => ({ ...filter, enabled: true }))).gain ?? flat()
  const played = add(limitEQ(curve, upperHz), filters)
  if (withinLimits(played)) return { base: curve.some(Boolean) ? Array.from(curve) : [], manual }
  return { base: Array.from(limitCurve(add(curve, filters))), manual: [] }
}

// The published EQ, under the listener's own sweep unless they turned it off. The
// player and "Use this EQ" both start here, so what you keep is what you heard.
// Nothing else of the listener's tuning is used, including an imported base and
// its L/R difference.
export function sharedSession(session: Session, { detail: { eq }, model, from, to }: TriedEQ, sweep = true): Session {
  const { name, settings, fit, upperHz } = session
  const { marks, reviews, pass } = sweep ? session : fresh()
  const { base, manual: filters } = safeLayers(carryOver({ ...eq, manual: [] }, model, from, to), eq.manual, upperHz)
  const manual = filters.map(filter => ({ ...filter, enabled: true }))
  return {
    ...fresh(), name, base, startingTarget: base.length ? 'Shared' : undefined, marks, pass, settings, upperHz, fit: startingFit(fit, undefined),
    sweepMode: marks.length ? session.sweepMode : defaultSweepMode(base),
    // Reviews are placed by the listening choices before them, and there are none here.
    reviews: reviews?.map(review => ({ ...review, after: 0 })),
    manual: manual.length ? manual : undefined, sharedManual: manual,
    resume: 'Fine tune',
  }
}

// That session has no listening choices, so this is all of it.
export function triedCurve(session: Session, tried: TriedEQ, sweep = true): Curve {
  const next = sharedSession(session, tried, sweep)
  const { correction } = reviewedLayers(next, undefined, next.upperHz)
  const manual = createManualLayer(next.fit.rate)(next.manual ?? []).gain
  return manual ? add(correction, manual) : correction
}

const activeFilters = (manual: ManualFilter[] = []): Filter[] =>
  manual.filter(f => f.enabled && f.gain !== 0).map(({ type, freq, gain, q }) => ({ type, freq, gain, q }))

// Without the upper limit, which is personal like the sweep. Listeners have their own.
export function toSharedEQ(session: Session): SharedEQ {
  const { name, base, startingTarget, choices, manual } = session
  const start = startingTarget === 'Diamond' && base.length ? 'Diamond' : 'none'
  // Someone else's EQ already fits these headphones, so your changes simply add to it.
  const own = preference(choices)
  const tuned = startingTarget === 'Shared' && base.length ? add(new Float64Array(base), own) : own
  return {
    model: name, start,
    base: start === 'Diamond' ? pack(new Float64Array(base)) : null,
    preference: pack(tuned),
    manual: activeFilters(manual),
  }
}

// The listener's EQ without the sweep and upper limit, in the same form as a published graph. Null if there isn't one.
export function ownGraph({ base, choices, manual }: Session): number[] | null {
  const tuned = preference(choices), gain = createManualLayer(48000)(manual ?? []).gain
  const own = base.length ? add(tuned, new Float64Array(base)) : tuned
  const graph = toGraph(gain ? add(own, gain) : own)
  return graph.some(tenths => tenths !== graph[0]) ? graph : null
}

const smooth = OCT / 6
// Everything a saved session plays, smoothed for a small picture. Marks can be narrower than its steps.
export function sessionGraph(session: Session): number[] {
  const { choices, manual, upperHz, fit } = session
  const { correction, compensation } = reviewedLayers(session, undefined, upperHz)
  const played = add(correction, limitEQ(add(preference(choices), compensation), upperHz))
  const gain = createManualLayer(fit.rate)(manual ?? []).gain
  const curve = gain ? add(played, gain) : played
  return toGraph(curve.map((_, i) => {
    let sum = 0, weight = 0
    for (let j = Math.max(0, i - smooth); j <= Math.min(curve.length - 1, i + smooth); j++) {
      const share = 1 + smooth - Math.abs(i - j)
      sum += share * curve[j]
      weight += share
    }
    return sum / weight
  }))
}

// The models whose Diamond EQs are needed before an EQ can be drawn on the listener's headphones.
export function missingFor({ id, model: made }: SharedSummary, model: string): string[] {
  return !id || !model || model === made ? [] : [made, model].filter(name => !ready.has(name))
}

// A published EQ as it will play on the listener's headphones, in the same form as a published graph. Lists have only
// its graph, but the difference between two headphones adds to that like it does to the curves. Without the sweep and
// upper limit, like the listener's own, and level with it as in the large graph.
export function listenerGraph(eq: SharedSummary | SharedDetail, model: string, own: number[] | null): number[] {
  const from = ready.get(eq.model) ?? null, to = ready.get(model) ?? null
  const other = !!eq.id && !!model && model !== eq.model
  const curve = other && 'eq' in eq ? carryOver(eq.eq, model, from, to)
    : other && from && to ? graphCurve(eq.graph).map((db, i) => db + to[i] - from[i]) : graphCurve(eq.graph)
  const offset = overlapOffset(own ? graphCurve(own) : flat(), curve)
  return toGraph(curve.map(db => db + offset))
}

// How differently two graphs shape the sound, in dB. Overall gain doesn't count.
export function graphDistance(a: number[], b: number[]) {
  let sum = 0, squares = 0
  for (let i = 0; i < a.length; i++) {
    const difference = a[i] - b[i]
    sum += difference
    squares += difference * difference
  }
  return Math.sqrt(Math.max(0, squares / a.length - (sum / a.length) ** 2)) / 10
}

export const curveProblem = 'This EQ is too extreme to publish.'

// A missing model isn't one of them. People choose it before they publish.
export function publishProblem(session: Session, eq: SharedEQ): string | undefined {
  const { base, startingTarget, choices, sharedManual } = session
  if (base.length && eq.start === 'none' && startingTarget !== 'Shared') return 'EQs that start from an imported or saved EQ can’t be published.'
  if (sharedManual && !choices.length && JSON.stringify(activeFilters(sharedManual)) === JSON.stringify(eq.manual)) return 'Change something in Balance or Fine tune first.'
  const curve = sharedCurve(eq)
  if (!eq.manual.length && !eq.preference.some(Boolean) || swing(curve) < leastSwing) return 'There’s nothing to publish yet. Your sweep isn’t included.'
  if (!safeCurve(curve)) return curveProblem
}

export function graphCurve(graph: number[]): Curve {
  const curve = flat(), step = OCT / 6
  for (let i = 0; i < curve.length; i++) {
    const p = i / step, a = Math.floor(p), left = graph[a]
    curve[i] = (left + (p - a) * ((graph[a + 1] ?? left) - left)) / 10
  }
  return curve
}
