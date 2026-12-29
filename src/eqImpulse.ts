import type { Curve } from './grid'
import { MusicFilter } from './playback-dsp'

type Setting = { curve: Curve; right?: Curve }
export type Impulse = { left: Float32Array<ArrayBuffer>; right?: Float32Array<ArrayBuffer> }
/** Everything an impulse depends on besides the EQ. The loudness trim is applied after the filter. */
export type ImpulseRequest = { id: number; binHz: number; bins: number; reference: number; settings: Setting[] }
export type ImpulseResult = { id: number; impulses: Impulse[] }

let filter: MusicFilter | undefined

export function renderImpulses({ binHz, bins, reference, settings }: Omit<ImpulseRequest, 'id'>): Impulse[] {
  const old = filter?.power
  if (!filter || old!.binHz !== binHz || old!.leftPower.length !== bins || old!.reference !== reference) {
    const silent = new Float64Array(bins)
    filter = new MusicFilter({ binHz, reference, leftPower: silent, rightPower: silent })
  }
  const { size } = filter
  return settings.map(({ curve, right }) => {
    const left = new Float32Array(size), other = right && new Float32Array(size)
    filter!.impulse(curve, left, right && { curve: right, out: other! }, null)
    return { left, right: other }
  })
}
