import { expect, spyOn, test } from 'bun:test'
import { baseline } from '../src/baseline'
import { N } from '../src/grid'
import { fresh, load, type Session } from '../src/session'
import { matchesAutoEq, modelPreset, replaceStartingEQ, restorablePreset, startingLabel } from '../src/startingEQ'

function reopen(session: Session) {
  return load({ getItem: () => JSON.stringify(session) })
}

test('choosing a model without starting EQ remembers its name across reloads', () => {
  const session = reopen({ ...fresh(), ...modelPreset('Apple AirPods 2') })
  expect(session.name).toBe('Apple AirPods 2')
  expect(session.base).toEqual([])
  expect(session.startingTarget).toBeUndefined()
  expect(startingLabel(session)).toBe('No starting EQ')
})

test('turning Diamond off and back on preserves the model, exact curve and listening history', () => {
  const session = { ...fresh(), ...modelPreset('HIFIMAN Ananda Nano') }
  session.marks.push({ lo: 1200, hi: 1300, db: -3, pass: 1, excluded: false })
  session.choices.push({ direction: Array(N).fill(2), value: 0.6 })
  const preset = { name: session.name, base: Array(N).fill(-1.125), startingTarget: 'Diamond' as const }
  const diamond = { ...session, ...replaceStartingEQ(session, preset) }
  const off = reopen({ ...diamond, ...replaceStartingEQ(diamond, modelPreset(session.name)) })
  expect(off.base).toEqual([])
  expect(off.name).toBe(session.name)
  expect(off.startingTarget).toBeUndefined()
  const previous = restorablePreset(off, off.name)
  expect(previous).toEqual(preset)
  const restored = { ...off, ...replaceStartingEQ(off, previous!) }
  expect(restored.base).toEqual(preset.base)
  expect(startingLabel(restored)).toBe('PEQdB Diamond')
  expect(restored.originalEQ).toBeUndefined()
  expect(restored.marks).toEqual(session.marks)
  expect(restored.choices).toEqual(session.choices)
})

test('old untagged EQs must match the saved curve as well as the model name', async () => {
  const local = spyOn(globalThis, 'fetch').mockImplementation(async input => {
    if (input !== './autoeq.txt' && input !== './autoeq.bin') throw new Error(`Unexpected request: ${input}`)
    return new Response(Bun.file(new URL(`../public/${input}`, import.meta.url)))
  })
  try {
    const name = 'HIFIMAN Ananda Nano'
    const saved = Array.from(await baseline(name))
    expect(await matchesAutoEq(name, saved)).toBe(true)
    saved[0] += 0.1
    expect(await matchesAutoEq(name, saved)).toBe(false)
  } finally {
    local.mockRestore()
  }
})

test('a recognized old AutoEq correction survives Diamond and As is without stacking', () => {
  const model = reopen({ ...fresh(), name: 'Model', base: Array(N).fill(1) })
  const diamond = { ...model, ...replaceStartingEQ(model, { name: model.name, base: Array(N).fill(2), startingTarget: 'Diamond' }, 'AutoEq') }
  expect(diamond.base[0]).toBe(2)
  const off = reopen({ ...diamond, ...replaceStartingEQ(diamond, modelPreset(model.name)) })
  expect(off.base).toEqual([])
  const restored = { ...off, ...replaceStartingEQ(off, off.originalEQ!) }
  expect(restored.base).toEqual(model.base)
  expect(restored.startingTarget).toBe('AutoEq')
  expect(startingLabel(restored)).toBe('Saved AutoEq')
  expect(restored.originalEQ).toBeUndefined()
})

test('opting out of an untagged session EQ never treats its filename as a model', () => {
  const saved = { name: 'my old adjustment.cfg', base: Array(N).fill(0.4375) }
  const session = reopen({ ...fresh(), ...saved })
  expect(startingLabel(session)).toBe('Saved EQ')
  const off = reopen({ ...session, ...replaceStartingEQ(session, modelPreset('')) })
  expect(off.name).toBe('')
  expect(off.base).toEqual([])
  const previous = restorablePreset(off, '')
  expect(previous).toEqual(saved)
  const restored = replaceStartingEQ(off, previous!)
  expect(restored.name).toBe(saved.name)
  expect(restored.base).toEqual(saved.base)
  expect(restored.startingTarget).toBeUndefined()
  expect(restored.originalEQ).toBeUndefined()
})

test('a saved file is not a model preset, even if its name matches the chosen headphones', () => {
  const name = 'HIFIMAN Ananda Nano'
  const session = reopen({ ...fresh(), ...modelPreset(name), originalEQ: { name, base: Array(N).fill(3) } })
  expect(restorablePreset(session, name)).toBeUndefined()
  expect(session.originalEQ?.base[0]).toBe(3)
})
