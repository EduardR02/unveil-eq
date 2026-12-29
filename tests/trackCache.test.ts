import { expect, test } from 'bun:test'
import { analyze } from '../src/excerpts'
import { buildPassages } from '../src/passage'
import { measureSpectrum } from '../src/playback-dsp'
import { preparedTrack, TrackCache } from '../src/trackCache'

function recording(stereo = false) {
  const sampleRate = 8000
  const left = Float32Array.from({ length: sampleRate }, (_, i) => 0.1 * Math.sin(i / 5))
  const channels = stereo ? [left, left.map(x => -x)] : [left]
  return preparedTrack({ sampleRate, channels, analysis: analyze(sampleRate, channels),
    power: measureSpectrum(sampleRate, sampleRate, left, channels[1]), passages: buildPassages(sampleRate, left, channels[1]) })
}

test('returning to a file reuses its PCM and analysis, not a namesake, and refreshes its eviction order', () => {
  const a = new File([], 'mix.wav'), b = new File([], 'mix.wav'), c = new File([], 'third.wav')
  const first = recording(), second = recording(), third = recording()
  const cache = new TrackCache(first.bytes + second.bytes)
  cache.keep(a, first)
  cache.keep(b, second)
  const restored = cache.take(a)!
  expect(restored).toBe(first)
  expect(cache.take(a)).toBeUndefined()
  cache.keep(a, restored)
  cache.keep(c, third)
  expect(cache.take(b)).toBeUndefined()
  expect(cache.take(c)).toBe(third)
  expect(cache.take(a)).toBe(first)
})

test('the idle budget includes analysis, and an oversized track leaves the previous one available', () => {
  const a = new File([], 'mono.wav'), b = new File([], 'stereo.wav')
  const mono = recording(), stereo = recording(true)
  const cache = new TrackCache(mono.bytes)
  cache.keep(a, mono)
  cache.keep(b, stereo)
  expect(cache.take(b)).toBeUndefined()
  expect(cache.take(a)).toBe(mono)
  const pcmOnly = new TrackCache(stereo.buffer.length * 2 * Float32Array.BYTES_PER_ELEMENT)
  pcmOnly.keep(b, stereo)
  expect(pcmOnly.take(b)).toBeUndefined()
})
