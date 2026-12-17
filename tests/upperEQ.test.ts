import { expect, test } from 'bun:test'
import { add, at, flat, index } from '../src/grid'
import { focusDirection, preference, rangeDirection } from '../src/inference'
import { limitEQ, previewEQ } from '../src/upperEQ'
import { response } from '../src/peq'

test('listening choices leave manual shelves intact on both sides of the upper EQ limit', () => {
  const manual = response([
    { type: 'LSC', freq: 70, gain: 9, q: 1.5 },
    { type: 'HSC', freq: 12000, gain: -3, q: 0.7 },
  ], 48000)
  const upperHz = 16000
  const correction = limitEQ(flat().fill(1), upperHz)
  const history = [{ direction: focusDirection('low', 1), value: 0.7 }]
  const raw = preference(history)
  for (const direction of [focusDirection('low', 0), rangeDirection(14500, 18500, 0)]) {
    for (const value of [-1, 0.55, 1]) {
      const expected = add(correction, limitEQ(preference([...history, { direction, value }]), upperHz))
      const heard = previewEQ(correction, raw, direction, value, upperHz, manual)
      expect(heard).toEqual(add(expected, manual))
      expect(at(heard, 18500)).toBeCloseTo(at(manual, 18500), 8)
      expect(at(heard, 30) - at(expected, 30)).toBeGreaterThan(9)
    }
  }
  expect(raw).toEqual(preference(history))
})

test('boosts and cuts ease to zero even when the limit falls between samples', () => {
  for (const upperHz of [8000, 10240, 17000, 20000]) {
    for (const gain of [2.7, -4]) {
      const raw = flat().fill(gain)
      const limited = limitEQ(raw, upperHz)
      const start = upperHz / 2 ** (1 / 12)
      expect(at(limited, start)).toBe(gain)
      expect(limited.every((v, i) => i > index(start) || v === gain)).toBe(true)
      const halfway = at(limited, Math.sqrt(start * upperHz)) / gain
      expect(halfway).toBeGreaterThan(0.3)
      expect(halfway).toBeLessThan(0.7)
      expect(limited.every((v, i) => !i || Math.abs(v) <= Math.abs(limited[i - 1]))).toBe(true)
      expect(at(limited, upperHz)).toBe(0)
      expect(limited.every((v, i) => i < index(upperHz) || v === 0)).toBe(true)
      expect(limitEQ(raw)).toBe(raw)
      expect(raw).toEqual(flat().fill(gain))
    }
  }
})

test('audition matches saving the choice, including the previous preference inside the fade', () => {
  const history = [{ direction: focusDirection('high', 0), value: 1 }]
  const next = { direction: rangeDirection(14500, 19000, 0), value: -0.75 }
  const raw = preference(history)
  const saved = preference([...history, next])
  const base = flat().fill(2.7)
  for (const upperHz of [17000, undefined]) {
    const correction = limitEQ(base, upperHz)
    const preview = previewEQ(correction, raw, next.direction, next.value, upperHz)
    expect(preview).toEqual(add(limitEQ(base, upperHz), limitEQ(saved, upperHz)))
    expect(raw).toEqual(preference(history))
    expect(correction).toEqual(limitEQ(base, upperHz))
  }
})
