import { expect, test } from 'bun:test'
import { useState } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { useRefinementPreview } from '../src/BalanceRefinement'
import { add, flat, hz, type Curve } from '../src/grid'
import { focusDirection, preference, type Choice } from '../src/inference'
import { idCurve } from '../src/session'
import { limitEQ } from '../src/upperEQ'

const before: Choice[] = [
  { direction: focusDirection('high', 1), value: 0.6, balance: { version: 3 } },
  { direction: focusDirection('low', 0), value: -0.3, fineTune: true },
]

test('switching B → A → B preserves the sweep, later fine tuning and manual filters above the EQ limit', () => {
  const correction = flat().map((_, i) => -3 * Math.exp(-8 * Math.log2(hz(i) / 2700) ** 2))
  const compensation = flat().map((_, i) => 1.5 / (1 + (1200 / hz(i)) ** 4))
  const manual = flat().map((_, i) => 4 / (1 + (9000 / hz(i)) ** 4))
  const upperHz = 10000
  const mix = (learned: Curve) => add(add(correction, limitEQ(add(learned, compensation), upperHz)), manual)
  const current = mix(preference([...before, { direction: focusDirection('mid', 1), value: 0.5, fineTune: true }]))
  const saved = current.slice()
  const heard: Curve[] = []
  function Probe() {
    const [step, advance] = useState(0)
    const { pair, preview, select } = useRefinementPreview(before, current, correction, compensation, manual, upperHz)
    heard.push(preview ?? pair!.b.curve)
    if (step < 2) {
      select(step === 0 ? 0 : 1)
      advance(step + 1)
    }
    return null
  }
  renderToStaticMarkup(<Probe />)
  expect(heard).toEqual([saved, mix(preference(before)), saved])
  expect(current).toEqual(saved)
})

test('leaving a Before preview for a sweep check or another stage returns immediately to the saved mix', () => {
  const saved = flat(), heard: Curve[] = []
  function Probe() {
    const [step, advance] = useState(0)
    const { preview, select } = useRefinementPreview(step === 2 ? undefined : before, saved, idCurve, idCurve, null)
    heard.push(preview ?? saved)
    if (step === 0) select(0)
    if (step < 3) advance(step + 1)
    return null
  }
  renderToStaticMarkup(<Probe />)
  expect(heard).toEqual([saved, preference(before), saved, saved])
})
