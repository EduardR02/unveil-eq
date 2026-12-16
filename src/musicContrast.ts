import { flat, type Curve } from './grid'

// Playback removes one gain per profile, not one per ear. Pool residual energy
// after that adjustment so opposite left/right changes still guide Auto clip.
export function musicContrast(a: Curve, b: Curve, aRight = a, bRight = b) {
  const stereo = aRight !== a || bRight !== b
  const focus = flat()
  let sum = 0
  for (let i = 0; i < a.length; i++) {
    sum += a[i] - b[i]
    if (stereo) sum += aRight[i] - bRight[i]
  }
  const offset = sum / (a.length * (stereo ? 2 : 1))
  let same = true
  for (let i = 0; i < a.length; i++) {
    const left = a[i] - b[i] - offset
    const right = stereo ? aRight[i] - bRight[i] - offset : left
    if (Math.abs(left) >= 1e-6 || Math.abs(right) >= 1e-6) same = false
    focus[i] = stereo ? Math.sqrt((left * left + right * right) / 2) : left
  }
  return { focus, same }
}
