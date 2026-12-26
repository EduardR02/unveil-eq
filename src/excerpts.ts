import { FFT } from './fft'
import { clamp, hz, N } from './grid'

export const passageSeconds = 12

export type WaveLevels = {
  peaks: Float32Array<ArrayBuffer>; rms: Float32Array<ArrayBuffer>
  rawPeak: number
}

function waveform(channels: Float32Array[]): WaveLevels {
  // Two bins per CSS pixel at full width. Keep the attack and the body of
  // each sound separate, even when a limiter has flattened the peaks.
  const length = channels[0].length, bins = Math.min(length, 2240)
  const peaks = new Float32Array(bins), rms = new Float32Array(bins)
  let start = 0, rawPeak = 0
  for (let b = 0; b < bins; b++) {
    const end = Math.floor((b + 1) * length / bins)
    let peak = 0, power = 0
    for (let c = 0; c < channels.length; c++) {
      const data = channels[c]
      for (let i = start; i < end; i++) {
        const sample = data[i]
        peak = Math.max(peak, Math.abs(sample))
        power += sample * sample
      }
      // The spectrum uses only L/R, before display clamping.
      if (c < 2) rawPeak = Math.max(rawPeak, peak)
    }
    peaks[b] = Math.min(1, peak)
    rms[b] = Math.min(1, Math.sqrt(power / ((end - start) * channels.length)))
    start = end
  }
  return { peaks, rms, rawPeak }
}

export type Analysis = {
  wave: WaveLevels
  coverage?: {
    powers: Float32Array<ArrayBuffer>; grid: Uint8Array<ArrayBuffer>
    audible: number; count: number; frames: number; span: number; last: number
  }
}

export function analyze(sampleRate: number, channels: Float32Array[]): Analysis {
  const length = channels[0].length
  const wave = waveform(channels)
  const last = length / sampleRate - passageSeconds
  if (last <= 0) return { wave }

  // ~90 ms snapshots, staggered to avoid repeatedly hitting the same beat.
  // Thin them out on long recordings, keeping at least six per excerpt.
  const span = clamp(Math.floor(2400 * passageSeconds * sampleRate / length), 6, 36)
  const hop = passageSeconds * sampleRate / span
  const frames = Math.ceil(length / hop)
  const size = 2 ** Math.round(Math.log2(sampleRate / 11))
  const fft = new FFT(size)
  const { real, imag } = fft
  const window = Float32Array.from({ length: size }, (_, i) => 0.5 - 0.5 * Math.cos(2 * Math.PI * i / size))
  const top = Math.min(size / 2 - 1, Math.round(hz(N - 1) * size / sampleRate))
  // Linear resolution in the sub-bass, approaching 1/8 octave above it.
  const bands = Uint8Array.from({ length: top + 1 }, (_, i) => Math.floor(8 * Math.log2(1 + i / 12)))
  const count = bands[top] + 1
  const grid = new Uint8Array(N)
  let audible = 0
  while (audible < N && hz(audible) < sampleRate / 2) {
    grid[audible] = bands[clamp(Math.round(hz(audible) * size / sampleRate), 1, top)]
    audible++
  }
  const powers = new Float32Array(frames * count)
  const levels = new Float64Array(frames)
  let mean = 0
  for (let f = 0; f < frames; f++) {
    const center = (f + 0.25 + 0.5 * (f * 0.618034 % 1)) * hop
    const start = clamp(Math.round(center - size / 2), 0, length - size)
    const offset = f * count
    for (let c = 0; c < channels.length; c += 2) {
      // A stereo pair shares one complex FFT. Summing powers at +k and -k
      // cancels the cross terms, preserving out-of-phase and hard-panned music.
      const left = channels[c], right = channels[c + 1]
      if (right) {
        for (let i = 0; i < size; i++) {
          real[i] = left[start + i] * window[i]
          imag[i] = right[start + i] * window[i]
        }
        fft.transform()
        for (let i = 1; i <= top; i++) {
          const j = size - i
          powers[offset + bands[i]] += real[i] ** 2 + imag[i] ** 2 + real[j] ** 2 + imag[j] ** 2
        }
      } else {
        for (let i = 0; i < size; i++) real[i] = left[start + i] * window[i]
        fft.transformReal()
        for (let i = 1; i <= top; i++) {
          powers[offset + bands[i]] += 2 * (real[i] * real[i] + imag[i] * imag[i])
        }
      }
    }
    for (let b = 0; b < count; b++) levels[f] += powers[offset + b]
    mean += levels[f] / frames
  }

  // Log compression rewards sustained coverage over isolated hits. A track-
  // relative floor stops quiet gaps from scoring like full-volume passages.
  // Replace snapshots with rolling coverage so best() never needs the PCM.
  const sums = new Float64Array(count)
  for (let f = 0; f < frames; f++) {
    const scale = 1000 / (levels[f] + 0.2 * mean + 1e-20)
    for (let b = 0; b < count; b++) {
      const i = f * count + b
      powers[i] = Math.log1p(powers[i] * scale)
      sums[b] += powers[i]
      if (f >= span - 1) {
        const first = i - (span - 1) * count
        const total = sums[b]
        sums[b] -= powers[first]
        powers[first] = total
      }
    }
  }

  return { wave, coverage: { powers, grid, audible, count, frames, span, last } }
}

// Reuse the worker's scoring grid across changes of focus without the PCM.
export function clipSelector({ coverage }: Analysis) {
  if (!coverage) return (_direction: ArrayLike<number>) => 0
  const { powers, grid, audible, count, frames, span, last } = coverage
  const weights = new Float64Array(count)
  return (direction: ArrayLike<number>) => {
    weights.fill(0)
    let total = 0
    for (let i = 0; i < Math.min(direction.length, audible); i++) {
      const weight = direction[i] ** 2
      weights[grid[i]] += weight
      total += weight
    }
    // Keep a little broadband context, or use coverage alone for flat EQ.
    const context = (total ? 0.1 * total : 1) / count
    for (let b = 0; b < count; b++) weights[b] += context
    let winner = 0, high = 0
    for (let f = 0; f <= frames - span; f++) {
      let score = 0
      for (let b = 0; b < count; b++) score += weights[b] * powers[f * count + b]
      if (score > high) {
        winner = f
        high = score
      }
    }
    return Math.min(last, winner * passageSeconds / span)
  }
}
