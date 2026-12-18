import type { Loop } from './clip'
import { FFT } from './fft'
import { clamp, index, N, OCT } from './grid'
import { kWeight, type LoopPower } from './playback-dsp'

export type PassageIndex = {
  duration: number
  step: number
  columns: number
  sums: Float64Array<ArrayBuffer>
  levels: Float64Array<ArrayBuffer>
  energy: Float64Array<ArrayBuffer>
}

// A little time detail within a transform lets us apportion a boundary
// frame by the sound inside the cut, not the length of the overlap alone.
const parts = 128
const taper = 1 / 8

export function buildPassages(rate: number, left: Float32Array, right?: Float32Array): PassageIndex {
  const size = 2 ** Math.ceil(Math.log2(rate / 4))
  const overlap = size * taper, hop = size - overlap
  const full = Math.ceil((left.length + overlap / 2) / hop)
  // Bound both the prefix table (~30 MiB stereo) and transform work. On
  // long recordings, sample once per stratum rather than losing the tail.
  const frames = Math.min(full, 2048, 2 ** 25 / size)
  const stride = frames === full ? hop : left.length / frames
  const columns = right ? 2 * N : N
  // Use doubles here too: a quiet verse may follow minutes of loud music.
  const sums = new Float64Array((frames + 1) * columns)
  const levels = new Float64Array(frames)
  const energy = new Float64Array(frames === full ? frames * (parts + 1) : 0)
  const fft = new FFT(size), { real, imag } = fft
  const window = new Float64Array(size).fill(1)
  for (let i = 0; i < overlap; i++) window[size - i - 1] = Math.sin(Math.PI / 2 * (i + 0.5) / overlap)

  // Project each linear FFT bin onto its two log-grid neighbors. Pack L+iR
  // as in measureSpectrum; the scale includes the half-power per ear and
  // counts Nyquist once. DC has zero K weight.
  const weight = kWeight(rate)
  const bin = new Uint16Array(size / 2 + 1)
  const lo = new Float64Array(bin.length), hi = new Float64Array(bin.length)
  for (let i = 1; i < bin.length; i++) {
    const hz = i * rate / size
    const pos = clamp(index(hz), 0, N - 1)
    bin[i] = Math.min(N - 2, Math.floor(pos))
    const scale = weight(hz) / (size * hop * (i === size / 2 ? 8 : 4))
    hi[i] = scale * (pos - bin[i])
    lo[i] = scale - hi[i]
  }

  for (let f = 0; f < frames; f++) {
    // Power-complementary overlaps in full coverage mode. Stagger sparse
    // snapshots so a regularly repeating beat can't always fall in the gaps.
    // The opening has no preceding frame to supply the other half of
    // the fade. Install the leading taper only after the first transform.
    if (f === 1) for (let i = 0; i < overlap; i++) window[i] = window[size - i - 1]
    let start = f * hop - overlap / 2
    if (frames < full) {
      const shift = (f * 0.618034 % 1 - 0.5) * (stride - hop)
      start = f === frames - 1 ? left.length - size : Math.max(0, Math.round((f + 0.5) * stride - size / 2 + shift))
      if (f === frames - 1) window.fill(1, size - overlap)
    }
    const offset = f * (parts + 1), stop = Math.min(size, left.length - start)
    if (stop < size) {
      real.fill(0, stop)
      imag.fill(0, stop)
    }
    let total = 0
    for (let p = 1, i = Math.max(0, -start); p <= parts; p++) {
      for (const end = Math.min(stop, p * size / parts); i < end; i++) {
        const j = start + i
        real[i] = left[j] * window[i]
        imag[i] = right ? right[j] * window[i] : 0
        if (energy.length) total += real[i] ** 2 + imag[i] ** 2
      }
      if (energy.length) energy[offset + p] = total
    }
    fft.transform()
    const row = (f + 1) * columns
    sums.copyWithin(row, row - columns, row)
    for (let i = 1; i < bin.length; i++) {
      const j = size - i, k = row + bin[i]
      const l = (real[i] + real[j]) ** 2 + (imag[i] - imag[j]) ** 2
      sums[k] += l * lo[i]; sums[k + 1] += l * hi[i]
      if (right) {
        const r = (real[i] - real[j]) ** 2 + (imag[i] + imag[j]) ** 2
        sums[k + N] += r * lo[i]; sums[k + N + 1] += r * hi[i]
      }
    }
    for (let i = 0; i < columns; i++) levels[f] += sums[row + i] - sums[row - columns + i]
  }
  return { duration: left.length / rate, step: stride / rate, columns, sums, levels, energy }
}

const reviewSeconds = 6
export type ReviewSelector = (focus: ArrayLike<number>, pin?: Loop | null) => (Loop & { coverage: number }) | null

// Score the same fixed phrase we'll play. Unlike loudness matching, a review
// can't borrow sound from outside a pin, even when the selection is silent.
export function reviewSelector({ duration, step, columns, sums, levels, energy }: PassageIndex): ReviewSelector {
  const pad = energy.length ? taper / (2 * (1 - taper)) : 0
  const frames = levels.length
  const span = duration <= reviewSeconds ? frames : Math.max(1, Math.floor(reviewSeconds / step - 2 * pad))
  const floor = 0.1 * levels.reduce((sum, level) => sum + level, 0) / frames
  const scores = new Float64Array(span)
  const bins = new Uint16Array(N), weights = new Float64Array(N)
  return (focus, pin) => {
    const start = pin?.start ?? 0, end = pin?.end ?? duration
    // Only whole transforms have a spectrum attributable to the selection.
    const first = start ? Math.ceil(start / step + pad) : 0
    const last = end < duration ? Math.floor(end / step - pad) : frames
    if (end - start < 1 || last <= first) return null

    // Ignore common gain and the low, broad skirts of a local change. The
    // caller ranks its size separately; here only relative shape matters.
    const n = Math.min(focus.length, N)
    let mean = 0, peak = 0
    for (let i = 0; i < n; i++) mean += focus[i] / n
    for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(focus[i] - mean))
    if (peak < 1e-6) return null
    let count = 0
    for (let i = 0; i < n; i++) {
      const weight = ((focus[i] - mean) / peak) ** 2
      if (weight < 0.1) continue
      bins[count] = i
      weights[count++] = weight
    }

    // Log compression rewards sustained energy over isolated attacks. Gate
    // near-silence absolutely and quieter sections relative to the song.
    let sum = 0, high = 0, winner = 0
    for (let f = first; f < last; f++) {
      const row = f * columns
      let affected = 0
      if (levels[f] > 1e-8) {
        for (let k = 0; k < count; k++) {
          const i = row + bins[k]
          let power = sums[i + columns] - sums[i]
          if (columns > N) power += sums[i + N + columns] - sums[i + N]
          affected += weights[k] * power
        }
      }
      const score = affected ? Math.log1p(1000 * affected / (levels[f] + floor)) : 0
      sum += score
      if (pin) continue
      if (f >= span) sum -= scores[f % span]
      scores[f % span] = score
      if (f >= span - 1 && sum > high) { high = sum; winner = f - span + 1 }
    }
    const coverage = (pin ? sum / (last - first) : high / span) / Math.log1p(1000)
    if (coverage < 0.08) return null
    if (pin) return { start, end, coverage }
    const from = clamp((winner - pad) * step, 0, Math.max(0, duration - reviewSeconds))
    return { start: from, end: Math.min(duration, from + reviewSeconds), coverage }
  }
}

// Coordinates in rows. A single prefix difference covers the interior;
// only the two cuts (at most two overlapping windows each) need weighting.
function range({ columns, sums, energy, duration, step }: PassageIndex, from: number, to: number, power: Float64Array) {
  if (from === to) return 0
  const start = from / step, end = to / step
  const pad = energy.length ? taper / (2 * (1 - taper)) : 0
  const last = Math.min(sums.length / columns - 1, Math.ceil(end + pad))
  for (let f = Math.max(0, Math.floor(start - pad)); f < last;) {
    let next = Math.floor(end - pad), fraction = 1
    if (f - pad < start || next <= f) {
      next = f + 1
      const a = Math.max(0, start - f + pad), b = Math.min(1 + 2 * pad, end - f + pad)
      fraction = b - a
      if (energy.length) {
        const base = f * (parts + 1), total = energy[base + parts]
        const scale = parts / (1 + 2 * pad)
        // Round inward: even 1 ms of a loud attack outside a quiet loop
        // can outweigh the whole loop. At a file edge the padding is zero.
        const first = from === 0 ? base : base + Math.ceil(a * scale)
        const limit = to === duration ? base + parts : base + Math.floor(b * scale)
        const share = total && limit > first ? (energy[limit] - energy[first]) / total : 0
        // If virtually all the sound fell outside the selection, the
        // frame's spectral shape isn't representative of what was kept.
        fraction = share ? share * Math.min(1, 4 * share / fraction) : 0
      }
    }
    const begin = f * columns, finish = next * columns
    for (let i = 0; i < columns; i++) power[i] += fraction * (sums[finish + i] - sums[begin + i])
    f = next
  }
  const scale = 1 / (end - start)
  let reference = 0
  for (let i = 0; i < columns; i++) {
    power[i] *= scale
    reference += power[i]
  }
  return columns === N ? 2 * reference : reference
}

export function passagePower(table: PassageIndex, start: number, end: number): LoopPower {
  const { duration, columns } = table
  start = clamp(start, 0, duration)
  end = clamp(end, start, duration)
  const power = new Float64Array(columns)
  const leftPower = columns === N ? power : power.subarray(0, N)
  const rightPower = columns === N ? power : power.subarray(N)
  const reference = range(table, start, end, power)
  if (!reference) {
    // Silence has no spectral shape. Use the nearest two seconds on
    // either side if available; a completely silent neighborhood stays dry.
    const nearby = range(table, Math.max(0, start - 2), Math.min(duration, end + 2), power)
    return { leftPower, rightPower, reference: nearby }
  }

  // Concentration in one or two octaves is a poor basis for judging an
  // EQ change even when both ears are active. Fade in a little context for
  // those selections, and for cuts shorter than a musical phrase.
  let concentration = 0
  for (let i = 0; i < N;) {
    let octave = 0
    for (const stop = Math.min(N, i + OCT); i < stop; i++) octave += leftPower[i] + rightPower[i]
    concentration += octave ** 2
  }
  const seconds = end - start
  const sparse = clamp(4 * concentration / reference ** 2 - 1, 0, 1)
  const mix = 0.2 * Math.max(0, 1 - seconds / 4) + 0.15 * sparse / (1 + seconds / 4)
  if (mix && (start > 0 || end < duration)) {
    // Blend shapes at the selection's own level. Neither a loud chorus
    // nor a sliver of context at a file edge should swamp a quiet verse.
    const context = new Float64Array(columns)
    let weight = 1
    for (let side = 0; side < 2; side++) {
      const a = side ? end : Math.max(0, start - 2)
      const b = side ? Math.min(duration, end + 2) : start
      if (a === b) continue
      if (side) context.fill(0)
      const nearby = range(table, a, b, context)
      if (!nearby) continue
      const ratio = mix / (1 - mix) * (b - a) / 4
      weight += ratio
      const scale = ratio * reference / nearby
      for (let i = 0; i < columns; i++) power[i] += scale * context[i]
    }
    if (weight > 1) for (let i = 0; i < columns; i++) power[i] /= weight
  }
  return { leftPower, rightPower, reference }
}
