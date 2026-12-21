import { FFT } from './fft'

const edge = 2 ** (1 / 6)
const stride = 32
const cycles = 16384

// A periodic complex envelope around DC lets us synthesize a dense noise
// band without an FFT the size of the oversampled playback table. Random
// phases are repeatable so A/B and the guide compare the same sound.
export function pinkTable() {
  const size = 2 * cycles, mask = size - 1
  const fft = new FFT(size), { real, imag } = fft
  const low = Math.ceil(cycles / edge), high = Math.floor(cycles * edge)
  let seed = 0x37a36b19
  for (let k = low; k <= high; k++) {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    const phase = seed * Math.PI / 0x80000000, i = (k - cycles) & mask
    real[i] = Math.cos(phase)
    imag[i] = Math.sin(phase)
  }

  // Reduce random swells that would sound like EQ errors, especially in
  // the bass. Alternate a unit envelope with exact 1/f power and zero
  // out-of-band bins. Finish in the frequency domain, never clip the PCM.
  for (let pass = 0; pass <= 6; pass++) {
    if (pass) {
      for (let i = 0; i < size; i++) {
        const scale = 1 / Math.sqrt(real[i] * real[i] + imag[i] * imag[i])
        real[i] *= scale
        imag[i] *= scale
      }
      fft.transform()
      real.fill(0, high - cycles + 1, size + low - cycles)
      imag.fill(0, high - cycles + 1, size + low - cycles)
    }
    for (let k = low; k <= high; k++) {
      const i = (k - cycles) & mask
      const scale = 1 / Math.sqrt(k * (real[i] * real[i] + imag[i] * imag[i]))
      real[i] *= scale
      imag[i] *= scale
    }
    fft.transform(true)
  }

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
  return rate / edge - Math.min(20000, rate / 2)
}

export function pinkRate(hz: number, rate: number, knee = pinkKnee(rate)) {
  return (hz <= knee ? hz : (hz + knee) / 2) * stride / rate
}
