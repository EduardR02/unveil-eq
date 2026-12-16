// Reusable radix-2 transform. Only the inverse divides by the transform size.
export class FFT {
  readonly real: Float64Array<ArrayBuffer>
  readonly imag: Float64Array<ArrayBuffer>
  private readonly reversed: Uint32Array<ArrayBuffer>
  private readonly cos: Float64Array<ArrayBuffer>
  private readonly sin: Float64Array<ArrayBuffer>

  constructor(size: number) {
    if (size < 2 || (size & (size - 1))) throw new RangeError('FFT size must be a power of two')
    this.real = new Float64Array(size)
    this.imag = new Float64Array(size)
    this.reversed = new Uint32Array(size)
    this.cos = new Float64Array(size / 2)
    this.sin = new Float64Array(size / 2)
    for (let i = 0; i < size; i++) {
      this.reversed[i] = (this.reversed[i >> 1] >> 1) | ((i & 1) * (size / 2))
    }
    for (let i = 0; i < size / 2; i++) {
      const angle = 2 * Math.PI * i / size
      this.cos[i] = Math.cos(angle)
      this.sin[i] = Math.sin(angle)
    }
  }

  transform(inverse = false) {
    const { real, imag, reversed, cos, sin } = this
    const n = real.length
    for (let i = 0; i < n; i++) {
      const j = reversed[i]
      if (j <= i) continue
      const x = real[i], y = imag[i]
      real[i] = real[j]; imag[i] = imag[j]
      real[j] = x; imag[j] = y
    }
    const sign = inverse ? 1 : -1
    for (let half = 1; half < n; half *= 2) {
      const step = n / (2 * half)
      for (let base = 0; base < n; base += 2 * half) {
        for (let i = base, k = 0; i < base + half; i++, k += step) {
          const j = i + half, c = cos[k], s = sign * sin[k]
          const x = real[j] * c - imag[j] * s
          const y = real[j] * s + imag[j] * c
          real[j] = real[i] - x; imag[j] = imag[i] - y
          real[i] += x; imag[i] += y
        }
      }
    }
    if (inverse) {
      for (let i = 0; i < n; i++) { real[i] /= n; imag[i] /= n }
    }
  }
}
