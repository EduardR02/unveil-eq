import { FFT } from './fft'
import { N } from './grid'
import { LIVE_CLIP_SECONDS, LIVE_SILENCE_RMS } from './liveRing'
import { passageBins, type PassageBins } from './passage'
import { kWeight, type LoopPower, type Spectrum } from './playback-dsp'

export type LiveState = { active: boolean; level: number; silentMs: number }

const columns = 2 * N
// Gives MusicFilter master = min(0.5, 0.06 / sqrt(0.0144)) = 0.5,
// matching bundled tracks' headroom without clipping.
const TARGET_REFERENCE = 0.0144

export type TabCaptureNavigator = Pick<Navigator, 'userAgent' | 'mediaDevices'> & {
  userAgentData?: { mobile?: boolean; brands?: ReadonlyArray<{ brand: string }> }
  maxTouchPoints?: number
}

export function canCaptureTab(nav: TabCaptureNavigator | undefined = typeof navigator !== 'undefined' ? navigator : undefined): boolean {
  if (!nav) return false
  if (typeof nav.mediaDevices?.getDisplayMedia !== 'function') return false
  if (nav.userAgentData?.mobile) return false
  const ua = nav.userAgent || ''
  if (/Android|iPhone|iPad|iPod|Mobile|Tablet|Firefox/i.test(ua)) return false
  const chromium = nav.userAgentData?.brands?.some(b => /Chrom|Edge|Opera/i.test(b.brand)) || /\b(?:Chrome|Chromium|Edg)\//i.test(ua)
  return Boolean(chromium)
}

export async function captureTabAudio(): Promise<{ stream: MediaStream; label: string }> {
  const captured = await navigator.mediaDevices.getDisplayMedia({
    video: true,
    audio: {
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
      suppressLocalAudioPlayback: true,
    } as MediaTrackConstraints,
    preferCurrentTab: false,
    selfBrowserSurface: 'exclude',
    systemAudio: 'exclude',
    surfaceSwitching: 'include',
  } as DisplayMediaStreamOptions)
  captured.getVideoTracks().forEach(t => t.stop())
  const audioTracks = captured.getAudioTracks()
  if (!audioTracks.length) {
    throw new Error('No audio was shared. Pick a music tab and keep “Share tab audio” turned on.')
  }
  const label = audioTracks[0].label.replace(/\s+/g, ' ').trim() || 'Browser tab'
  return { stream: new MediaStream(audioTracks), label }
}

export class LiveSpectrum {
  readonly base: Spectrum
  readonly size: number
  readonly intervalMs: number
  private readonly fft: FFT
  private readonly taper: Float64Array
  private readonly project: PassageBins
  private readonly history: Float64Array
  private readonly times: Float64Array
  private readonly sum = new Float64Array(columns)
  private first = 0
  private count = 0
  private clock = 0
  private snapshot?: LoopPower

  constructor(private readonly rate: number) {
    // Match the file filter's bass resolution up to AnalyserNode's limit.
    // Leave room for the overlap and timer jitter even at high output rates.
    const size = this.size = Math.min(32768, 2 ** Math.ceil(Math.log2(rate / 3)))
    this.intervalMs = Math.min(200, Math.floor(750 * size / rate))
    this.fft = new FFT(size)
    this.taper = Float64Array.from({ length: size / 8 }, (_, i) =>
      Math.sin(Math.PI / 2 * (i + 0.5) / (size / 8)))
    this.project = passageBins(rate, size, Math.round(rate * this.intervalMs / 1000))
    this.times = new Float64Array(Math.ceil(LIVE_CLIP_SECONDS * 1000 / this.intervalMs) + 2)
    this.history = new Float64Array(this.times.length * columns)

    // Start immediately with a shared prior. Only the filter master uses
    // this fixed level once actual tab audio is available.
    const binHz = rate / size, weight = kWeight(rate)
    const power = new Float64Array(size / 2 + 1)
    let sum = 0
    for (let i = 1; i < power.length; i++) {
      const hz = i * binHz
      power[i] = weight(hz) / (Math.max(hz, 40) * (1 + (hz / 14000) ** 2))
      sum += power[i]
    }
    const scale = TARGET_REFERENCE / (2 * sum)
    for (let i = 1; i < power.length; i++) power[i] *= scale
    this.base = { leftPower: power, rightPower: power, reference: TARGET_REFERENCE, binHz }
  }

  get power(): LoopPower {
    if (!this.count) return this.base
    if (this.snapshot) return this.snapshot
    // Never mutate a playing bank's reference between rematches. Sum active rows
    // directly so incremental subtraction can never drift or cancel to zero.
    const { history, sum, times } = this
    sum.fill(0)
    for (let k = 0; k < this.count; k++) {
      const row = ((this.first + k) % times.length) * columns
      for (let i = 0; i < columns; i++) sum[i] += history[row + i]
    }
    let total = 0
    for (let i = 0; i < columns; i++) total += sum[i]
    if (!(total > 0)) return this.base
    const scale = TARGET_REFERENCE / total
    const power = sum.map(value => value * scale)
    return this.snapshot = { leftPower: power.subarray(0, N), rightPower: power.subarray(N), reference: TARGET_REFERENCE }
  }

  reset(): void {
    this.first = this.count = this.clock = 0
    this.sum.fill(0)
    this.snapshot = undefined
  }

  push(left: Float32Array, right?: Float32Array, dtSeconds = this.intervalMs / 1000): { rms: number; updated: boolean } {
    const hop = Math.round(dtSeconds * this.rate)
    if (hop <= 0) return { rms: 0, updated: false }
    this.clock += hop
    const { size, taper, fft } = this
    const length = Math.min(left.length, right?.length ?? left.length, size)
    if (!length) return { rms: 0, updated: false }
    // Read the new samples plus a short overlap. The falling edge from
    // the previous tick and this rising edge sum to unity in power, even
    // when the audio clock advances by a different number of samples.
    const edge = Math.min(taper.length, Math.floor(length / 2))
    const n = Math.min(length, hop + edge)
    const { real, imag } = fft
    let sumSq = 0
    if (right) {
      for (let i = 0, j = length - n; i < n; i++, j++) {
        let w = i < edge ? taper[i] : 1
        if (i >= n - edge) {
          // A late timer can be followed by a very short hop. Where the
          // two ramps overlap, count only the advance in cumulative power.
          w = i < edge ? Math.sqrt(w * w - taper[i - hop] ** 2) : taper[n - 1 - i]
        }
        const l = left[j], r = right[j]
        real[i] = l * w
        imag[i] = r * w
        sumSq += l * l + r * r
      }
    } else {
      for (let i = 0, j = length - n; i < n; i++, j++) {
        let w = i < edge ? taper[i] : 1
        if (i >= n - edge) {
          w = i < edge ? Math.sqrt(w * w - taper[i - hop] ** 2) : taper[n - 1 - i]
        }
        const l = left[j]
        real[i] = l * w
        sumSq += 2 * l * l
      }
    }
    const rms = Math.sqrt(sumSq / (2 * n))
    if (!Number.isFinite(rms) || rms < LIVE_SILENCE_RMS) {
      return { rms: Number.isFinite(rms) ? rms : 0, updated: false }
    }
    real.fill(0, n)
    if (right) {
      imag.fill(0, n)
      fft.transform()
    } else {
      fft.transformReal()
    }

    // Silence ages the window but never replaces the last useful match.
    const { times, history } = this
    const cutoff = this.clock - LIVE_CLIP_SECONDS * this.rate
    while (this.count && (times[this.first] <= cutoff || this.count === times.length)) {
      this.first = (this.first + 1) % times.length
      this.count--
    }
    const next = (this.first + this.count) % times.length, row = next * columns
    history.fill(0, row, row + columns)
    if (right) {
      this.project(fft, true, history, row)
    } else {
      this.project(fft, false, history, row)
      history.copyWithin(row + N, row, row + N)
    }
    times[next] = this.clock
    this.count++
    this.snapshot = undefined
    return { rms, updated: true }
  }
}
