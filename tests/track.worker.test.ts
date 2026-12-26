import { expect, test } from 'bun:test'
import { flat } from '../src/grid'
import { LiveSpectrum } from '../src/liveMatch'
import { measureSpectrum, MusicFilter } from '../src/playback-dsp'
import type { Prepared, Samples } from '../src/track.worker'

const sampleRate = 8000

test('prepared tracks keep the unclamped L/R peak through a frozen wrap, extra channels and silence', async () => {
  const worker = new Worker(new URL('../src/track.worker.ts', import.meta.url))
  function prepare(channels: Samples['channels'], tail?: Samples['tail']) {
    const { promise, resolve, reject } = Promise.withResolvers<Prepared>()
    worker.onmessage = ({ data }) => resolve(data)
    worker.onerror = worker.onmessageerror = reject
    worker.postMessage({ sampleRate, channels, tail } satisfies Samples, channels.map(c => c.buffer))
    return promise
  }
  try {
    const left = new Float32Array(sampleRate), right = new Float32Array(sampleRate)
    left[100] = 1.25
    right[0] = -1.75
    const { power, analysis, channels } = await prepare(
      [left.subarray(1), right.subarray(1)], [left.subarray(0, 1), right.subarray(0, 1)])
    expect(analysis.wave.peaks.at(-1)).toBe(1)
    expect(analysis.wave.rawPeak).toBe(1.75)
    expect(power.peak).toBe(1.75)
    expect(measureSpectrum(sampleRate, sampleRate, channels[0], channels[1]).peak).toBe(1.75)
    const filter = new MusicFilter(power), impulse = new Float32Array(filter.size)
    filter.impulse(flat(), impulse)
    expect(filter.peak).toBeCloseTo(1.75 * impulse[0], 6)

    const surround = await prepare([Float32Array.of(-0.75), Float32Array.of(0.25), Float32Array.of(2)])
    expect(surround.analysis.wave.peaks[0]).toBe(1)
    expect(surround.power.peak).toBe(0.75)

    // A transient between sparse FFT snapshots still determines headroom.
    const mono = new Float32Array(60 * sampleRate)
    mono[5000] = -1.5
    const song = await prepare([mono])
    expect(song.power.peak).toBe(1.5)
    expect(new MusicFilter(song.power).peak).toBe(0.75)
    const silent = await prepare([new Float32Array(sampleRate)])
    expect(silent.power.peak).toBe(0)
    expect(new MusicFilter(silent.power).peak).toBe(0)
  } finally { worker.terminate() }
})

test('a live tab without a measured peak reserves full-scale headroom', () => {
  const filter = new MusicFilter(new LiveSpectrum(sampleRate).base)
  const impulse = new Float32Array(filter.size)
  filter.impulse(flat(), impulse)
  expect(filter.peak).toBeCloseTo(impulse[0], 6)
})
