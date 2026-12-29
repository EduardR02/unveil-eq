import type { Curve } from './grid'
import { pinkTable } from './pink'
import { MusicFilter, PinkFilter } from './playback-dsp'

type Setting = { curve: Curve; right?: Curve }
export type Impulse = { left: Float32Array<ArrayBuffer>; right?: Float32Array<ArrayBuffer> }
/** Everything an impulse depends on besides the EQ. The loudness trim is applied after the filter. */
export type ImpulseRequest = { id: number; binHz: number; bins: number; reference: number; settings: Setting[] }
export type PinkSetting = Setting & { ceilingPeak: number }
export type PinkRequest = { id: number; rate: number; table: boolean; pink: PinkSetting }
export type ImpulseResult = { id: number; impulses: Impulse[]; table?: Float32Array<ArrayBuffer> }

let filter: MusicFilter | undefined, noise: PinkFilter | undefined

export function renderPinkImpulse(eq: PinkFilter, { curve, right, ceilingPeak }: PinkSetting): Impulse {
  const left = new Float32Array(eq.size), other = right && new Float32Array(eq.size)
  eq.impulse(curve, left, ceilingPeak, right && { curve: right, out: other! })
  return { left, right: other }
}

export function preparePink({ rate, table, pink }: Omit<PinkRequest, 'id'>): Omit<ImpulseResult, 'id'> {
  if (noise?.rate !== rate) noise = new PinkFilter(rate)
  return { impulses: [renderPinkImpulse(noise, pink)], table: table ? pinkTable() : undefined }
}

function constant(curve: Curve) {
  for (let i = 1; i < curve.length; i++) if (curve[i] !== curve[0]) return false
  return true
}

// A constant log spectrum has zero phase and a single nonzero sample.
// Match MusicFilter's song master and its shared (not per-ear) peak.
export function flatResponse(reference: number, curve: Curve, right?: Curve) {
  if (!constant(curve) || (right && right !== curve && !constant(right))) return
  const master = Math.min(0.5, 0.06 / Math.sqrt(reference))
  const delta = (right ? right[0] - curve[0] : 0) * (Math.LN10 / 20)
  return {
    left: delta > 0 ? master * Math.exp(-delta) : master,
    right: delta < 0 ? master * Math.exp(delta) : master,
  }
}

export function renderImpulses({ binHz, bins, reference, settings }: Omit<ImpulseRequest, 'id'>): Impulse[] {
  const old = filter?.power
  if (!filter || old!.binHz !== binHz || old!.leftPower.length !== bins || old!.reference !== reference) {
    const silent = new Float64Array(bins)
    filter = new MusicFilter({ binHz, reference, leftPower: silent, rightPower: silent })
  }
  const { size } = filter
  return settings.map(({ curve, right }) => {
    const left = new Float32Array(size), other = right && new Float32Array(size)
    const flat = flatResponse(reference, curve, right)
    if (flat) {
      left[0] = flat.left
      if (other) other[0] = flat.right
    } else filter!.impulse(curve, left, right && { curve: right, out: other! }, null)
    return { left, right: other }
  })
}
