import type { LiveSpectrum } from './liveMatch'

export const LIVE_SILENCE_RMS = 0.0018
export const LIVE_CLIP_SECONDS = 15
export const MIN_LIVE_CLIP_SECONDS = 1.5

type Channel = Float32Array<ArrayBuffer>
export type Stereo = { left: Channel; right: Channel }
export type RingSnapshot = Stereo & { start: number }
export type LiveSnapshot = RingSnapshot & { sampleRate: number }

export function stereo(sampleRate: number, seconds = LIVE_CLIP_SECONDS): Stereo {
  const length = Math.max(1, Math.round(sampleRate * seconds))
  return { left: new Float32Array(length), right: new Float32Array(length) }
}

export function joinChannel(first: Channel, last: Channel) {
  const pcm = new Float32Array(first.length + last.length)
  pcm.set(first)
  pcm.set(last, first.length)
  return pcm
}

// The audio thread writes the same quantum into two rings. Give one away at
// freeze without stopping to copy 15 seconds, keeping the other for retries.
export class LiveRing {
  private write = 0
  private mirrored = 0
  filled = 0

  constructor(private readonly ring: Stereo, private mirror?: Stereo) {}

  get capacity() { return this.ring.left.length }

  reset() {
    this.write = this.filled = this.mirrored = 0
  }

  private put(left: Float32Array, right: Float32Array, at: number) {
    this.ring.left.set(left, at)
    this.ring.right.set(right, at)
    if (this.mirror) {
      this.mirror.left.set(left, at)
      this.mirror.right.set(right, at)
    }
  }

  append(left: Float32Array, right: Float32Array, offset: number) {
    const capacity = this.capacity
    const length = left.length - offset
    const space = capacity - this.write
    if (!offset && length <= space) {
      this.put(left, right, this.write)
      this.write = length === space ? 0 : this.write + length
    } else if (length >= capacity) {
      this.put(left.subarray(-capacity), right.subarray(-capacity), 0)
      this.write = 0
    } else {
      const first = Math.min(length, space)
      this.put(left.subarray(offset, offset + first), right.subarray(offset, offset + first), this.write)
      if (first < length) this.put(left.subarray(offset + first), right.subarray(offset + first), 0)
      this.write = (this.write + length) % capacity
    }
    this.filled = Math.min(capacity, this.filled + length)
    this.mirrored = Math.min(capacity, this.mirrored + length)
  }

  take(next?: Stereo): RingSnapshot {
    const start = this.filled === this.capacity ? this.write : 0
    // Already-open tabs can load this worklet without providing buffers.
    // They expect linear PCM and won't interpret a circular start offset.
    if (!next || !this.mirror) {
      const copy = (channel: Channel) => start
        ? joinChannel(channel.subarray(start), channel.subarray(0, start))
        : channel.slice(0, this.filled)
      return { start: 0, left: copy(this.ring.left), right: copy(this.ring.right) }
    }
    const { left, right } = this.mirror
    // Only a retry before reset or a full ring of new audio can still need
    // history from the other ring. Don't copy the unused part of a short clip.
    if (this.mirrored < this.filled) {
      left.set(this.ring.left.subarray(0, this.filled))
      right.set(this.ring.right.subarray(0, this.filled))
    }
    this.mirror = next
    this.mirrored = 0
    if (this.filled === left.length) return { start, left, right }
    return { start: 0, left: left.subarray(0, this.filled), right: right.subarray(0, this.filled) }
  }
}

// Search inwards on the original 20 ms grid, including a partial final block.
// Keep both sides of a wrap as views; only the analysis worker needs linear PCM.
export function trimLiveClip(left: Channel, right: Channel, sampleRate: number, start = 0) {
  const length = Math.min(left.length, right.length)
  if (!length || !Number.isFinite(sampleRate) || sampleRate <= 0) return null
  const block = Math.max(1, Math.round(sampleRate * 0.02))
  const pad = Math.round(sampleRate * 0.15)
  const thresholdSq = LIVE_SILENCE_RMS * LIVE_SILENCE_RMS

  function audible(at: number) {
    const count = Math.min(block, length - at)
    let sumSq = 0, i = (start + at) % length
    for (let n = 0; n < count; n++) {
      const l = left[i], r = right[i]
      sumSq += l * l + r * r
      if (++i === length) i = 0
    }
    return sumSq / (2 * count) >= thresholdSq
  }
  let first = 0, last = Math.floor((length - 1) / block) * block
  while (first < length && !audible(first)) first += block
  if (first >= length) return null
  while (last > first && !audible(last)) last -= block
  const from = Math.max(0, first - pad)
  const to = Math.min(length, last + block + pad)
  if (to - from < Math.round(MIN_LIVE_CLIP_SECONDS * sampleRate)) return null
  const begin = (start + from) % length
  const end = begin + (to - from), stop = Math.min(end, length)
  return {
    sampleRate,
    left: begin === 0 && stop === left.length ? left : left.subarray(begin, stop),
    right: begin === 0 && stop === right.length ? right : right.subarray(begin, stop),
    tail: end > length ? [left.subarray(0, end - length), right.subarray(0, end - length)] : undefined,
  }
}

declare const LIVE_RING_WORKLET_URL: string | undefined
const liveRingWorkletUrl = typeof LIVE_RING_WORKLET_URL !== 'undefined' ? LIVE_RING_WORKLET_URL : './live-ring.worklet.js'

const loadedModules = new WeakMap<AudioContext, Promise<void>>()

function loadWorklet(ctx: AudioContext): Promise<void> {
  let pending = loadedModules.get(ctx)
  if (!pending) {
    pending = ctx.audioWorklet.addModule(liveRingWorkletUrl).catch(err => {
      loadedModules.delete(ctx)
      throw err
    })
    loadedModules.set(ctx, pending)
  }
  return pending
}

type WorkletReply =
  | { type: 'status'; seconds: number }
  | ({ type: 'snapshot'; id: number } & LiveSnapshot)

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
    failed: (url: string) => void,
  ) {
    if (typeof AudioWorkletNode === 'undefined' || !ctx.audioWorklet) return
    void loadWorklet(ctx).then(() => {
      if (this.detached) return
      const node = new AudioWorkletNode(ctx, 'live-ring', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [2],
      })
      const ring = stereo(ctx.sampleRate), mirror = stereo(ctx.sampleRate)
      node.port.postMessage({ type: 'init', ring, mirror },
        [ring.left.buffer, ring.right.buffer, mirror.left.buffer, mirror.right.buffer])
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
            resolve(data.left.length ? data : null)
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
      failed(liveRingWorkletUrl)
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
    const next = stereo(this.node.context.sampleRate)
    return new Promise<LiveSnapshot | null>(resolve => {
      const timer = window.setTimeout(() => {
        if (this.pendingSnapshots.delete(id)) resolve(null)
      }, 2000)
      this.pendingSnapshots.set(id, snap => {
        window.clearTimeout(timer)
        resolve(snap)
      })
      this.node!.port.postMessage({ type: 'snapshot', id, next }, [next.left.buffer, next.right.buffer])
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
