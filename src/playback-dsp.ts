import { FFT } from './fft'
import { at, clamp, hz, index, N, OCT } from './grid'
import type { Curve } from './grid'
import { fraction, pitch } from './sweep-time'
import { pinkKnee, pinkRate } from './pink'

const DB = Math.LN10 / 20
const TAU = 2 * Math.PI
export const sweepFade = 0.01

// Preserve the quiet end through startup. Ease in up to 6 dB of user-selected
// gain above it, without changing gain as a function of frequency or signal.
export function outputGain(value: number) {
  const x = clamp(value, 0, 1)
  if (x <= 0.18) return x
  const t = (x - 0.18) / (1 - 0.18)
  return x * Math.exp(DB * 6 * t * t * (3 - 2 * t))
}

// Keep the same headroom through scrubbing, partial replays and Before/Preview toggles.
export function sweepLevel(curve: Curve, ceilingPeak = 0, right?: Curve) {
  const peak = Math.max(ceilingPeak, commonPeak(curve, right))
  return Math.min(0.055, 0.13 * Math.exp(-DB * peak))
}

export function toneGain(curve: Curve, hz: number, level: number) {
  return level * Math.exp(DB * at(curve, hz))
}

// Resume a live carrier without rendering another attack. A dB ramp between
// grid crossings is exact on a log pass; even on a linear pass each segment
// spans at most 1/96 octave. Keep the final taper, including a drop so close
// to the end that the taper needs to begin before motion resumes.
export function sweepEnvelope(from: number, to: number, seconds: number, linear: boolean, curve: Curve,
  ceilingPeak: number | undefined, point: (time: number, gain: number, fading: boolean, rightGain: number) => void, right?: Curve) {
  const level = sweepLevel(curve, ceilingPeak, right)
  const release = seconds - sweepFade
  function anchor(time: number, frequency: number) {
    const gain = toneGain(curve, frequency, level)
    point(time, gain, false, right ? toneGain(right, frequency, level) : gain)
  }
  anchor(Math.min(0, release), from)
  const direction = from < to ? 1 : -1
  const rawFirst = direction * (Math.floor(direction * index(from)) + 1)
  const first = direction > 0 ? Math.max(0, rawFirst) : Math.min(N - 1, rawFirst)
  const last = direction > 0 ? Math.min(N, index(to)) : Math.max(-1, index(to))
  const taper = () => anchor(release, pitch(from, to, release / seconds, linear))
  let fading = release <= 0
  for (let i = first; direction * (last - i) > 0; i += direction) {
    if (i > 0 && i < N - 1 && curve[i] === curve[i - 1] && curve[i] === curve[i + 1] &&
        (!right || right[i] === right[i - 1] && right[i] === right[i + 1])) continue
    const time = seconds * fraction(from, to, hz(i), linear)
    if (time <= 0 || time >= seconds) continue
    if (!fading && time >= release) {
      taper()
      fading = true
      if (time === release) continue
    }
    const scale = fading ? level * (seconds - time) / sweepFade : level
    const gain = scale * Math.exp(DB * curve[i])
    point(time, gain, fading, right ? scale * Math.exp(DB * right[i]) : gain)
  }
  if (!fading) taper()
  point(seconds, 0, true, 0)
}

type SweepChannel = { out: Float32Array; curve: Curve }

// Integrate pitch over each frame. Only the phase and taper belong to the
// geometry; both channels and every gain edit can use these same samples.
export function renderSweepCarrier(out: Float32Array, rate: number, from: number, to: number, linear: boolean) {
  const n = out.length
  const fade = Math.max(1, Math.min(n / 2, rate * sweepFade))
  let phase = 0
  if (linear) {
    // The frame's mean Hz is its midpoint, but EQ follows the sample at its start.
    const step = (to - from) / n, radians = TAU / rate
    for (let i = 0; i < n; i++) {
      const hz = from + i * step
      const envelope = Math.min(1, i / fade, (n - 1 - i) / fade)
      out[i] = Math.sin(phase) * envelope
      phase += radians * (hz + step / 2)
      if (phase >= TAU) phase -= TAU
    }
    return
  }

  const step = Math.log(to / from) / n, multiplier = Math.exp(step)
  let advance = TAU * from / rate * (step ? Math.expm1(step) / step : 1)
  for (let i = 0; i < n; i++) {
    const envelope = Math.min(1, i / fade, (n - 1 - i) / fade)
    out[i] = Math.sin(phase) * envelope
    phase += advance
    if (phase >= TAU) phase -= TAU
    advance *= multiplier
  }
}

// Within a grid cell a linear-Hz sweep's gain is a power of frequency.
// Expand (1 + x)^p about the middle frame, where x is the fractional Hz
// offset. The 1/96-octave grid bounds |x| < .004. Split steep slopes to
// keep |p*x| <= .06, so the omitted terms total < 1e-9 relative gain.
function linearGains(dry: Float32Array, out: Float32Array, first: number, end: number, from: number,
  step: number, cell: number, db: number, slope: number, level: number) {
  const p = DB * slope * OCT / Math.LN2
  const low = from + (step > 0 ? first : end - 1) * step
  const span = 1 + Math.floor(0.12 * low / Math.abs(p * step))
  const c2 = p * (p - 1) / 2, c3 = c2 * (p - 2) / 3, c4 = c3 * (p - 3) / 4, c5 = c4 * (p - 4) / 5
  for (let i = first; i < end;) {
    const stop = Math.min(i + span, end), mid = (i + stop - 1) / 2
    const frequency = from + mid * step, stride = step / frequency
    const gain = level * Math.exp(DB * (db + slope * (index(frequency) - cell)))
    for (; i < stop; i++) {
      const x = (i - mid) * stride
      out[i] = dry[i] * gain * (1 + x * (p + x * (c2 + x * (c3 + x * (c4 + x * c5)))))
    }
  }
}

function sweepGains(dry: Float32Array, out: Float32Array, curve: Curve, level: number,
  from: number, to: number, linear: boolean) {
  const n = out.length, position = index(from), direction = to >= from ? 1 : -1
  const start = linear ? from : position, step = ((linear ? to : index(to)) - start) / n
  const first = direction > 0 ? Math.floor(position) : Math.ceil(position) - 1
  let i = 0
  for (let cell = clamp(first, -1, N - 1); i < n; cell += direction) {
    const edge = direction > 0 ? cell + 1 : cell
    const end = step && edge >= 0 && edge < N
      ? Math.min(n, Math.ceil(((linear ? hz(edge) : edge) - start) / step)) : n
    if (end <= i) continue
    const db = curve[Math.max(0, cell)], slope = curve[Math.min(N - 1, cell + 1)] - db
    if (linear && slope) {
      linearGains(dry, out, i, end, from, step, cell, db, slope, level)
      i = end
    } else {
      // Constant dB per frame on a log pass. Re-anchor at each crossing
      // rather than accumulating gain or rounding the length of a bin.
      let gain = level * Math.exp(DB * (db + slope * (start + i * step - cell)))
      const ratio = Math.exp(DB * slope * step)
      for (; i < end; i++) {
        out[i] = dry[i] * gain
        gain *= ratio
      }
    }
  }
}

export function renderSweep(out: Float32Array, rate: number, from: number, to: number, curve: Curve,
  ceilingPeak?: number, linear = false, right?: SweepChannel, dry = out) {
  // Uncached passes use the left output as scratch, so write it last.
  if (dry === out) renderSweepCarrier(out, rate, from, to, linear)
  const level = sweepLevel(curve, ceilingPeak, right?.curve)
  if (right) sweepGains(dry, right.out, right.curve, level, from, to, linear)
  sweepGains(dry, out, curve, level, from, to, linear)
}

// Only short reviews need PCM. Keep it dry and mono: the same EQ filters
// this loop and the live carrier, even across a drag-to-loop handoff.
export function renderPink(out: Float32Array, table: Float32Array, rate: number, from: number, to: number, linear = false) {
  const n = out.length, knee = pinkKnee(rate)
  const fade = Math.max(1, Math.min(n / 2, rate * sweepFade))
  const step = (to - from) / n, ratio = linear ? 1 : (to / from) ** (1 / n)
  let phase = 0, hz = from
  for (let i = 0; i < n; i++) {
    const j = phase | 0, next = j + 1 === table.length ? 0 : j + 1
    const sample = table[j] + (phase - j) * (table[next] - table[j])
    const envelope = Math.min(1, i / fade, (n - 1 - i) / fade)
    out[i] = sample * envelope
    const end = linear ? hz + step : hz * ratio
    phase += pinkRate((hz + end) / 2, rate, knee)
    if (phase >= table.length) phase -= table.length
    hz = end
  }
}

// Keep the full period and the original sample positions. Crossfade the cut
// using adjacent audio where available, or dip briefly to zero on a whole file.
export function spliceLoop(source: Float32Array, first: number, out: Float32Array, rate: number) {
  const n = out.length, last = first + n
  out.set(source.subarray(first, last))
  const edge = Math.min(Math.floor(n / 2), Math.round(rate * 0.008))
  for (let i = 0; i < edge; i++) {
    const t = 0.5 + 0.5 * Math.cos(Math.PI * i / edge)
    if (first >= edge) out[n - 1 - i] += t * (source[first - 1 - i] - out[n - 1 - i])
    else if (last + edge <= source.length) out[i] += t * (source[last + i] - out[i])
    else { out[i] *= 1 - t; out[n - 1 - i] *= 1 - t }
  }
}

// A 16th-order Butterworth at each edge. Web Audio's high/low-pass Q uses
// dB, not the linear Q used by a peaking filter. Put the best-damped poles
// first so that later resonant sections see an already attenuated signal.
const pairs = 8
export const soloSections = Array.from({ length: 2 * pairs }, (_, i) => ({
  type: i % 2 ? 'lowpass' as const : 'highpass' as const,
  edge: i % 2 ? 'highHz' as const : 'lowHz' as const,
  qDb: -20 * Math.log10(2 * Math.cos(Math.PI * (2 * (i >> 1) + 1) / (4 * pairs))),
}))

// Squared response of the two digital BS.1770 K-weighting stages. Evaluate
// on the warped frequency axis so the shelf also tracks non-48 kHz devices.
export function kWeight(rate: number) {
  const shelf = Math.tan(Math.PI * 1681.974450955533 / rate)
  const high = 10 ** (3.999843853973347 / 20), mid = high ** 0.4996667741545416
  const shelfQ = 0.7071752369554196
  const cut = Math.tan(Math.PI * 38.13547087602444 / rate), cutQ = 0.5003270373238773
  // The RLB high-pass has numerator [1, -2, 1], not unity at Nyquist.
  const norm = 1 + cut / cutQ + cut * cut
  return (hz: number) => {
    const w = Math.tan(Math.PI * hz / rate)
    const s = (w / shelf) ** 2, c = (w / cut) ** 2
    const boost = ((1 - high * s) ** 2 + s * (mid / shelfQ) ** 2) / ((1 - s) ** 2 + s / shelfQ ** 2)
    return boost * (norm * c) ** 2 / ((1 - c) ** 2 + c / cutQ ** 2)
  }
}

// Both store K-weighted channel powers whose sum is the dry reference.
export type LoopPower = {
  leftPower: Float64Array<ArrayBuffer>; rightPower: Float64Array<ArrayBuffer>
  reference: number
}

// A loop uses the EQ grid directly; a spectrum uses uniformly spaced FFT bins.
// The highest sample is only known for a file.
export type Spectrum = LoopPower & { binHz: number; peak?: number }

export function measureSpectrum(rate: number, sourceRate: number, left: Float32Array, right?: Float32Array, peak?: number): Spectrum {
  const size = 2 ** Math.ceil(Math.log2(rate / 3))
  const binHz = rate / size
  const fft = new FFT(size)
  const leftPower = new Float64Array(size / 2 + 1)
  const rightPower = right ? new Float64Array(leftPower.length) : leftPower
  const { real, imag } = fft
  const binScale = sourceRate / rate
  // Cover short recordings in full, with constant summed power through
  // the overlaps. A flat middle halves the transforms vs. a full sine window.
  const full = Math.ceil(left.length / (size * 0.875))
  const frames = Math.min(96, full)
  const overlap = Math.min(size / 2, Math.round(size - left.length / full))
  const window = new Float64Array(size).fill(1)
  for (let i = 0; i < overlap; i++) {
    window[i] = window[size - 1 - i] = Math.sin(Math.PI / 2 * (i + 0.5) / overlap)
  }
  // Pack L + iR into one transform. Recover each channel from conjugate
  // bin pairs before squaring, so unrelated L/R spectra stay independent.
  for (let frame = 0; frame < frames; frame++) {
    // Keep overlapping windows on short tracks. On long ones, stagger
    // snapshots within their strata to avoid locking onto a repeated beat.
    let j = frames === full ? Math.floor(frame * left.length / frames)
      : clamp(Math.floor((frame + frame * 0.618034 % 1) * left.length / frames) - size / 2, 0, left.length - size)
    if (right) {
      for (let i = 0; i < size; i++) {
        real[i] = left[j] * window[i]
        imag[i] = right[j] * window[i]
        if (++j === left.length) j = 0
      }
      fft.transform()
      for (let i = 0; i <= size / 2; i++) {
        const bin = Math.round(i * binScale)
        if (bin >= leftPower.length) break
        const mirror = i ? size - i : 0
        // Half-amplitude sums/differences, counting DC and Nyquist only once.
        const factor = i === mirror ? 0.25 : 0.5
        leftPower[bin] += factor * ((real[i] + real[mirror]) ** 2 + (imag[i] - imag[mirror]) ** 2)
        rightPower[bin] += factor * ((real[i] - real[mirror]) ** 2 + (imag[i] + imag[mirror]) ** 2)
      }
    } else {
      for (let i = 0; i < size; i++) {
        real[i] = left[j] * window[i]
        if (++j === left.length) j = 0
      }
      fft.transformReal()
      for (let i = 0; i <= size / 2; i++) {
        const bin = Math.round(i * binScale)
        if (bin >= leftPower.length) break
        const factor = i === 0 || i === size / 2 ? 1 : 2
        leftPower[bin] += factor * (real[i] * real[i] + imag[i] * imag[i])
      }
    }
  }
  // Average the two ears. Mono shares one spectrum but plays on both sides.
  const weight = kWeight(rate)
  const scale = 0.5 / (frames * size * (size - overlap))
  let reference = 0
  for (let i = 0; i < leftPower.length; i++) {
    const factor = scale * weight(i * binHz)
    leftPower[i] *= factor
    if (right) rightPower[i] *= factor
    reference += leftPower[i] + rightPower[i]
  }
  // Standalone measurements don't have the waveform's full-sample peak.
  if (peak === undefined) {
    peak = 0
    for (let i = 0; i < left.length; i++) peak = Math.max(peak, Math.abs(left[i]))
    if (right) for (let i = 0; i < right.length; i++) peak = Math.max(peak, Math.abs(right[i]))
  }
  return { leftPower, rightPower, reference, binHz, peak }
}

export const maxMusicTrimDb = 24

// Remove only common preamp. Independent peaks or trims would undo intentional
// differences between channels, including on mono material heard in both ears.
export function commonPeak(curve: Curve, right?: Curve) {
  let peak = -Infinity
  for (let i = 0; i < curve.length; i++) peak = Math.max(peak, curve[i])
  if (right) for (let i = 0; i < right.length; i++) peak = Math.max(peak, right[i])
  return peak
}

// Only the FFT spacing and length determine these fractional EQ indices.
// Share one output grid across songs, both channels and standalone rematches.
let lastGrid: { binHz: number; positions: Float64Array } | undefined

function spectrumGrid(binHz: number, length: number) {
  if (lastGrid?.binHz === binHz && lastGrid.positions.length === length) return lastGrid.positions
  const positions = new Float64Array(length)
  for (let i = 0; i < positions.length; i++) positions[i] = clamp(index(i * binHz), 0, N - 1)
  lastGrid = { binHz, positions }
  return positions
}

function logGain(curve: Curve, i: number, grid: Float64Array | undefined, peak: number) {
  if (!grid) return DB * (curve[i] - peak)
  const p = grid[i], j = Math.floor(p)
  const db = curve[j] + (p - j) * (curve[Math.min(j + 1, N - 1)] - curve[j])
  return DB * (db - peak)
}

// With matching FFT bins the log gains are already in the transform buffers.
function trimForPeak(power: Spectrum | LoopPower, curve: Curve, right: Curve | undefined, peak: number, rendered?: FFT) {
  const { leftPower, rightPower, reference } = power
  if (!reference) return 0
  const grid = !rendered && 'binHz' in power ? spectrumGrid(power.binHz, leftPower.length) : undefined
  let equalized = 0
  for (let i = 0; i < leftPower.length; i++) {
    const l = rendered ? rendered.real[i] : logGain(curve, i, grid, peak)
    if (right) {
      const r = rendered ? rendered.imag[i] : logGain(right, i, grid, peak)
      equalized += leftPower[i] * Math.exp(2 * l) + rightPower[i] * Math.exp(2 * r)
    } else {
      equalized += (leftPower[i] + rightPower[i]) * Math.exp(2 * l)
    }
  }
  return clamp(10 * Math.log10(reference / equalized), 0, maxMusicTrimDb)
}

// Gain above the peak-normalized EQ, excluding the fixed song master.
export function musicTrimDb(power: Spectrum | LoopPower, curve: Curve, right?: Curve) {
  return trimForPeak(power, curve, right, commonPeak(curve, right))
}

// A causal cepstrum keeps the carrier aligned to the playback clock instead
// of delaying it by half a linear-phase kernel. Input is log magnitude.
function minimumPhase(fft: FFT, out: Float32Array, scale: number) {
  const { real, imag } = fft, half = real.length / 2
  imag.fill(0, 0, half + 1)
  fft.inverseReal()
  for (let i = 1; i < half; i++) real[i] *= 2
  real.fill(0, half + 1)
  fft.transformReal()
  for (let i = 0; i <= half; i++) {
    const gain = scale * Math.exp(real[i])
    const phase = imag[i]
    real[i] = gain * Math.cos(phase)
    imag[i] = gain * Math.sin(phase)
  }
  fft.inverseReal()
  out.set(real)
}

// Filter the frequencies in the noise, not the cursor. No music matching:
// the same sweep level preserves stereo balance and Before/Preview headroom.
export class PinkFilter {
  readonly size: number
  // Set up for the first impulse made here. A worker usually makes them.
  private fft?: FFT
  private grid?: Float64Array

  constructor(readonly rate: number) {
    this.size = 2 ** Math.ceil(Math.log2(rate / 1.5))
  }

  impulse(curve: Curve, out: Float32Array, ceilingPeak = 0, right?: SweepChannel) {
    const level = sweepLevel(curve, ceilingPeak, right?.curve)
    this.channel(curve, out, level)
    if (right) this.channel(right.curve, right.out, level)
  }

  private channel(curve: Curve, out: Float32Array, level: number) {
    const fft = this.fft ??= new FFT(this.size)
    const grid = this.grid ??= spectrumGrid(this.rate / this.size, this.size / 2 + 1)
    for (let i = 0; i < grid.length; i++) fft.real[i] = logGain(curve, i, grid, 0)
    minimumPhase(fft, out, level)
  }
}

export class MusicFilter {
  readonly size: number
  private readonly fft: FFT
  private readonly master: number
  readonly peak: number // Of the song as it plays without EQ. Assume the worst of a tab.

  constructor(readonly power: Spectrum) {
    this.size = (power.leftPower.length - 1) * 2
    this.fft = new FFT(this.size)
    this.master = Math.min(0.5, 0.06 / Math.sqrt(power.reference))
    this.peak = this.master * (power.peak ?? 1)
  }

  // Real cepstrum -> causal cepstrum -> minimum-phase impulse. This avoids
  // delaying the music by half a long linear-phase kernel on every adjustment.
  // With matching off, leave the peak-normalized impulse at unity trim.
  impulse(curve: Curve, out: Float32Array, right?: { curve: Curve; out: Float32Array },
    passage: Spectrum | LoopPower | null = this.power) {
    const { fft, size } = this
    const { binHz } = this.power
    const { real, imag } = fft
    const half = size / 2
    const peak = commonPeak(curve, right?.curve)
    const grid = spectrumGrid(binHz, half + 1)
    const rendered = passage && 'binHz' in passage && passage.binHz === binHz ? fft : undefined
    if (!right) {
      for (let i = 0; i <= half; i++) real[i] = logGain(curve, i, grid, peak)
      const trim = passage ? trimForPeak(passage, curve, undefined, peak, rendered) : 0
      minimumPhase(fft, out, this.master * Math.exp(DB * trim))
      return trim
    }

    for (let i = 0; i <= half; i++) {
      const mirror = i ? size - i : 0
      real[i] = real[mirror] = logGain(curve, i, grid, peak)
      imag[i] = imag[mirror] = logGain(right.curve, i, grid, peak)
    }
    const trim = passage ? trimForPeak(passage, curve, right.curve, peak, rendered) : 0

    // Both log spectra are real and even, so their two real cepstra can
    // share one complex transform through the entire linear part.
    fft.transform(true)
    for (let i = 1; i < half; i++) {
      real[i] *= 2
      imag[i] *= 2
    }
    real.fill(0, half + 1)
    imag.fill(0, half + 1)
    fft.transform()
    this.exponentiate(this.master * Math.exp(DB * trim))
    fft.transform(true)
    out.set(real)
    right.out.set(imag)
    return trim
  }

  private exponentiate(scale: number) {
    const { real, imag } = this.fft
    for (let i = 0; i <= this.size / 2; i++) {
      const j = i ? this.size - i : 0
      // Unpack the complex log responses before the nonlinear exponential,
      // then repack H_L + i H_R using conjugate symmetry at the mirror bin.
      const gain = scale * Math.exp((real[i] + real[j]) / 2)
      const phase = (imag[i] - imag[j]) / 2
      const x = gain * Math.cos(phase), y = gain * Math.sin(phase)
      const rGain = scale * Math.exp((imag[i] + imag[j]) / 2)
      const rPhase = (real[j] - real[i]) / 2
      const rx = rGain * Math.cos(rPhase)
      const ry = rGain * Math.sin(rPhase)
      real[i] = x - ry; imag[i] = y + rx
      real[j] = x + ry; imag[j] = rx - y
    }
  }
}
