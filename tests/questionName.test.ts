import { expect, test } from 'bun:test'
import { hz, N } from '../src/grid'
import { center } from '../src/directions'
import { focusDirection } from '../src/inference'
import { questionName } from '../src/questionName'

const bass = (f: number) => 1 / (1 + (f / 120) ** 3)
const treble = (f: number) => 1 / (1 + (4000 / f) ** 4)
const bell = (at: number, octaves = 0.5) => (f: number) => Math.exp(-((Math.log2(f / at) / octaves) ** 2))
function name(db: (f: number) => number, upperHz?: number) {
  const line = new Float64Array(N).map((_, i) => db(hz(i)))
  center(line, upperHz)
  // Neither the order of A and B nor the size of the change may show.
  const names = new Set([1, -1, 0.3].map(gain => questionName(line.map(x => gain * x), upperHz)))
  expect(names.size).toBe(1)
  return [...names][0]
}

test('names the region that changes, not the rest that moves with it', () => {
  expect(name(bass)).toBe('Bass')
  expect(name(treble)).toBe('Treble')
  expect(name(bell(700, 2))).toBe('Mids')
  expect(name(bell(3000))).toBe('Upper mids, around 3 kHz')
  expect(name(bell(100))).toBe('Bass, around 100 Hz')
  expect(name(f => 1 / (1 + (f / 50) ** 6))).toBe('Bass, below 50 Hz')
  expect(name(f => 1 / (1 + (9000 / f) ** 8))).toBe('Treble, above 9 kHz')
})

test('names two only when both are big', () => {
  expect(name(f => bass(f) - treble(f))).toBe('Bass and treble')
  expect(name(f => bass(f) + 0.8 * bell(3000)(f))).toBe('Bass and upper mids')
  expect(name(f => bass(f) - 0.4 * treble(f))).toBe('Bass')
  expect(name(f => bell(3000, 0.4)(f) - bell(6000, 0.4)(f))).toBe('Around 3 and 6 kHz')
  expect(name(f => bell(700, 0.4)(f) - bell(1500, 0.4)(f))).toBe('Mids, around 700 Hz and 1.5 kHz')
})

test('a hearing limit does not count as a change', () => {
  for (const upperHz of [6000, 8000, 14000]) {
    expect(name(bass, upperHz)).toBe('Bass')
    expect(name(bell(1000), upperHz)).toBe('Mids, around 1 kHz')
  }
  expect(name(treble, 12000)).toStartWith('Treble')
})

test('agrees with the presets in Fine tune', () => {
  const names = (['low', 'mid', 'high'] as const).map(kind => [0, 1, 2].map(seed => questionName(focusDirection(kind, seed)).split(',')[0]))
  expect(names).toEqual([['Bass', 'Bass', 'Bass'], ['Low mids', 'Mids', 'Upper mids'], ['Treble', 'Treble', 'Treble']])
})
