import type { Filter } from './grid'

export const DB = 10 / Math.LN10

// The coefficients that survive serialization to the APO file. APO takes three
// decimals in a frequency for a thousands separator and reads 105.734 Hz as
// 105734 Hz, so never write more than two.
export function quantize(f: Filter): Filter {
  return { type: f.type, freq: +f.freq.toFixed(2), gain: +f.gain.toFixed(3), q: +f.q.toFixed(4) }
}

// Squared bilinear frequency. Working here instead of evaluating z^-1
// polynomials avoids catastrophic cancellation in low bass at high rates.
export const warp = (f: number, rate: number) => f >= rate / 2 ? Infinity : Math.tan(Math.PI * f / rate) ** 2

export class Band {
  readonly center: number
  readonly invCenter: number
  readonly a: number
  readonly v: number
  readonly va: number
  readonly via: number
  readonly b: number
  readonly shelfQ: number
  readonly direction: number
  readonly gain: number
  readonly halfGain: number
  readonly sign: number
  readonly constantSign: boolean

  constructor(filter: Filter, rate: number) {
    this.gain = filter.gain
    this.halfGain = filter.gain * 0.5
    this.center = warp(filter.freq, rate)
    this.invCenter = 1 / this.center
    this.a = 10 ** (filter.gain / 20)
    this.direction = filter.type === 'PK' ? 0 : filter.type === 'LSC' ? 1 : -1
    this.v = 1 / (filter.q * filter.q)
    this.va = this.v * this.a
    this.via = this.v / this.a
    const root = Math.sqrt(this.a)
    this.b = (this.v - 2) * root
    this.shelfQ = this.direction * 2 * DB * this.v * root
    this.sign = filter.gain > 0 ? 1 : filter.gain < 0 ? -1 : 0
    this.constantSign = !this.direction || this.b >= 0 || !filter.gain
  }

  // RBJ peaking and Q-controlled shelving sections (APO PK, LSC, HSC).
  // Optional Jacobian columns: dB gain, log prewarped frequency, log Q.
  db(x: number, j?: Float64Array, offset = 0): number {
    const { a, direction, invCenter, va, via } = this
    if (x === 0) return direction === 1 ? this.gain : 0
    if (x === Infinity) return direction === -1 ? this.gain : 0
    const y = x * invCenter
    if (!direction) {
      const d1 = 1 - y, c = d1 * d1
      const n = c + va * y, m = c + via * y
      if (j) {
        const invN = 1 / n, invM = 1 / m
        const u = va * y * invN, w = via * y * invM
        j[offset] = 0.5 * (u + w)
        j[offset + 1] = 2 * DB * (1 - y * y) * (invN - invM)
        j[offset + 2] = 2 * DB * (w - u)
      }
      return DB * Math.log(n / m)
    }
    const y2 = y * y, t = this.b * y, n = y2 + t + a, m = a * y2 + t + 1
    if (j) {
      const invN = 1 / n, invM = 1 / m
      const u = (a + 0.5 * t) * invN, w = (1 + 0.5 * t) * invM
      j[offset] = 0.5 + direction * (0.5 * (u + w) - 0.5)
      j[offset + 1] = direction * 4 * DB * (u - w)
      j[offset + 2] = this.shelfQ * y * (invM - invN)
    }
    return this.halfGain + direction * DB * Math.log(n / m)
  }

  // Use x/(1+x) here so the Nyquist endpoint is finite. A high-Q shelf
  // can overshoot on both sides; the stationary points are reciprocal in y.
  turningPoints(edges: number[]) {
    const add = (x: number) => edges.push(x / (1 + x))
    if (!this.direction) add(this.center)
    else if (this.b < 0) {
      const c = -(1 + this.a) / this.b, r = c + Math.sqrt(c * c - 1)
      add(this.center / r)
      add(this.center * r)
    }
  }
}
