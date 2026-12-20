import { expect, test } from 'bun:test'
import { LiveRing, trimLiveClip, type RingSnapshot } from '../src/liveRing'
import type { Prepared, Samples } from '../src/track.worker'

const stereo = (length: number) => ({ left: new Float32Array(length), right: new Float32Array(length) })

function capture(capacity: number) {
  const ring = new LiveRing(stereo(capacity), stereo(capacity))
  function snapshot() {
    const snap = ring.take(stereo(capacity))
    return structuredClone(snap, { transfer: [snap.left.buffer, snap.right.buffer] })
  }
  return { ring, snapshot }
}

test('immediate retries preserve history across wrap, and reset discards it even with an outstanding clip', () => {
  const { ring, snapshot } = capture(7)
  const append = (samples: number[], offset = 0) => {
    const left = Float32Array.from(samples)
    ring.append(left, left.map(x => -x), offset)
  }
  function check(snap: RingSnapshot, samples: number[]) {
    const ordered = (channel: Float32Array) => [...channel.subarray(snap.start), ...channel.subarray(0, snap.start)]
    expect(ordered(snap.left)).toEqual(samples)
    expect(ordered(snap.right)).toEqual(samples.map(x => -x))
  }
  append([0, 0, 1, 2, 3], 2)
  check(snapshot(), [1, 2, 3])
  append([4, 5, 6, 7, 8, 9])
  const first = snapshot()
  check(snapshot(), [3, 4, 5, 6, 7, 8, 9])
  append([10, 11])
  check(snapshot(), [5, 6, 7, 8, 9, 10, 11])
  ring.reset()
  check(snapshot(), [])
  append([20, 21])
  check(snapshot(), [20, 21])
  check(first, [3, 4, 5, 6, 7, 8, 9])
})

test('a tab without transfer buffers receives contiguous audio on wrap and retry', () => {
  const ring = new LiveRing(stereo(5))
  const left = Float32Array.of(1, 2, 3, 4)
  const right = Float32Array.of(-1, -2, -3, -4)
  ring.append(left, right, 0)
  expect(ring.take().left).toEqual(left)
  ring.append(left, right, 1)
  for (let attempt = 0; attempt < 2; attempt++) {
    const snap = ring.take()
    const pcm = structuredClone(snap, { transfer: [snap.left.buffer, snap.right.buffer] })
    expect(pcm.left).toEqual(Float32Array.of(3, 4, 2, 3, 4))
    expect(pcm.right).toEqual(Float32Array.of(-3, -4, -2, -3, -4))
  }
  ring.reset()
  expect(ring.take().left.length).toBe(0)
})

test('a rejected short freeze can grow into a usable loop including a partial final RMS block', () => {
  const { ring, snapshot } = capture(3000)
  const mono = new Float32Array(500).fill(0.25)
  ring.append(mono, mono, 0)
  const short = snapshot()
  expect(trimLiveClip(short.left, short.right, 1000, short.start)).toBeNull()
  const more = new Float32Array(1301)
  more[1300] = -0.5
  ring.append(more, more, 0)
  const retry = snapshot()
  const clip = trimLiveClip(retry.left, retry.right, 1000, retry.start)!
  expect(clip.left).toEqual(Float32Array.from([...mono, ...more]))
  expect(clip.right).toEqual(clip.left)
})

test('worker returns exactly the padded stereo clip for offset views and a wrap inside its first audible block', async () => {
  const sampleRate = 8000, length = 3 * sampleRate + 13
  const { left, right } = stereo(length)
  for (let i = 4005; i <= 16005; i++) {
    left[i] = (i % 79) / 100
    right[i] = -(i % 67) / 100
  }
  const worker = new Worker(new URL('../src/track.worker.ts', import.meta.url))
  try {
    for (const prefix of [0, length - 4003]) {
      const { ring, snapshot } = capture(length)
      if (prefix) ring.append(left.subarray(0, prefix), right.subarray(0, prefix), 0)
      ring.append(left.subarray(0, 8000), right.subarray(0, 8000), 0)
      ring.append(left.subarray(8000), right.subarray(8000), 0)
      const snap = snapshot()
      const clip = trimLiveClip(snap.left, snap.right, sampleRate, snap.start)!
      const channels = [clip.left, clip.right]
      const { promise, resolve, reject } = Promise.withResolvers<Prepared>()
      worker.onmessage = ({ data }) => resolve(data)
      worker.onerror = worker.onmessageerror = reject
      worker.postMessage({ sampleRate, channels, tail: clip.tail } satisfies Samples, channels.map(c => c.buffer))
      const out = await promise
      // 160-frame blocks, 1200 frames of padding on each side.
      expect(out.channels[0]).toEqual(left.subarray(2800, 17360))
      expect(out.channels[1]).toEqual(right.subarray(2800, 17360))
    }
  } finally { worker.terminate() }
})
