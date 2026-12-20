import { hz, N, OCT } from './grid'

const step = OCT / 48
const count = (N - 1) / step + 1
const floor = -94

// Four points per semitone, on the same log axis (including both endpoints)
// as the EQ traces. Cache the conversion from grid positions to FFT bins.
export function spectrumBands(sampleRate: number, fftSize: number) {
  const bin = (i: number) => hz(i * step) * fftSize / sampleRate
  const edges = Uint16Array.from({ length: count + 1 }, (_, i) => Math.min(fftSize / 2, Math.ceil(bin(i - .5))))
  const centers = Float32Array.from({ length: count }, (_, i) => bin(i))
  const levels = new Float32Array(count)

  function update(left: Float32Array, right: Float32Array, elapsedMs: number) {
    // Smooth only in time. Keep the same attack and decay on slower displays.
    const attack = 1 - Math.exp(-elapsedMs / 24)
    const release = 1 - Math.exp(-elapsedMs / 90)
    for (let i = 0; i < count; i++) {
      const start = edges[i], end = edges[i + 1]
      let db = floor
      if (start === end && start < left.length) {
        // In the bass several points can fall between two bins. Interpolate
        // at the actual frequency rather than snapping them all to one bin.
        const a = Math.max(floor, left[start - 1], right[start - 1])
        const b = Math.max(floor, left[start], right[start])
        db = a + (b - a) * (centers[i] - (start - 1))
      } else {
        // Keep narrow notes in either ear even where many bins share a point.
        for (let j = start; j < end; j++) db = Math.max(db, left[j], right[j])
      }
      // Fixed scale: quiet details stay visible without pumping up silence.
      const target = Math.min(.76, (db - floor) / 100)
      const previous = levels[i]
      const next = previous + (target - previous) * (target > previous ? attack : release)
      levels[i] = next < .002 ? 0 : next
    }
  }
  return { levels, update }
}
