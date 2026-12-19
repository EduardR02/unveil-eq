import type { LiveSpectrum } from './liveMatch'

export const LIVE_SILENCE_RMS = 0.0018
export const LIVE_CLIP_SECONDS = 15
export const MIN_LIVE_CLIP_SECONDS = 1.5

export type LiveSnapshot = {
  sampleRate: number
  left: Float32Array<ArrayBuffer>
  right: Float32Array<ArrayBuffer>
}

// Trim leading and trailing dead silence while preserving short attack/release tails.
export function trimLiveClip(left: Float32Array, right: Float32Array, sampleRate: number): LiveSnapshot | null {
  const length = Math.min(left.length, right.length)
  if (!length || !Number.isFinite(sampleRate) || sampleRate <= 0) return null
  const block = Math.max(1, Math.round(sampleRate * 0.02))
  const pad = Math.round(sampleRate * 0.15)
  const thresholdSq = LIVE_SILENCE_RMS * LIVE_SILENCE_RMS

  let first = -1, last = -1
  for (let start = 0; start < length; start += block) {
    const end = Math.min(length, start + block)
    let sumSq = 0
    for (let i = start; i < end; i++) {
      const l = left[i], r = right[i]
      sumSq += l * l + r * r
    }
    const meanSq = sumSq / (2 * (end - start))
    if (meanSq >= thresholdSq) {
      if (first < 0) first = start
      last = end
    }
  }
  if (first < 0 || last <= first) return null
  const from = Math.max(0, first - pad)
  const to = Math.min(length, last + pad)
  if (to - from < Math.round(MIN_LIVE_CLIP_SECONDS * sampleRate)) return null
  return {
    sampleRate,
    left: left.slice(from, to),
    right: right.slice(from, to),
  }
}

const loadedModules = new WeakMap<AudioContext, Promise<void>>()

function loadWorklet(ctx: AudioContext): Promise<void> {
  let pending = loadedModules.get(ctx)
  if (!pending) {
    pending = ctx.audioWorklet.addModule('./live-ring.worklet.js').catch(err => {
      loadedModules.delete(ctx)
      throw err
    })
    loadedModules.set(ctx, pending)
  }
  return pending
}

type WorkletReply =
  | { type: 'status'; seconds: number }
  | { type: 'snapshot'; id: number; sampleRate: number; left: Float32Array<ArrayBuffer>; right: Float32Array<ArrayBuffer> }

export class LiveRecorder {
  private node?: AudioWorkletNode
  private sink?: GainNode
  private detached = false
  private recording = false
  private pendingReset = false
  private nextId = 0
  private pendingSnapshots = new Map<number, (snap: LiveSnapshot | null) => void>()

  constructor(
    ctx: AudioContext,
    private readonly source: MediaStreamAudioSourceNode,
    private readonly onSeconds: (seconds: number) => void,
    private readonly meter: LiveSpectrum,
  ) {
    if (typeof AudioWorkletNode === 'undefined' || !ctx.audioWorklet) return
    void loadWorklet(ctx).then(() => {
      if (this.detached) return
      const node = new AudioWorkletNode(ctx, 'live-ring', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
        processorOptions: { maxSeconds: LIVE_CLIP_SECONDS },
      })
      const sink = ctx.createGain()
      sink.gain.value = 0
      this.source.connect(node).connect(sink).connect(ctx.destination)
      node.port.onmessage = ({ data }: MessageEvent<WorkletReply>) => {
        if (this.detached) return
        if (data.type === 'status') {
          this.onSeconds(data.seconds)
        } else if (data.type === 'snapshot') {
          const resolve = this.pendingSnapshots.get(data.id)
          if (resolve) {
            this.pendingSnapshots.delete(data.id)
            resolve(data.left.length ? { sampleRate: data.sampleRate, left: data.left, right: data.right } : null)
          }
        }
      }
      this.node = node
      this.sink = sink
      if (this.recording || this.pendingReset) {
        node.port.postMessage({ type: 'record', value: this.recording, reset: this.pendingReset })
        this.pendingReset = false
      }
    }).catch(() => {
      // Live tab playback still works cleanly if AudioWorklet is unavailable.
    })
  }

  setRecording(value: boolean, reset = false): void {
    if (this.detached) return
    this.recording = value
    if (this.node) {
      this.node.port.postMessage({ type: 'record', value, reset })
    } else if (reset) {
      this.pendingReset = true
    }
    if (reset) {
      this.meter.reset()
      this.onSeconds(0)
    }
  }

  snapshot(): Promise<LiveSnapshot | null> {
    if (this.detached || !this.node) return Promise.resolve(null)
    const id = ++this.nextId
    return new Promise<LiveSnapshot | null>(resolve => {
      const timer = window.setTimeout(() => {
        if (this.pendingSnapshots.delete(id)) resolve(null)
      }, 2000)
      this.pendingSnapshots.set(id, snap => {
        window.clearTimeout(timer)
        resolve(snap)
      })
      this.node!.port.postMessage({ type: 'snapshot', id })
    })
  }

  detach(): void {
    if (this.detached) return
    this.detached = true
    for (const resolve of this.pendingSnapshots.values()) resolve(null)
    this.pendingSnapshots.clear()
    if (this.node) {
      try { this.source.disconnect(this.node) } catch { /* already disconnected */ }
      this.node.port.onmessage = null
      this.node.port.postMessage({ type: 'close' })
      this.node.disconnect()
      this.node = undefined
    }
    this.sink?.disconnect()
    this.sink = undefined
  }
}
