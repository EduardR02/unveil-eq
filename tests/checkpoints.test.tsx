import { expect, test } from 'bun:test'
import { useMemo, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { preferenceLayer, useComparison, type Comparison } from '../src/CompareEQ'
import { add, flat, hz, type Curve } from '../src/grid'
import { preference, type Choice } from '../src/inference'
import { idCurve } from '../src/session'
import { limitEQ } from '../src/upperEQ'

const bell = (center: number, gain: number) => flat().map((_, i) => gain * Math.exp(-4 * Math.log2(hz(i) / center) ** 2))
const rounds = [70, 2600, 340, 1400, 6000, 160, 800, 3900, 480].map((center, i): Choice => ({
  direction: Array.from(bell(center, 5)), value: i % 2 ? -0.6 : 0.6, balance: { version: 3 },
}))

type Step = { choices: Choice[]; trying?: boolean; diamond?: Curve; next?: (state: Comparison) => void }
type Layers = { correction?: Curve; baseline?: Curve; compensation?: Curve; upperHz?: number; manual?: Curve; stereo?: Curve }

// Render-phase updates let the same studio keep its selections across the steps.
function compare(steps: Step[], { correction = idCurve, baseline, compensation = idCurve, upperHz, manual, stereo }: Layers = {}) {
  const states: Comparison[] = []
  function Probe() {
    const [i, advance] = useState(0)
    const { choices, trying, diamond, next } = steps[i]
    const preferred = useMemo(() => preferenceLayer(preference(choices), compensation, upperHz), [choices])
    const state = useComparison(correction, preferred, manual ?? null, null, baseline ?? null,
      () => { if (trying) throw Error('Adding an EQ in Try EQs must not navigate') }, 'both', false, true, stereo,
      trying ? null : undefined, { choices, upperHz }, compensation, diamond)
    states.push(state)
    next?.(state)
    if (i + 1 < steps.length) advance(i + 1)
    return null
  }
  renderToStaticMarkup(<Probe />)
  return states
}

const selected = ({ profiles, pair }: Comparison) => pair.map(i => profiles[i].name)
const available = ({ profiles }: Comparison) => profiles.filter(p => p.curve).map(p => p.name)

test('PEQdB Diamond names the starting sound, or the tuning itself when nothing changed', () => {
  const diamond = bell(600, 3)
  const [unchanged, tuned] = compare([{ choices: [], diamond }, { choices: rounds, diamond }],
    { baseline: diamond, correction: diamond })
  expect(available(unchanged)).toEqual(['Original', 'PEQdB Diamond'])
  expect(selected(unchanged)).toEqual(['Original', 'PEQdB Diamond'])
  expect(selected(tuned)).toEqual(['PEQdB Diamond', 'Your tuning'])
  expect(available(tuned)).not.toContain('Starting EQ')
  expect(tuned.profiles[tuned.pair[0]].curve).toEqual(diamond)
})

test('a late PEQdB Diamond reference leaves stereo playback intact and plays without any tuning layers', () => {
  const diamond = bell(200, 3), stereo = bell(100, 1)
  const correction = add(diamond, bell(800, -4)), manual = bell(3000, 2)
  const [before, ready] = compare([{ choices: rounds }, { choices: rounds, diamond }],
    { baseline: diamond.slice(), correction, stereo, manual })
  expect(selected(ready)).toEqual(['Starting EQ', 'Your tuning'])
  expect(ready.pair).toBe(before.pair)
  for (const i of ready.pair) {
    expect(ready.profiles[i].curve).toBe(before.profiles[i].curve)
    expect(ready.profiles[i].right).toBe(before.profiles[i].right)
  }
  const reference = ready.profiles.find(p => p.name === 'PEQdB Diamond')!
  expect(reference.curve).toEqual(diamond)
  expect(reference.right).toBeUndefined()
})

test('a model alone can be heard against Original and a file can be paired with PEQdB Diamond', () => {
  const diamond = bell(2000, -3), file = { name: 'Other', curve: bell(120, 4) }
  const [model, added, paired] = compare([
    { choices: [], diamond, next: state => state.onImport!(file) },
    { choices: [], diamond, next: state => state.setPair([state.pair[0], state.profiles.findIndex(p => p.name === 'PEQdB Diamond')]) },
    { choices: [], diamond },
  ])
  expect(selected(model)).toEqual(['Original', 'PEQdB Diamond'])
  expect(selected(added)).toEqual(['Other', 'Original'])
  expect(selected(paired)).toEqual(['Other', 'PEQdB Diamond'])
})

test('earlier rounds replay only their guided answers, keeping every Fine tune edit and the current stereo mix', () => {
  const first = { direction: Array.from(bell(200, 3)), value: 0.6, fineTune: true }
  const middle = { direction: Array.from(bell(900, 2)), value: -0.8, fineTune: true }
  const last = { direction: Array.from(bell(11000, 4)), value: 0.5, fineTune: true }
  const choices = [...rounds.slice(0, 2), first, ...rounds.slice(2, 5), middle, ...rounds.slice(5), last]
  const baseline = bell(13000, 2), correction = add(baseline, bell(550, -3)), compensation = bell(7000, 1.5)
  const manual = bell(12000, -4), stereo = bell(100, 1), upperHz = 8000
  const [state] = compare([{ choices }], { correction, baseline, compensation, upperHz, manual, stereo })
  expect(selected(state)).toEqual(['Starting EQ', 'Your tuning'])
  function check(name: string, history: Choice[]) {
    const profile = state.profiles.find(p => p.name === name)!
    const learned = limitEQ(add(preference(history), compensation), upperHz)
    const mean = add(add(correction, learned), manual)
    expect(profile.curve).toEqual(add(mean, stereo))
    expect(profile.right).toEqual(mean.map((db, i) => db - stereo[i]))
  }
  check('Before Balance', [first, middle, last])
  check('Balance · 4 rounds', [...rounds.slice(0, 2), first, ...rounds.slice(2, 4), middle, last])
  check('Balance · 8 rounds', [...choices.slice(0, -2), last])
  check('Your tuning', choices)
})

test('checkpoints omit legacy-only histories, duplicates and rounds that made no further change', () => {
  const untagged = rounds.map(({ direction, value }, i) => ({ direction, value: i < 4 ? value : null }))
  const [legacy, resumed] = compare([{ choices: untagged }, { choices: [...untagged.slice(0, 8), rounds[8]] }])
  expect(available(legacy)).toEqual(['Original', 'Your tuning'])
  expect(available(resumed)).toEqual(['Original', 'Your tuning', 'Balance · 4 rounds'])
})

test('adding a file in Try EQs and undoing rounds never reassigns a selected checkpoint to another sound', () => {
  const diamond = bell(600, 3)
  const [, trying, added, back, shorter, undone] = compare([
    { choices: rounds, next: ({ profiles, setPair }) => setPair([
      profiles.findIndex(p => p.name === 'Balance · 4 rounds'),
      profiles.findIndex(p => p.name === 'Balance · 8 rounds'),
    ]) },
    { choices: rounds, trying: true, next: state => state.onImport!({ name: 'Other', curve: bell(300, 2) }) },
    { choices: rounds, trying: true },
    { choices: rounds, diamond, next: state => state.setPair([state.profiles.findIndex(p => p.name === 'Other'), state.pair[0]]) },
    { choices: rounds.slice(0, 7) },
    { choices: rounds.slice(0, 4) },
  ])
  expect(available(trying)).toEqual(['Original', 'Your tuning'])
  expect(selected(added)).toEqual(['Other', 'Your tuning'])
  expect(selected(back)).toEqual(['Balance · 4 rounds', 'Balance · 8 rounds'])
  expect(selected(shorter)).toEqual(['Other', 'Balance · 4 rounds'])
  expect(selected(undone)).toEqual(['Original', 'Your tuning'])
})
