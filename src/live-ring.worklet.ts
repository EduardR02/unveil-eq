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
  | { type: 'snapshot'; id: number }
  | { type: 'close' }

const SIGNAL_FLOOR = 0.001

class LiveRingProcessor extends AudioWorkletProcessor {
  private readonly capacity: number
  private readonly left: Float32Array
  private readonly right: Float32Array
  private write = 0
  private filled = 0
  private recording = false
  private heardSignal = false
  private closed = false
  private sinceReport = 0
  private lastBucket = -1

  constructor(options?: AudioWorkletNodeOptions) {
    super()
    const seconds = Number(options?.processorOptions?.maxSeconds) || 15
    this.capacity = Math.max(1, Math.round(seconds * sampleRate))
    this.left = new Float32Array(this.capacity)
    this.right = new Float32Array(this.capacity)
    this.port.onmessage = ({ data }: MessageEvent<ControlMessage>) => {
      if (data.type === 'close') {
        this.closed = true
        return
      }
      if (data.type === 'record') {
        if (data.reset) {
          this.write = 0
          this.filled = 0
          this.heardSignal = false
          this.sinceReport = 0
          this.lastBucket = 0
          this.port.postMessage({ type: 'status', seconds: 0 })
        }
        this.recording = data.value
        return
      }
      if (data.type === 'snapshot') {
        const count = this.filled
        const left = new Float32Array(count)
        const right = new Float32Array(count)
        if (count > 0) {
          const start = (this.write - count + this.capacity) % this.capacity
          const first = Math.min(count, this.capacity - start)
          left.set(this.left.subarray(start, start + first), 0)
          right.set(this.right.subarray(start, start + first), 0)
          if (first < count) {
            left.set(this.left.subarray(0, count - first), first)
            right.set(this.right.subarray(0, count - first), first)
          }
        }
        this.port.postMessage(
          { type: 'snapshot', id: data.id, sampleRate, left, right },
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

    const len = ch0.length - offset
    if (!offset && this.write + len <= this.capacity) {
      // The usual render quantum fits without wrapping. Avoid creating two
      // new typed-array views on the audio thread for every 128 samples.
      this.left.set(ch0, this.write)
      this.right.set(ch1, this.write)
      this.write += len
      if (this.write === this.capacity) this.write = 0
      this.filled = Math.min(this.capacity, this.filled + len)
    } else if (len >= this.capacity) {
      const start = ch0.length - this.capacity
      this.left.set(ch0.subarray(start))
      this.right.set(ch1.subarray(start))
      this.write = 0
      this.filled = this.capacity
    } else {
      const space = this.capacity - this.write
      const first = Math.min(len, space)
      this.left.set(ch0.subarray(offset, offset + first), this.write)
      this.right.set(ch1.subarray(offset, offset + first), this.write)
      if (first < len) {
        const rest = len - first
        this.left.set(ch0.subarray(offset + first, offset + len), 0)
        this.right.set(ch1.subarray(offset + first, offset + len), 0)
        this.write = rest
      } else {
        this.write = (this.write + first) % this.capacity
      }
      this.filled = Math.min(this.capacity, this.filled + len)
    }

    if (this.lastBucket === this.capacity) return true
    this.sinceReport += len
    if (this.sinceReport >= sampleRate / 4 || this.filled === this.capacity) {
      this.sinceReport = 0
      const seconds = this.filled / sampleRate
      const bucket = this.filled === this.capacity ? this.capacity : Math.floor(seconds * 2)
      if (bucket !== this.lastBucket) {
        this.lastBucket = bucket
        this.port.postMessage({ type: 'status', seconds })
      }
    }
    return true
  }
}

registerProcessor('live-ring', LiveRingProcessor)

export {}
