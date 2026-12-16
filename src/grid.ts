// Only a sampling lattice; neither filter count nor control points are tied to it.
export const OCT = 96
export const N = 10 * OCT + 1
export const hz = (i: number) => 20 * 2 ** (i / OCT)
export const index = (f: number) => OCT * Math.log2(f / 20)
export const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x))
export type Curve = Float64Array<ArrayBuffer>
export const flat = (): Curve => new Float64Array(N)
export function at(curve: Curve, f: number) {
  const p = clamp(index(f), 0, N - 1), i = Math.floor(p)
  return curve[i] + (p - i) * ((curve[i + 1] ?? curve[i]) - curve[i])
}
export const add = (a: Curve, b: Curve): Curve => a.map((v, i) => v + b[i])
export type Filter = { type: 'PK' | 'LSC' | 'HSC'; freq: number; gain: number; q: number }
