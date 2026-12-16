import { expect, test } from 'bun:test'
import { focusDirection, preference, rangeDirection } from '../src/inference'
import { fresh, key, load } from '../src/session'

test('plot undo keeps the selected frequencies and the exact audition alongside older choices', () => {
  const range = { lowHz: 800.2, highHz: 1200.4 }
  const choices = [
    { direction: focusDirection('low', 0), value: 0.6 },
    { direction: rangeDirection(range.lowHz, range.highHz, 18), value: -0.75, range },
  ]
  const saved = JSON.stringify({ ...fresh(), choices, balanceEnd: 1, resume: 'Balance' })
  const restored = load({ getItem: name => name === key ? saved : null })
  expect(restored.choices[1].range).toEqual(range)
  expect(restored.balanceEnd).toBe(1)
  expect(preference(restored.choices)).toEqual(preference(choices))
  expect(preference(restored.choices.slice(0, -1))).toEqual(preference(choices.slice(0, -1)))
})

test('invalid plot metadata does not discard the tuning or a manual finish at zero', () => {
  const choice = { direction: rangeDirection(20, 200, 3), value: 0.5 }
  for (const range of [null, { lowHz: 20, highHz: 19 }, { lowHz: 300, highHz: 30000 }, { lowHz: '20', highHz: 200 }]) {
    const saved = JSON.stringify({ ...fresh(), balanceEnd: 0, choices: [{ ...choice, range }] })
    const restored = load({ getItem: name => name === key ? saved : null })
    expect(restored.balanceEnd).toBe(0)
    expect(restored.choices[0].range).toBeUndefined()
    expect(preference(restored.choices)).toEqual(preference([choice]))
  }
})
