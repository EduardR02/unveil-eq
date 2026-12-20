import type { Filter } from './grid'

const DB = 10 / Math.LN10

// The coefficients that survive serialization to the APO file.
export function quantize(f: Filter): Filter {
  return { type: f.type, freq: +f.freq.toFixed(3), gain: +f.gain.toFixed(3), q: +f.q.toFixed(4) }
}

// Squared bilinear frequency. Working here instead of evaluating z^-1
// polynomials avoids catastrophic cancellation in low bass at high rates.
export const warp = (f: number, rate: number) => f >= rate / 2 ? Infinity : Math.tan(Math.PI * f / rate) ** 2

export class Band {
  readonly center: number
  private readonly a: number
  private readonly v: number
  private readonly b: number
  private readonly shelfQ: number
  private readonly direction: number

  constructor(private readonly filter: Filter, rate: number) {
    this.center = warp(filter.freq, rate)
    this.a = 10 ** (filter.gain / 20)
    this.direction = filter.type === 'PK' ? 0 : filter.type === 'LSC' ? 1 : -1
    this.v = 1 / (filter.q * filter.q)
    const root = Math.sqrt(this.a)
    this.b = (this.v - 2) * root
    this.shelfQ = this.direction * 2 * DB * this.v * root
  }

  // RBJ peaking and Q-controlled shelving sections (APO PK, LSC, HSC).
  // Optional Jacobian columns: dB gain, log prewarped frequency, log Q.
  db(x: number, j?: Float64Array, offset = 0): number {
    const { a, direction, center, v } = this
    if (x === 0) return direction === 1 ? this.filter.gain : 0
    if (x === Infinity) return direction === -1 ? this.filter.gain : 0
    const y = x / center
    if (!direction) {
      const c = (1 - y) * (1 - y), d = v * y
      const n = c + a * d, m = c + d / a
      if (j) {
        const u = a * d / n, w = d / (a * m)
        j[offset] = 0.5 * (u + w)
        j[offset + 1] = 2 * DB * (1 - y * y) * (1 / n - 1 / m)
        j[offset + 2] = 2 * DB * (w - u)
      }
      return DB * Math.log(n / m)
    }
    const t = this.b * y, n = y * y + t + a, m = a * y * y + t + 1
    if (j) {
      const u = (a + 0.5 * t) / n, w = (1 + 0.5 * t) / m
      j[offset] = 0.5 + direction * (0.5 * (u + w) - 0.5)
      j[offset + 1] = direction * 4 * DB * (u - w)
      j[offset + 2] = this.shelfQ * y * (1 / m - 1 / n)
    }
    return this.filter.gain / 2 + direction * DB * Math.log(n / m)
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
