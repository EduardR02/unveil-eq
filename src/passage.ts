import type { Loop } from './clip'
import { FFT } from './fft'
import { clamp, hz, index, N, OCT } from './grid'
import type { Comparison, Setting } from './loudness'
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

// Both file selections and the rolling tab window need one compact row per frame.
export type PassageBins = (fft: FFT, stereo: boolean, sums: Float64Array, row: number) => void
export function passageBins(rate: number, size: number, hop: number): PassageBins {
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

  return ({ real, imag }, stereo, sums, row) => {
    if (!stereo) {
      for (let i = 1; i < bin.length; i++) {
        const k = row + bin[i]
        const l = 4 * (real[i] * real[i] + imag[i] * imag[i])
        sums[k] += l * lo[i]; sums[k + 1] += l * hi[i]
      }
      return
    }
    for (let i = 1; i < bin.length; i++) {
      const j = size - i, k = row + bin[i]
      const l = (real[i] + real[j]) ** 2 + (imag[i] - imag[j]) ** 2
      sums[k] += l * lo[i]; sums[k + 1] += l * hi[i]
      const r = (real[i] - real[j]) ** 2 + (imag[i] + imag[j]) ** 2
      sums[k + N] += r * lo[i]; sums[k + N + 1] += r * hi[i]
    }
  }
}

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
  const project = passageBins(rate, size, hop)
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
      if (right) imag.fill(0, stop)
    }
    let total = 0
    if (right) {
      for (let p = 1, i = Math.max(0, -start); p <= parts; p++) {
        for (const end = Math.min(stop, p * size / parts); i < end; i++) {
          const j = start + i
          real[i] = left[j] * window[i]
          imag[i] = right[j] * window[i]
          if (energy.length) total += real[i] ** 2 + imag[i] ** 2
        }
        if (energy.length) energy[offset + p] = total
      }
      fft.transform()
    } else {
      for (let p = 1, i = Math.max(0, -start); p <= parts; p++) {
        for (const end = Math.min(stop, p * size / parts); i < end; i++) {
          const sample = left[start + i] * window[i]
          real[i] = sample
          if (energy.length) total += sample * sample
        }
        if (energy.length) energy[offset + p] = total
      }
      fft.transformReal()
    }
    const row = (f + 1) * columns
    sums.copyWithin(row, row - columns, row)
    project(fft, !!right, sums, row)
    for (let i = 0; i < columns; i++) levels[f] += sums[row + i] - sums[row - columns + i]
  }
  return { duration: left.length / rate, step: stride / rate, columns, sums, levels, energy }
}

const reviewSeconds = 6
export const balanceSeconds = 16
const minContrast = 0.1 // dB RMS; skip traces, not a threshold of hearing
export type ReviewSelector = (focus: ArrayLike<number>, midpoint: ArrayLike<number> | Setting, pin?: Loop | null, second?: ArrayLike<number>, seconds?: number) =>
  (Loop & { coverage: number }) | null

// Score the same fixed phrase we'll play. Unlike loudness matching, a review
// can't borrow sound from outside a pin, even when the selection is silent.
export function reviewSelector({ duration, step, columns, sums, levels, energy }: PassageIndex): ReviewSelector {
  const pad = energy.length ? taper / (2 * (1 - taper)) : 0
  const frames = levels.length
  const stride = step * Math.ceil(frames / 256)
  // In sparse mode the step no longer gives the FFT size; bins are at most 4 Hz.
  const binHz = energy.length ? (1 - taper) / step : 4
  const gain = new Float64Array(N)
  let rightGain: Float64Array | undefined

  return (focus, mix, pin, second, seconds = reviewSeconds) => {
    if ((pin ? pin.end - pin.start : duration) < 1) return null
    const midpoint = 'curve' in mix ? mix.curve : mix
    const otherEar = 'curve' in mix ? mix.right : undefined
    let low = Infinity, high = -Infinity, peak = -Infinity
    for (let i = 0; i < N; i++) {
      low = Math.min(low, focus[i])
      high = Math.max(high, focus[i])
      peak = Math.max(peak, midpoint[i], otherEar ? otherEar[i] : -Infinity)
    }
    if (high - low < 2 * minContrast) return null
    // Apply each ear's EQ before pooling. Mono feeds both ears from
    // the same spectrum, so we can pool its gains up front.
    const split = otherEar && columns > N ? (rightGain ??= new Float64Array(N)) : undefined
    for (let i = 0; i < N; i++) {
      gain[i] = 10 ** ((midpoint[i] - peak) / 10)
      if (otherEar) {
        const other = 10 ** ((otherEar[i] - peak) / 10)
        if (split) split[i] = other
        else gain[i] = (gain[i] + other) / 2
      }
    }

    // Bound the search on long tracks, always including both ends.
    const tail = Math.max(0, duration - seconds)
    const windows = pin ? 0 : Math.ceil(tail / stride)
    let best = 0, winner = 0, coverage = 0
    for (let w = 0; w <= windows; w++) {
      const start = pin?.start ?? (w === windows ? tail : w * stride)
      const end = pin?.end ?? (w === windows ? duration : start + seconds)
      // Only whole transforms have a spectrum attributable to the selection.
      const first = start ? Math.ceil(start / step + pad) : 0
      const last = end < duration ? Math.floor(end / step - pad) : frames
      const count = last - first
      if (count < 2) continue

      // Reject silence and isolated hits. (sum p)^2 / sum p^2 is the
      // equivalent number of equally loud frames, independent of level.
      let level = 0, squares = 0
      for (let f = first; f < last; f++) {
        level += levels[f]
        squares += levels[f] ** 2
      }
      if (level < count * 1e-8 || level ** 2 < squares * Math.max(0.5 / step, count / 3)) continue

      // Pool K-weighted power across ears and apply the midpoint EQ. The
      // weighted mean endpoint difference is just a gain on this phrase;
      // only the remaining variation in dB can change its tonal balance.
      const from = first * columns, to = last * columns
      let total = 0, sum = 0, sum2 = 0, loudest = 0, bin = 0
      let y = 0, yy = 0, xy = 0
      for (let i = 0; i < N; i++) {
        const l = sums[to + i] - sums[from + i]
        const r = columns > N ? sums[to + N + i] - sums[from + N + i] : 0
        const dry = l + r
        if (dry > loudest) { loudest = dry; bin = i }
        const weight = split ? l * gain[i] + r * split[i] : dry * gain[i]
        const delta = focus[i] - focus[0]
        total += weight
        sum += weight * delta
        sum2 += weight * delta ** 2
        if (second) {
          const other = second[i] - second[0]
          y += weight * other
          yy += weight * other ** 2
          xy += weight * delta * other
        }
      }
      let variance = sum2 / total - (sum / total) ** 2
      if (second) {
        // Small eigenvalue of the two music-weighted, gain-centered changes.
        // Two individually strong but redundant axes aren't two useful controls.
        const other = yy / total - (y / total) ** 2
        const cov = xy / total - (sum / total) * (y / total)
        variance = (variance + other - Math.hypot(variance - other, 2 * cov)) / 2
      }
      if (variance < minContrast ** 2) continue
      // Loud bars outweigh silence in the pooled spectrum, but a long loop
      // still has to play it. Prefer one that sounds for most of its length.
      const rank = seconds > reviewSeconds ? variance * Math.min(1, 1.5 * level ** 2 / (squares * count)) : variance
      if (rank <= best) continue

      // Even one sinusoid spreads across the taper's sidelobes and two
      // log-grid neighbors. Don't score an EQ slope through that one note.
      const pitch = hz(bin)
      const left = Math.max(0, Math.floor(index(Math.max(20, pitch - 6 * binHz))) - 1)
      const right = Math.min(N - 1, Math.ceil(index(pitch + 6 * binHz)) + 1)
      let note = 0
      for (let i = left; i <= right; i++) {
        note += sums[to + i] - sums[from + i]
        if (columns > N) note += sums[to + N + i] - sums[from + N + i]
      }
      if (note > 0.995 * level) continue

      best = rank
      winner = start
      coverage = Math.sqrt(variance)
    }
    if (!best) return null
    return { start: winner, end: pin?.end ?? Math.min(duration, winner + seconds), coverage }
  }
}

// Stay on a familiar passage unless another tells us clearly more.
const keepSupport = 0.8

// The current line can be clipped by the preference bounds and upper
// frequency limit. Score its rendered half-span, not its nominal travel.
// Other lines are prospective: choose a passage for each of them the same
// way, unless the listener has pinned one for all comparisons.
export function balanceSelector(review: ReviewSelector, focus: ArrayLike<number>,
  { center, a, b }: Pick<Comparison, 'center' | 'a' | 'b'>, pin: Loop | null, duration: number, fallback: () => Loop, previous?: Loop) {
  type Passage = { loop: Loop; support: number }
  // Score everything the loop plays, not only its most revealing part.
  function score(change: ArrayLike<number>, loop: Loop | null): Passage | undefined {
    const phrase = review(change, center, loop, undefined, balanceSeconds)
    if (!phrase) return loop ? { loop, support: 0 } : undefined
    // Soft saturation at half a dB RMS from center, not an audibility cutoff.
    const variance = phrase.coverage ** 2
    return { loop: loop ?? { start: phrase.start, end: phrase.end }, support: variance / (variance + 0.5 ** 2) }
  }
  function choose(change: ArrayLike<number>, previous?: Loop): Passage | undefined {
    if (pin) return score(change, pin)
    const best = score(change, null)
    const enough = keepSupport * (best?.support ?? 0)
    const kept = previous && score(change, previous)
    if (kept?.support && kept.support >= enough) return kept
    // A long loop can average out a short, revealing phrase. Include that
    // phrase if the loop around it is about as good as any.
    const phrase = review(change, center)
    if (!phrase) return best ?? kept
    if (best && best.loop.start <= phrase.start && best.loop.end >= phrase.end) return best
    const start = clamp((phrase.start + phrase.end - balanceSeconds) / 2, 0, Math.max(0, duration - balanceSeconds))
    const around = score(change, { start, end: Math.min(duration, start + balanceSeconds) })!
    return around.support >= enough ? around : best
  }
  const current = choose(a.curve.map((db, i) => (b.curve[i] - db) / 2), previous)
  const loop = current?.loop ?? fallback()
  // The audition always uses the rendered endpoints on this loop. Only
  // ranking future questions supplies a candidate direction.
  function support(direction?: number[]) {
    const same = !direction || direction === focus || direction.every((db, i) => db === focus[i])
    return (same ? current : choose(direction, loop))?.support ?? 0
  }
  return { loop, support }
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
