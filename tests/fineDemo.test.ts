import { expect, test } from 'bun:test'
import { marks, scripts } from '../src/fineDemoScript'

const times = (length: number) => Array.from({ length: Math.round(length * 60) + 1 }, (_, i) => i / 60)

test('a mark only moves between its full strength and off, and all end weaker than they were', () => {
  const { length, moment } = scripts.all
  for (const t of times(length)) for (const strength of moment(t).strengths) {
    expect(strength).toBeGreaterThanOrEqual(0)
    expect(strength).toBeLessThanOrEqual(1)
  }
  expect(moment(0).strengths).toEqual(marks.map(() => 1))
  for (const strength of moment(length).strengths) expect(strength).toBeCloseTo(.65)
})

test('each half says its own sentences, and a still picture belongs to its sentence', () => {
  expect(scripts.all.lines.map(line => line.text)).toEqual([...scripts.range.lines, ...scripts.marks.lines].map(line => line.text))
  for (const { length, lines, moment } of Object.values(scripts)) {
    expect([...new Set(times(length).map(t => moment(t).line))]).toEqual(lines.map((_, i) => i))
    for (const [i, { still }] of lines.entries()) expect(moment(still).line).toBe(i)
    expect(moment(0).shown + moment(length).shown).toBe(0)
  }
})
