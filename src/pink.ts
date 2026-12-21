import { FFT } from './fft'

const edge = 2 ** (1 / 6)
const q = 1 / (edge - 1 / edge)
// Leave room for the shoulders while still reaching 20 kHz at 48 kHz.
const limit = 1.2
const stride = 32
const cycles = 16384

// A periodic complex envelope around DC lets us synthesize a dense noise
// band without an FFT the size of the oversampled playback table. Random
// phases are repeatable so A/B and the guide compare the same sound.
export function pinkTable() {
  const size = 2 * cycles, mask = size - 1
  const fft = new FFT(size), { real, imag } = fft
  const low = Math.ceil(cycles / limit), high = Math.floor(cycles * limit)
  let seed = 0x37a36b19
  for (let k = low; k <= high; k++) {
    // Two cascaded third-octave bandpasses would divide pink power by
    // (1 + offset²)². Keep the center curvature but omit the fourth-order
    // term to put some of the truncated tails back into the shoulders.
    const r = k / cycles, offset = q * (r - 1 / r)
    // Taper the outer edges symmetrically in log frequency before Nyquist.
    const t = Math.min(1, (limit - Math.max(r, 1 / r)) / 0.015)
    const amplitude = t * t * (3 - 2 * t) / Math.sqrt(k * (1 + 2 * offset * offset))
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    const phase = seed * Math.PI / 0x80000000, i = (k - cycles) & mask
    real[i] = amplitude * Math.cos(phase)
    imag[i] = amplitude * Math.sin(phase)
  }
  // Keep the natural amplitude fluctuations: a constant envelope turns
  // the band into a single tone with random frequency modulation.
  fft.transform(true)

  // Interpolate the slow envelope, then modulate it onto the carrier.
  // 32 samples/cycle keeps Web Audio's linear resampler flat even when
  // scrubbing at a tiny fraction of the table's nominal playback rate.
  const out = new Float32Array(stride * cycles)
  const cos = Float64Array.from({ length: stride }, (_, i) => Math.cos(2 * Math.PI * i / stride))
  const sin = Float64Array.from({ length: stride }, (_, i) => Math.sin(2 * Math.PI * i / stride))
  const half = stride / 2
  let peak = 0
  for (let i = 0; i < size; i++) {
    const a = (i - 1) & mask, b = (i + 1) & mask, c = (i + 2) & mask
    for (let j = 0; j < half; j++) {
      const t = j / half, u = 1 - t, s = t * u * 0.5
      const wa = -u * s, wb = u + (2 - 3 * t) * s, wc = t + (3 * t - 1) * s, wd = -t * s
      const x = wa * real[a] + wb * real[i] + wc * real[b] + wd * real[c]
      const y = wa * imag[a] + wb * imag[i] + wc * imag[b] + wd * imag[c]
      const n = i * half + j, p = n % stride
      const sample = x * cos[p] - y * sin[p]
      out[n] = sample
      peak = Math.max(peak, Math.abs(sample))
    }
  }
  // Even the largest crest gets no more headroom than a sine peak.
  for (let i = 0; i < out.length; i++) out[i] /= peak
  return out
}

// On outputs where the top of the band would cross Nyquist, compress the
// last part of the travel rather than aliasing or parking at a fixed pitch.
export function pinkKnee(rate: number) {
  return rate / limit - Math.min(20000, rate / 2)
}

export function pinkRate(hz: number, rate: number, knee = pinkKnee(rate)) {
  return (hz <= knee ? hz : (hz + knee) / 2) * stride / rate
}
