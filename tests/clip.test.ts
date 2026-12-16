import { expect, test } from 'bun:test'
import { ClipDrag } from '../src/clip'

const loop = { start: 5, end: 15 }, bounds = { left: 10, width: 200 }

test('dragging a clip back through the tap threshold never seeks on release', () => {
  const drag = new ClipDrag(1, 100, 'move', loop, 20, bounds)
  expect(drag.preview(230)).toEqual({ start: 10, end: 20 })
  expect(drag.preview(99)).toEqual({ start: 4.9, end: 14.9 })
  expect(drag.preview(100)).toEqual(loop)
  expect(drag.release(100)).toBeNull()
})

test('handle previews clamp independently, then follow the original grab point without drift', () => {
  const left = new ClipDrag(1, 55, 'start', loop, 20, bounds)
  expect(left.preview(230)).toEqual({ start: 14, end: 15 })
  expect(left.preview(-20)).toEqual({ start: 0, end: 15 })
  expect(left.release(75)).toEqual({ start: 7, end: 15 })
  const right = new ClipDrag(2, 160, 'end', loop, 20, bounds)
  expect(right.preview(40)).toEqual({ start: 5, end: 6 })
  expect(right.release(230)).toEqual({ start: 5, end: 20 })
  expect(loop).toEqual({ start: 5, end: 15 })
})

test('taps seek from the press point even inside a grip and across minor edge jitter', () => {
  expect(new ClipDrag(1, 100, 'move', loop, 20, bounds).release(101)).toBeCloseTo(9)
  expect(new ClipDrag(1, 60, 'start', loop, 20, bounds).release(60)).toBe(5)
  expect(new ClipDrag(1, 61, 'start', loop, 20, bounds).release(59)).toBeCloseTo(5.1)
  expect(new ClipDrag(1, 159, 'end', loop, 20, bounds).release(161)).toBeCloseTo(14.9)
})

test('outside taps reposition the loop except on the outer part of a grip', () => {
  expect(new ClipDrag(1, 15, 'move', loop, 20, bounds).release(15)).toEqual({ start: 0, end: 10 })
  expect(new ClipDrag(1, 59, 'start', loop, 20, bounds).release(61)).toBeNull()
  expect(new ClipDrag(1, 160, 'end', loop, 20, bounds).release(159)).toBeNull()
})

test('a short loop resizes from the grab point and reversing a drag never seeks', () => {
  const short = { start: 5, end: 6 }
  const left = new ClipDrag(1, 16, 'start', short, 100, bounds)
  expect(left.preview(14)).toBeNull()
  expect(left.preview(13)).toEqual({ start: 3.5, end: 6 })
  expect(left.release(15)).toEqual({ start: 4.5, end: 6 })
  const right = new ClipDrag(2, 21.5, 'end', short, 100, bounds)
  expect(right.preview(25.5)).toEqual({ start: 5, end: 8 })
  expect(right.release(21.5)).toBeNull()
  expect(new ClipDrag(3, 21.5, 'end', short, 100, bounds).release(25.5)).toEqual({ start: 5, end: 8 })
})

test('a full-track loop seeks on inside taps but not on an outside grip or a clamped drag', () => {
  const full = { start: 0, end: 20 }
  expect(new ClipDrag(1, 9, 'start', full, 20, bounds).release(10)).toBeNull()
  expect(new ClipDrag(1, 11, 'start', full, 20, bounds).release(11)).toBeCloseTo(0.1)
  expect(new ClipDrag(1, 209, 'end', full, 20, bounds).release(209)).toBeCloseTo(19.9)
  expect(new ClipDrag(1, 100, 'move', full, 20, bounds).release(150)).toBeNull()
})
