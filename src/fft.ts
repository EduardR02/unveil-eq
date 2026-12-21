// Reusable radix-4 complex FFT (with one trailing radix-2 pass when log2(size)
// is odd) plus packed N/2-point real transforms. Only inverse transforms divide
// by the transform size.
export class FFT {
  readonly real: Float64Array<ArrayBuffer>
  readonly imag: Float64Array<ArrayBuffer>
  private readonly tmpR: Float64Array<ArrayBuffer>
  private readonly tmpI: Float64Array<ArrayBuffer>
  private readonly perm: Uint32Array<ArrayBuffer>
  private readonly twiddles: Float64Array<ArrayBuffer>
  private readonly oddLog2: boolean
  private half?: FFT
  private realTw?: Float64Array<ArrayBuffer>

  constructor(size: number) {
    if (size < 2 || (size & (size - 1))) throw new RangeError('FFT size must be a power of two')
    this.real = new Float64Array(size)
    this.imag = new Float64Array(size)
    const bits = 31 - Math.clz32(size)
    this.oddLog2 = (bits & 1) === 1
    if (size <= 4) {
      this.tmpR = new Float64Array(0)
      this.tmpI = new Float64Array(0)
      this.perm = new Uint32Array(0)
      this.twiddles = new Float64Array(0)
      return
    }

    this.tmpR = new Float64Array(size)
    this.tmpI = new Float64Array(size)
    const quads = size >> 2
    const perm = new Uint32Array(quads)
    const evenQuads = this.oddLog2 ? quads >> 1 : quads
    if (evenQuads >= 4) {
      const shift = evenQuads >> 2
      for (let i = 0; i < evenQuads; i++) {
        perm[i] = (perm[i >> 2] >> 2) | ((i & 3) * shift)
      }
    }
    if (this.oddLog2) {
      for (let i = evenQuads - 1; i >= 0; i--) {
        const r = perm[i] << 1
        perm[i] = r
        perm[evenQuads + i] = r | 1
      }
    }
    this.perm = perm

    const r4Limit = this.oddLog2 ? size >> 1 : size
    let twLen = 0
    for (let q = 4; q * 4 <= r4Limit; q <<= 2) twLen += 6 * (q - 1)
    if (this.oddLog2) twLen += 2 * ((size >> 1) - 1)
    const twiddles = new Float64Array(twLen)
    let offset = 0
    for (let q = 4; q * 4 <= r4Limit; q <<= 2) {
      const step = 2 * Math.PI / (q << 2)
      for (let j = 1; j < q; j++) {
        const a1 = step * j
        const a2 = a1 + a1
        const a3 = a2 + a1
        twiddles[offset++] = Math.cos(a1)
        twiddles[offset++] = Math.sin(a1)
        twiddles[offset++] = Math.cos(a2)
        twiddles[offset++] = Math.sin(a2)
        twiddles[offset++] = Math.cos(a3)
        twiddles[offset++] = Math.sin(a3)
      }
    }
    if (this.oddLog2) {
      const half = size >> 1
      const step = 2 * Math.PI / size
      for (let j = 1; j < half; j++) {
        const a = step * j
        twiddles[offset++] = Math.cos(a)
        twiddles[offset++] = Math.sin(a)
      }
    }
    this.twiddles = twiddles
  }

  transform(inverse = false) {
    const { real, imag } = this
    const n = real.length
    if (n === 2) {
      const r0 = real[0], i0 = imag[0], r1 = real[1], i1 = imag[1]
      if (inverse) {
        real[0] = (r0 + r1) * 0.5; imag[0] = (i0 + i1) * 0.5
        real[1] = (r0 - r1) * 0.5; imag[1] = (i0 - i1) * 0.5
      } else {
        real[0] = r0 + r1; imag[0] = i0 + i1
        real[1] = r0 - r1; imag[1] = i0 - i1
      }
      return
    }
    if (n === 4) {
      const r0 = real[0], i0 = imag[0], r1 = real[1], i1 = imag[1]
      const r2 = real[2], i2 = imag[2], r3 = real[3], i3 = imag[3]
      const t0r = r0 + r2, t0i = i0 + i2
      const t1r = r0 - r2, t1i = i0 - i2
      const t2r = r1 + r3, t2i = i1 + i3
      const t3r = r1 - r3, t3i = i1 - i3
      if (inverse) {
        real[0] = (t0r + t2r) * 0.25; imag[0] = (t0i + t2i) * 0.25
        real[1] = (t1r - t3i) * 0.25; imag[1] = (t1i + t3r) * 0.25
        real[2] = (t0r - t2r) * 0.25; imag[2] = (t0i - t2i) * 0.25
        real[3] = (t1r + t3i) * 0.25; imag[3] = (t1i - t3r) * 0.25
      } else {
        real[0] = t0r + t2r; imag[0] = t0i + t2i
        real[1] = t1r + t3i; imag[1] = t1i - t3r
        real[2] = t0r - t2r; imag[2] = t0i - t2i
        real[3] = t1r - t3i; imag[3] = t1i + t3r
      }
      return
    }

    const { tmpR, tmpI, perm, twiddles, oddLog2 } = this
    const q1 = n >> 2, q2 = n >> 1, q3 = q1 + q2

    // Pass 1: fused base-4 butterfly + digit reversal into scratch buffers.
    // Inverse uses IFFT(X) = conj(FFT(conj(X))) / N by negating imag on load
    // here and negating + scaling imag on write-out in the final stage.
    const imSign = inverse ? -1 : 1
    for (let g = 0, out = 0; g < q1; g++, out += 4) {
      const p0 = perm[g], p1 = p0 + q1, p2 = p0 + q2, p3 = p0 + q3
      const r0 = real[p0], i0 = imSign * imag[p0]
      const r1 = real[p1], i1 = imSign * imag[p1]
      const r2 = real[p2], i2 = imSign * imag[p2]
      const r3 = real[p3], i3 = imSign * imag[p3]
      const t0r = r0 + r2, t0i = i0 + i2
      const t1r = r0 - r2, t1i = i0 - i2
      const t2r = r1 + r3, t2i = i1 + i3
      const t3r = r1 - r3, t3i = i1 - i3
      tmpR[out] = t0r + t2r;     tmpI[out] = t0i + t2i
      tmpR[out + 1] = t1r + t3i; tmpI[out + 1] = t1i - t3r
      tmpR[out + 2] = t0r - t2r; tmpI[out + 2] = t0i - t2i
      tmpR[out + 3] = t1r - t3i; tmpI[out + 3] = t1i + t3r
    }

    // Intermediate radix-4 passes in-place on tmpR/tmpI.
    let twOff = 0
    const midLimit = oddLog2 ? q2 : n - 1
    for (let q = 4; (q << 2) <= midLimit; q <<= 2) {
      const span = q << 2
      for (let base = 0; base < n; base += span) {
        {
          const i1 = base + q, i2 = i1 + q, i3 = i2 + q
          const r0 = tmpR[base], m0 = tmpI[base]
          const r1 = tmpR[i1],   m1 = tmpI[i1]
          const r2 = tmpR[i2],   m2 = tmpI[i2]
          const r3 = tmpR[i3],   m3 = tmpI[i3]
          const t0r = r0 + r2, t0i = m0 + m2
          const t1r = r0 - r2, t1i = m0 - m2
          const t2r = r1 + r3, t2i = m1 + m3
          const t3r = r1 - r3, t3i = m1 - m3
          tmpR[base] = t0r + t2r; tmpI[base] = t0i + t2i
          tmpR[i1]   = t1r + t3i; tmpI[i1]   = t1i - t3r
          tmpR[i2]   = t0r - t2r; tmpI[i2]   = t0i - t2i
          tmpR[i3]   = t1r - t3i; tmpI[i3]   = t1i + t3r
        }
        for (let j = 1, t = twOff; j < q; j++, t += 6) {
          const i0 = base + j, i1 = i0 + q, i2 = i1 + q, i3 = i2 + q
          let a = tmpR[i1], b = tmpI[i1], c = twiddles[t], s = twiddles[t + 1]
          const r1 = a * c + b * s, m1 = b * c - a * s
          a = tmpR[i2]; b = tmpI[i2]; c = twiddles[t + 2]; s = twiddles[t + 3]
          const r2 = a * c + b * s, m2 = b * c - a * s
          a = tmpR[i3]; b = tmpI[i3]; c = twiddles[t + 4]; s = twiddles[t + 5]
          const r3 = a * c + b * s, m3 = b * c - a * s
          const r0 = tmpR[i0], m0 = tmpI[i0]
          const t0r = r0 + r2, t0i = m0 + m2
          const t1r = r0 - r2, t1i = m0 - m2
          const t2r = r1 + r3, t2i = m1 + m3
          const t3r = r1 - r3, t3i = m1 - m3
          tmpR[i0] = t0r + t2r; tmpI[i0] = t0i + t2i
          tmpR[i1] = t1r + t3i; tmpI[i1] = t1i - t3r
          tmpR[i2] = t0r - t2r; tmpI[i2] = t0i - t2i
          tmpR[i3] = t1r - t3i; tmpI[i3] = t1i + t3r
        }
      }
      twOff += 6 * (q - 1)
    }

    // Final pass: reads tmpR/tmpI and writes directly into real/imag
    // (fusing 1/N scaling and conjugation when inverse).
    const rScale = inverse ? 1 / n : 1
    const iScale = inverse ? -1 / n : 1
    if (!oddLog2) {
      {
        const r0 = tmpR[0],  m0 = tmpI[0]
        const r1 = tmpR[q1], m1 = tmpI[q1]
        const r2 = tmpR[q2], m2 = tmpI[q2]
        const r3 = tmpR[q3], m3 = tmpI[q3]
        const t0r = r0 + r2, t0i = m0 + m2
        const t1r = r0 - r2, t1i = m0 - m2
        const t2r = r1 + r3, t2i = m1 + m3
        const t3r = r1 - r3, t3i = m1 - m3
        real[0]  = (t0r + t2r) * rScale; imag[0]  = (t0i + t2i) * iScale
        real[q1] = (t1r + t3i) * rScale; imag[q1] = (t1i - t3r) * iScale
        real[q2] = (t0r - t2r) * rScale; imag[q2] = (t0i - t2i) * iScale
        real[q3] = (t1r - t3i) * rScale; imag[q3] = (t1i + t3r) * iScale
      }
      for (let j = 1, t = twOff; j < q1; j++, t += 6) {
        const i1 = j + q1, i2 = j + q2, i3 = j + q3
        let a = tmpR[i1], b = tmpI[i1], c = twiddles[t], s = twiddles[t + 1]
        const r1 = a * c + b * s, m1 = b * c - a * s
        a = tmpR[i2]; b = tmpI[i2]; c = twiddles[t + 2]; s = twiddles[t + 3]
        const r2 = a * c + b * s, m2 = b * c - a * s
        a = tmpR[i3]; b = tmpI[i3]; c = twiddles[t + 4]; s = twiddles[t + 5]
        const r3 = a * c + b * s, m3 = b * c - a * s
        const r0 = tmpR[j], m0 = tmpI[j]
        const t0r = r0 + r2, t0i = m0 + m2
        const t1r = r0 - r2, t1i = m0 - m2
        const t2r = r1 + r3, t2i = m1 + m3
        const t3r = r1 - r3, t3i = m1 - m3
        real[j]  = (t0r + t2r) * rScale; imag[j]  = (t0i + t2i) * iScale
        real[i1] = (t1r + t3i) * rScale; imag[i1] = (t1i - t3r) * iScale
        real[i2] = (t0r - t2r) * rScale; imag[i2] = (t0i - t2i) * iScale
        real[i3] = (t1r - t3i) * rScale; imag[i3] = (t1i + t3r) * iScale
      }
      return
    }

    // Trailing radix-2 pass when log2(size) is odd.
    {
      const r0 = tmpR[0], m0 = tmpI[0], r1 = tmpR[q2], m1 = tmpI[q2]
      real[0]  = (r0 + r1) * rScale; imag[0]  = (m0 + m1) * iScale
      real[q2] = (r0 - r1) * rScale; imag[q2] = (m0 - m1) * iScale
    }
    for (let j = 1, t = twOff; j < q2; j++, t += 2) {
      const i1 = j + q2
      const r0 = tmpR[j],  m0 = tmpI[j]
      const a1 = tmpR[i1], b1 = tmpI[i1]
      const c = twiddles[t], s = twiddles[t + 1]
      const xr = a1 * c + b1 * s, xi = b1 * c - a1 * s
      real[j]  = (r0 + xr) * rScale; imag[j]  = (m0 + xi) * iScale
      real[i1] = (r0 - xr) * rScale; imag[i1] = (m0 - xi) * iScale
    }
  }

  private ensureReal(): FFT {
    if (this.half) return this.half
    const n = this.real.length
    const half = new FFT(n >> 1)
    const quarter = n >> 2
    const realTw = new Float64Array(Math.max(0, quarter - 1) * 2)
    const step = 2 * Math.PI / n
    for (let k = 1, t = 0; k < quarter; k++, t += 2) {
      const a = step * k
      realTw[t] = Math.cos(a)
      realTw[t + 1] = Math.sin(a)
    }
    this.half = half
    this.realTw = realTw
    return half
  }

  // Forward N-point real FFT via packed N/2-point complex transform.
  // Input:  real[0..N-1] holds the N real time-domain samples (imag is ignored).
  // Output: real[0..N/2] and imag[0..N/2] hold bins 0..N/2 of the spectrum
  //         (imag[0] = imag[N/2] = 0). Mirror bins N/2+1..N-1 are not written.
  transformReal() {
    const { real, imag } = this
    const n = real.length
    if (n === 2) {
      const r0 = real[0], r1 = real[1]
      real[0] = r0 + r1; imag[0] = 0
      real[1] = r0 - r1; imag[1] = 0
      return
    }
    const half = this.ensureReal()
    const { real: hr, imag: hi } = half
    const tw = this.realTw!
    const m = n >> 1, quarter = n >> 2
    for (let i = 0; i < m; i++) {
      hr[i] = real[i << 1]
      hi[i] = real[(i << 1) | 1]
    }
    half.transform()

    const z0r = hr[0], z0i = hi[0]
    real[0] = z0r + z0i; imag[0] = 0
    real[m] = z0r - z0i; imag[m] = 0
    real[quarter] = hr[quarter]; imag[quarter] = -hi[quarter]

    for (let k = 1, t = 0; k < quarter; k++, t += 2) {
      const mk = m - k
      const ar = hr[k],  ai = hi[k]
      const br = hr[mk], bi = hi[mk]
      const er = 0.5 * (ar + br), ei = 0.5 * (ai - bi)
      const or = 0.5 * (ai + bi), oi = 0.5 * (br - ar)
      const c = tw[t], s = tw[t + 1]
      const tr = c * or + s * oi
      const ti = c * oi - s * or
      real[k]  = er + tr; imag[k]  = ei + ti
      real[mk] = er - tr; imag[mk] = ti - ei
    }
  }

  // Inverse N-point real FFT via packed N/2-point complex inverse transform.
  // Input:  real[0..N/2] and imag[0..N/2] hold Hermitian-symmetric bins 0..N/2
  //         (imag[0] and imag[N/2] are treated as 0; bins N/2+1..N-1 are ignored).
  // Output: real[0..N-1] holds the N real time-domain samples, divided by N.
  inverseReal() {
    const { real, imag } = this
    const n = real.length
    if (n === 2) {
      const r0 = real[0], r1 = real[1]
      real[0] = 0.5 * (r0 + r1)
      real[1] = 0.5 * (r0 - r1)
      return
    }
    const half = this.ensureReal()
    const { real: hr, imag: hi } = half
    const tw = this.realTw!
    const m = n >> 1, quarter = n >> 2

    const x0 = real[0], xm = real[m]
    hr[0] = 0.5 * (x0 + xm)
    hi[0] = 0.5 * (x0 - xm)
    hr[quarter] = real[quarter]
    hi[quarter] = -imag[quarter]

    for (let k = 1, t = 0; k < quarter; k++, t += 2) {
      const mk = m - k
      const ar = real[k],  ai = imag[k]
      const br = real[mk], bi = imag[mk]
      const er = 0.5 * (ar + br), ei = 0.5 * (ai - bi)
      const dr = 0.5 * (ar - br), di = 0.5 * (ai + bi)
      const c = tw[t], s = tw[t + 1]
      const ur = -s * dr - c * di
      const ui = c * dr - s * di
      hr[k]  = er + ur; hi[k]  = ei + ui
      hr[mk] = er - ur; hi[mk] = ui - ei
    }

    half.transform(true)
    for (let i = 0; i < m; i++) {
      real[i << 1] = hr[i]
      real[(i << 1) | 1] = hi[i]
    }
  }
}
