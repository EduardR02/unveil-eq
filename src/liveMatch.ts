import { FFT } from './fft'
import { kWeight, type Spectrum } from './playback-dsp'

export type LiveState = { active: boolean; level: number; silentMs: number }

export const LIVE_SILENCE_RMS = 0.0018

const FFT_SIZE = 4096
const BINS = FFT_SIZE / 2 + 1
// Gives MusicFilter master = min(0.5, 0.06 / sqrt(0.0144)) = 0.5,
// matching bundled tracks' headroom without clipping.
const TARGET_REFERENCE = 0.0144
const WARMUP_SECONDS = 2
const WARMUP_TAU = 0.65
const STEADY_TAU = 4.5

export function canCaptureTab(): boolean {
  if (typeof navigator === 'undefined') return false
  if (typeof navigator.mediaDevices?.getDisplayMedia !== 'function') return false
  const uaData = (navigator as Navigator & {
    userAgentData?: { mobile?: boolean; brands?: ReadonlyArray<{ brand: string }> }
  }).userAgentData
  if (uaData?.mobile) return false
  const ua = navigator.userAgent || ''
  if (/Android|iPhone|iPad|iPod|Mobile|Tablet|Firefox/i.test(ua)) return false
  const chromium = uaData?.brands?.some(b => /Chrom|Edge|Opera/i.test(b.brand)) || /\b(?:Chrome|Chromium|Edg)\//i.test(ua)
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
  private readonly binHz: number
  private readonly fft = new FFT(FFT_SIZE)
  private readonly window = new Float64Array(FFT_SIZE)
  private readonly kWeights = new Float64Array(BINS)
  private readonly frameLeft = new Float64Array(BINS)
  private readonly frameRight = new Float64Array(BINS)
  private readonly leftPower = new Float64Array(BINS)
  private readonly rightPower = new Float64Array(BINS)
  private _power: Spectrum
  private activeSeconds = 0

  constructor(rate: number) {
    const binHz = rate / FFT_SIZE
    this.binHz = binHz
    for (let i = 0; i < FFT_SIZE; i++) {
      this.window[i] = 0.5 * (1 - Math.cos(2 * Math.PI * i / FFT_SIZE))
    }
    const weight = kWeight(rate)
    for (let i = 0; i < BINS; i++) {
      const w = weight(i * binHz)
      this.kWeights[i] = Number.isFinite(w) ? w : 0
    }
    const baseLeft = new Float64Array(BINS)
    let sum = 0
    for (let i = 1; i < BINS; i++) {
      const hz = i * binHz
      const v = this.kWeights[i] / (Math.max(hz, 40) * (1 + (hz / 14000) ** 2))
      baseLeft[i] = v
      sum += v
    }
    const channelScale = (TARGET_REFERENCE / 2) / (sum || 1)
    for (let i = 1; i < BINS; i++) baseLeft[i] *= channelScale
    const baseRight = new Float64Array(baseLeft)
    this.base = { leftPower: baseLeft, rightPower: baseRight, reference: TARGET_REFERENCE, binHz }
    this.leftPower.set(baseLeft)
    this.rightPower.set(baseRight)
    this._power = { leftPower: this.leftPower, rightPower: this.rightPower, reference: TARGET_REFERENCE, binHz }
  }

  get power(): Spectrum {
    return this._power
  }

  reset(): void {
    this.leftPower.set(this.base.leftPower)
    this.rightPower.set(this.base.rightPower)
    this.activeSeconds = 0
    this._power = {
      leftPower: this.leftPower,
      rightPower: this.rightPower,
      reference: this.base.reference,
      binHz: this.binHz,
    }
  }

  push(left: Float32Array, right?: Float32Array, dtSeconds = 0.2): { rms: number; updated: boolean } {
    const n = right ? Math.min(left.length, right.length, FFT_SIZE) : Math.min(left.length, FFT_SIZE)
    if (!n) return { rms: 0, updated: false }
    let sumSq = 0
    if (right) {
      for (let i = 0; i < n; i++) {
        const l = left[i], r = right[i]
        sumSq += l * l + r * r
      }
      sumSq /= 2 * n
    } else {
      for (let i = 0; i < n; i++) sumSq += left[i] * left[i]
      sumSq /= n
    }
    const rms = Math.sqrt(sumSq)
    if (!Number.isFinite(rms) || rms < LIVE_SILENCE_RMS) {
      return { rms: Number.isFinite(rms) ? rms : 0, updated: false }
    }

    const { real, imag } = this.fft
    const { window, kWeights, frameLeft, frameRight, leftPower, rightPower } = this
    for (let i = 0; i < n; i++) {
      const w = window[i]
      real[i] = left[i] * w
      imag[i] = right ? right[i] * w : 0
    }
    if (n < FFT_SIZE) {
      real.fill(0, n)
      imag.fill(0, n)
    }
    this.fft.transform()

    let frameTotal = 0
    for (let i = 0; i < BINS; i++) {
      const mirror = i ? FFT_SIZE - i : 0
      const factor = i === mirror ? 0.25 : 0.5
      const w = kWeights[i]
      const pL = factor * ((real[i] + real[mirror]) ** 2 + (imag[i] - imag[mirror]) ** 2) * w
      const pR = right
        ? factor * ((real[i] - real[mirror]) ** 2 + (imag[i] + imag[mirror]) ** 2) * w
        : pL
      frameLeft[i] = pL
      frameRight[i] = pR
      frameTotal += pL + pR
    }
    if (frameTotal <= 1e-18) return { rms, updated: false }

    const scale = TARGET_REFERENCE / frameTotal
    const dt = Math.max(0.01, dtSeconds)
    this.activeSeconds += dt
    const tau = this.activeSeconds <= WARMUP_SECONDS ? WARMUP_TAU : STEADY_TAU
    const alpha = 1 - Math.exp(-dt / tau)
    const keep = 1 - alpha
    let reference = 0
    for (let i = 0; i < BINS; i++) {
      const l = keep * leftPower[i] + alpha * frameLeft[i] * scale
      const r = keep * rightPower[i] + alpha * frameRight[i] * scale
      leftPower[i] = l
      rightPower[i] = r
      reference += l + r
    }
    this._power = { leftPower, rightPower, reference, binHz: this.binHz }
    return { rms, updated: true }
  }
}
