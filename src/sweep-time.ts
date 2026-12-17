import { clamp } from './grid'
import type { Settings } from './session'

// A linear pass sets the speed over the configured range, even when playing a subset.
export function duration(from: number, to: number, { low, high, pace, linearSeconds }: Settings) {
  return linearSeconds === undefined ? Math.abs(Math.log2(to / from)) * pace
    : Math.abs(to - from) / (high - low) * linearSeconds
}

export function linearDefault({ low, high, pace }: Settings) {
  return clamp(Math.round(Math.log2(high / low) * pace), 2, 200)
}

export function fraction(from: number, to: number, hz: number, linear: boolean) {
  return linear ? (hz - from) / (to - from) : Math.log2(hz / from) / Math.log2(to / from)
}

export function pitch(from: number, to: number, progress: number, linear: boolean) {
  return linear ? from + (to - from) * progress : from * (to / from) ** progress
}

// Signed sweep time: positive moves towards higher frequencies.
export function shift(hz: number, seconds: number, { low, high, pace, linearSeconds }: Settings) {
  return linearSeconds === undefined ? hz * 2 ** (seconds / pace) : hz + seconds * (high - low) / linearSeconds
}
