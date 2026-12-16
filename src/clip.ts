import { clamp } from './grid'

export type Loop = { start: number; end: number }
type Handle = 'start' | 'end' | 'move'

export function adjust(loop: Loop, handle: Handle, delta: number, duration: number): Loop {
  const { start, end } = loop, min = Math.min(duration, 1)
  if (handle === 'start') return { start: clamp(start + delta, 0, end - min), end }
  if (handle === 'end') return { start, end: clamp(end + delta, start + min, duration) }
  const shift = clamp(delta, -start, duration - end)
  return { start: start + shift, end: end + shift }
}

// Keep one coordinate system and one original range for the whole gesture.
// Once dragged, returning to the origin must not turn a release into a seek.
export class ClipDrag {
  private moved = false

  constructor(readonly id: number, private x: number, private handle: Handle, private loop: Loop,
    private duration: number, private bounds: { left: number; width: number }) {}

  preview(x: number): Loop | null {
    const dx = x - this.x
    if (!this.moved && Math.abs(dx) < 3) return null
    this.moved = true
    return adjust(this.loop, this.handle, dx / this.bounds.width * this.duration, this.duration)
  }

  release(x: number): Loop | number | null {
    const { start, end } = this.loop
    const range = this.preview(x)
    if (range) return range.start === start && range.end === end ? null : range
    // A grip owns the drag, not the tap. Use the press point so jitter can't
    // cross an edge, and don't clamp an outside grip onto the start of the track.
    const at = (this.x - this.bounds.left) / this.bounds.width * this.duration
    if (at >= start && at < end) return at
    if (this.handle !== 'move') return null
    return adjust(this.loop, 'move', at - (start + end) / 2, this.duration)
  }
}
