import { expect, test } from 'bun:test'
import { useMemo, useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { unrefined } from '../src/balanceFlow'
import { useComparison, type Comparison } from '../src/CompareEQ'
import { add, flat, hz, type Curve } from '../src/grid'
import { preference, type Choice } from '../src/inference'
import { idCurve } from '../src/session'
import { limitEQ } from '../src/upperEQ'

const bell = (center: number, gain: number) => flat().map((_, i) => gain * Math.exp(-4 * Math.log2(hz(i) / center) ** 2))
const rounds = [70, 2600, 340, 1400, 6000, 160, 800, 3900, 480].map((center, i): Choice => ({
  direction: Array.from(bell(center, 5)), value: i % 2 ? -0.6 : 0.6, balance: { version: 3 },
}))

type Step = { choices: Choice[]; trying?: boolean; diamond?: Curve; next?: (state: Comparison) => void }
type Layers = { correction?: Curve; baseline?: Curve; upperHz?: number; manual?: Curve; stereo?: Curve }

// Render-phase updates let the same studio keep its selections across the steps.
function compare(steps: Step[], { correction = idCurve, baseline, upperHz, manual, stereo }: Layers = {}) {
  const states: Comparison[] = []
  function Probe() {
    const [i, advance] = useState(0)
    const { choices, trying, diamond, next } = steps[i]
    const preferred = useMemo(() => limitEQ(preference(choices), upperHz), [choices])
    const before = useMemo(() => {
      const answers = unrefined(choices)
      return answers ? limitEQ(preference(answers), upperHz) : null
    }, [choices])
    const state = useComparison(correction, preferred, manual ?? null, null, baseline ?? null,
      () => { if (trying) throw Error('Adding an EQ in Try EQs must not navigate') }, 'both', false, true, stereo,
      trying ? null : undefined, diamond, before)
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

test('extra Balance comparisons can be left out, with everything else as it is now', () => {
  const extra = (refine: 'step' | 'end', value: number): Choice => ({ ...rounds[4], value, balance: { version: 3, refine } })
  const hand: Choice = { direction: Array.from(bell(1900, 4)), value: 0.5, fineTune: true }
  const layers = { correction: bell(5000, -3), manual: bell(90, 2), upperHz: 12000 }
  const kept = [...rounds, hand, extra('step', 0.5), extra('end', 0.4), hand]
  const open = [...rounds, extra('step', 0.7)]
  const [plain, finished, inRounds] = compare([{ choices: rounds }, { choices: kept }, { choices: open }], layers)
  expect(available(plain)).not.toContain('Without Balance refinement')
  const without = (state: Comparison) => state.profiles.find(p => p.name === 'Without Balance refinement')!.curve
  // The same sound as after Revert.
  const [reverted, untouched] = compare([{ choices: [...rounds, hand, hand] }, { choices: rounds }], layers)
  expect(without(finished)).toEqual(reverted.total)
  expect(without(finished)).not.toEqual(finished.total)
  expect(without(inRounds)).toEqual(untouched.total)
})
