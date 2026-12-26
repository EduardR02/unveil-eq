import { expect, test } from 'bun:test'
import { questionMatch } from '../src/balanceMatch'
import { center, contour, present } from '../src/directions'
import { propose } from '../src/inference'

const limits = [undefined, 8000, 9000, 11000, 14000, 20000]
function line(hz: number, kind: 'low' | 'high' | 'bell', width: number, upperHz?: number, gain = 5) {
  const axis = contour(hz, kind, width)
  center(axis, upperHz)
  return present(axis, gain, 0)
}

test('Adaptive makes way for Off only when nothing but the bass changes', () => {
  for (const upperHz of limits) {
    // Bass and sub-bass, at either order, size and common gain.
    for (const [hz, width] of [[140, 3.2], [60, 4.8]]) {
      for (const gain of [-7, 3, 5.2]) {
        const shelf = line(hz, 'low', width, upperHz, gain)
        expect(questionMatch('adaptive', shelf, upperHz)).toBe('off')
        expect(questionMatch('adaptive', shelf.map(db => db + 2), upperHz)).toBe('off')
      }
    }
    // So are deep bass alone, and deep bass against kick drum.
    const kick = line(105, 'bell', 5, upperHz)
    expect(questionMatch('adaptive', kick, upperHz)).toBe('off')
    expect(questionMatch('adaptive', line(60, 'low', 4.8, upperHz).map((db, i) => db - kick[i]), upperHz)).toBe('off')
    // A higher shelf, bells and treble change something else as well.
    for (const other of [line(350, 'low', 3.2, upperHz), line(632, 'low', 0.8, upperHz),
      line(300, 'bell', 3.6, upperHz), line(2100, 'bell', 3, upperHz), line(4100, 'high', 4, upperHz), Array(961).fill(3)]) {
      expect(questionMatch('adaptive', other, upperHz)).toBe('adaptive')
    }
    const opposed = line(60, 'low', 4.8, upperHz).map((db, i) => db - line(4100, 'high', 4, upperHz)[i])
    expect(questionMatch('adaptive', opposed, upperHz)).toBe('adaptive')
  }
})

test('the opening bass round plays without matching, the treble round with it', () => {
  for (const upperHz of limits) for (let seed = 0; seed < 6; seed++) {
    const first = propose([], seed, upperHz).direction
    expect(questionMatch('adaptive', first, upperHz)).toBe('off')
    // Nothing above the bass moves.
    const rest = first.slice(450, 750)
    expect(Math.max(...rest) - Math.min(...rest)).toBeLessThan(0.3)
    for (const value of [0, 0.8]) {
      const second = propose([{ direction: first, value, balance: { version: 3, upperHz } }], seed, upperHz).direction
      expect(questionMatch('adaptive', second, upperHz)).toBe('adaptive')
    }
  }
})

test('a picked mode wins, and so does another default', () => {
  const bass = line(140, 'low', 3.2), treble = line(4100, 'high', 4)
  for (const mode of ['full', 'off', 'manual'] as const) {
    expect(questionMatch(mode, bass)).toBe(mode)
    expect(questionMatch(mode, treble)).toBe(mode)
  }
  for (const mode of ['adaptive', 'full', 'off', 'manual'] as const) {
    expect(questionMatch('adaptive', bass, undefined, mode)).toBe(mode)
    expect(questionMatch('off', treble, undefined, mode)).toBe(mode)
  }
})
