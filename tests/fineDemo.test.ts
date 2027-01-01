import { expect, test } from 'bun:test'
import { kept, marks, scripts } from '../src/fineDemoScript'

const times = (length: number) => Array.from({ length: Math.round(length * 60) + 1 }, (_, i) => i / 60)

test('a mark only moves between its full strength and off, and only the natural ones end weaker', () => {
  for (const { length, moment } of [scripts.all, scripts.marks]) {
    for (const t of times(length)) for (const strength of moment(t).strengths) {
      expect(strength).toBeGreaterThanOrEqual(0)
      expect(strength).toBeLessThanOrEqual(1)
    }
    for (const [i, { own }] of marks.entries()) expect(moment(length).strengths[i]).toBeCloseTo(own ? kept : 1)
  }
})

test('the range never jumps and stays on the graph', () => {
  const { length, moment } = scripts.range
  let before = moment(0)
  for (const t of times(length)) {
    const now = moment(t)
    expect(now.lo).toBeGreaterThan(0)
    expect(now.hi).toBeLessThan(1)
    for (const edge of ['lo', 'hi'] as const) expect(Math.abs(now[edge] - before[edge])).toBeLessThan(.03)
    before = now
  }
})

test('each chapter says its own sentences, and a still picture belongs to its sentence', () => {
  expect(scripts.all.lines.map(line => line.text)).toEqual([...scripts.marks.lines, ...scripts.range.lines].map(line => line.text))
  for (const { length, lines, moment } of Object.values(scripts)) {
    expect([...new Set(times(length).map(t => moment(t).line))]).toEqual(lines.map((_, i) => i))
    for (const [i, { still }] of lines.entries()) expect(moment(still).line).toBe(i)
    expect(moment(0).shown + moment(length).shown).toBe(0)
  }
})
