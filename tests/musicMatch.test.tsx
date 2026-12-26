import { expect, test } from 'bun:test'
import { useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { focusDirection } from '../src/inference'
import type { MatchMode } from '../src/loudness'
import { useMatchMode } from '../src/Music'

const bass = focusDirection('low', 0), treble = focusDirection('high', 0)
type Step = { round: number; question?: number[]; pick?: MatchMode }

// Keep one listener mounted through the questions, including a return via Undo.
function listen(initial: MatchMode, steps: Step[]) {
  const modes: MatchMode[] = []
  const storage: Record<string, MatchMode> = { 'eq.musicMatchMode': initial }
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  function Probe() {
    const [i, advance] = useState(0)
    const { round, question, pick } = steps[i]
    const { matchMode, chooseMatch } = useMatchMode(round, question)
    modes.push(matchMode)
    if (pick) chooseMatch(pick)
    if (i + 1 < steps.length) advance(i + 1)
    return null
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: {
    getItem: (key: string) => storage[key] ?? null,
    setItem: (key: string, value: MatchMode) => { storage[key] = value },
  } })
  try {
    renderToStaticMarkup(<Probe />)
    return { modes, stored: storage['eq.musicMatchMode'] }
  } finally {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else Reflect.deleteProperty(globalThis, 'localStorage')
  }
}

test('one Adaptive pick on bass applies now and restores the default outside this question', () => {
  for (const initial of ['full', 'manual', 'off'] as const) {
    expect(listen(initial, [
      { round: 0, question: bass, pick: 'adaptive' },
      { round: 0, question: bass },
      { round: 1, question: treble },
      { round: 2, question: bass },
      { round: 0, question: [...bass] },
      { round: 0, question: focusDirection('low', 2) },
    ])).toEqual({ modes: [initial, 'adaptive', 'adaptive', 'off', 'adaptive', 'off'], stored: 'adaptive' })
  }
})

test('Adaptive and Off on bass stay local; Full and Manual persist across questions', () => {
  expect(listen('adaptive', [
    { round: 0, question: bass, pick: 'adaptive' },
    { round: 0, question: bass, pick: 'off' },
    { round: 0, question: bass },
    { round: 1, question: treble },
  ])).toEqual({ modes: ['off', 'adaptive', 'off', 'adaptive'], stored: 'adaptive' })
  for (const pick of ['full', 'manual'] as const) {
    expect(listen('adaptive', [
      { round: 0, question: bass, pick },
      { round: 0, question: bass },
      { round: 1, question: treble },
      { round: 2, question: bass },
    ])).toEqual({ modes: ['off', pick, pick, pick], stored: pick })
  }
})
