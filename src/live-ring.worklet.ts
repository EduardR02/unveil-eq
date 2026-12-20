import { LiveRing, stereo, type Stereo } from './liveRing'

// AudioWorkletProcessor that keeps a rolling in-memory stereo PCM ring buffer
// of live tab audio. Audio stays strictly in RAM and is never persisted.

declare class AudioWorkletProcessor {
  readonly port: MessagePort
  constructor(options?: AudioWorkletNodeOptions)
  process(inputs: Float32Array[][], outputs: Float32Array[][], parameters: Record<string, Float32Array>): boolean
}
declare function registerProcessor(name: string, processorCtor: new (options?: AudioWorkletNodeOptions) => AudioWorkletProcessor): void
declare const sampleRate: number

type ControlMessage =
  | { type: 'record'; value: boolean; reset?: boolean }
  | { type: 'init'; ring: Stereo; mirror: Stereo }
  | { type: 'snapshot'; id: number; next?: Stereo }
  | { type: 'close' }

const SIGNAL_FLOOR = 0.001

class LiveRingProcessor extends AudioWorkletProcessor {
  private ring!: LiveRing
  private recording = false
  private heardSignal = false
  private closed = false
  private sinceReport = 0
  private lastBucket = -1

  constructor(options?: AudioWorkletNodeOptions) {
    super()
    const seconds = Number(options?.processorOptions?.maxSeconds) || undefined
    this.port.onmessage = ({ data }: MessageEvent<ControlMessage>) => {
      if (data.type === 'init') {
        this.ring = new LiveRing(data.ring, data.mirror)
        return
      }
      if (data.type === 'close') {
        this.closed = true
        return
      }
      this.ring ??= new LiveRing(stereo(sampleRate, seconds))
      if (data.type === 'record') {
        if (data.reset) {
          this.ring.reset()
          this.heardSignal = false
          this.sinceReport = 0
          this.lastBucket = 0
          this.port.postMessage({ type: 'status', seconds: 0 })
        }
        this.recording = data.value
        return
      }
      if (data.type === 'snapshot') {
        const { start, left, right } = this.ring.take(data.next)
        this.port.postMessage(
          { type: 'snapshot', id: data.id, sampleRate, start, left, right },
          [left.buffer, right.buffer],
        )
      }
    }
  }

  process(inputs: Float32Array[][]): boolean {
    if (this.closed) return false
    if (!this.recording) return true
    const input = inputs[0]
    const ch0 = input?.[0]
    if (!ch0 || !ch0.length) return true
    const ch1 = input[1] && input[1].length === ch0.length ? input[1] : ch0

    let offset = 0
    if (!this.heardSignal) {
      let found = -1
      for (let i = 0; i < ch0.length; i++) {
        if (Math.abs(ch0[i]) > SIGNAL_FLOOR || Math.abs(ch1[i]) > SIGNAL_FLOOR) {
          found = i
          break
        }
      }
      if (found < 0) return true
      this.heardSignal = true
      offset = found
    }

    this.ring.append(ch0, ch1, offset)
    const { capacity, filled } = this.ring
    if (this.lastBucket === capacity) return true
    this.sinceReport += ch0.length - offset
    if (this.sinceReport >= sampleRate / 4 || filled === capacity) {
      this.sinceReport = 0
      const seconds = filled / sampleRate
      const bucket = filled === capacity ? capacity : Math.floor(seconds * 2)
      if (bucket !== this.lastBucket) {
        this.lastBucket = bucket
        this.port.postMessage({ type: 'status', seconds })
      }
    }
    return true
  }
}

registerProcessor('live-ring', LiveRingProcessor)
