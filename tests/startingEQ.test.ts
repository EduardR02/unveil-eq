import { expect, spyOn, test } from 'bun:test'
import { baseline } from '../src/baseline'
import { at, flat, N } from '../src/grid'
import { fresh, load, sweepCurve, type Session } from '../src/session'
import { changeStartingEQ, initialLibrary, recover } from '../src/sessions'
import { importedPreset, matchesAutoEq, modelPreset, replaceStartingEQ, restorablePreset, sameBase, startingLabel } from '../src/startingEQ'
import { channels, musicProfile } from '../src/musicProfile'
import { reviewedLayers } from '../src/sweepReview'
import { reviewPair } from '../src/reviewRound'
import { previewEQ } from '../src/upperEQ'

function reopen(session: Session) {
  return load({ getItem: () => JSON.stringify(session) })
}

test('Protect and the upper limit leave an imported EQ intact during Sweep, review and Balance', () => {
  const preset = importedPreset('GraphicEQ: 20 0; 320 0; 5120 0; 6400 -6; 7680 0; 10240 3; 20480 3', '')
  const session = reopen({ ...fresh(), ...preset, sweepMode: 'partial', upperHz: 8000, marks: [
    { lo: 260, hi: 390, db: -4, excluded: false, pass: 1 },
    { lo: 5120, hi: 7680, db: 0, excluded: true, pass: 1 },
    { lo: 9000, hi: 12000, db: -5, excluded: false, pass: 1 },
  ] })
  const base = new Float64Array(session.base)
  const sweep = sweepCurve(session, base, session.marks)
  const music = reviewedLayers(session, base, session.upperHz).correction
  const pair = reviewPair(session, [0], flat(), null)
  const balance = previewEQ(music, flat(), Array.from(base), 1, session.upperHz)
  for (const curve of [sweep, music, pair.a.curve, pair.b.curve]) {
    expect(at(curve, 6400)).toBe(at(base, 6400))
    expect(at(curve, 10240)).toBe(3)
  }
  expect(at(balance, 10240)).toBe(3)
  expect(at(music, 320)).toBeGreaterThan(at(sweep, 320))
  expect(at(music, 320)).toBeLessThan(-1)
  expect(at(pair.a.curve, 320)).toBe(0)
  expect(at(pair.b.curve, 320)).toBeCloseTo(at(reviewedLayers({ ...session, sweepMode: 'full' }, base, session.upperHz).correction, 320))
})

test('fixed channel differences survive shared edits, session restore and changing preset', () => {
  const text = 'Channel: L\nPreamp: -1 dB\nFilter: ON PK Fc 320 Hz Gain 4 dB Q 2\nChannel: R\nPreamp: -3 dB'
  const original = musicProfile(text)
  const preset = importedPreset(text, 'Model')
  const s = reopen({ ...fresh(), ...preset, fit: { rate: 48000, mode: 'split' } })
  expect(sameBase(s, { ...preset, stereo: preset.stereo!.map(x => -x) })).toBe(false)
  const edited = channels(Float64Array.from(s.base, gain => gain - 2), s.stereo)
  expect(at(edited.curve, 320)).toBeCloseTo(at(original.curve, 320) - 2)
  expect(at(edited.right!, 320)).toBeCloseTo(at(original.right!, 320) - 2)
  const off = reopen({ ...s, ...replaceStartingEQ(s, modelPreset('Model')) })
  expect(off.stereo).toBeUndefined()
  expect(off.fit.mode).toBe('balanced')
  const restored = recover(initialLibrary(off), off.originalEQ!).active.session
  expect(restored.stereo).toEqual(preset.stereo)
  const next = changeStartingEQ(initialLibrary(s), modelPreset('Model'), false)
  expect(next.active.session.fit.mode).toBe('balanced')
  expect(next.active.session.stereo).toBeUndefined()
  expect(next.others[0].session.fit.mode).toBe('split')
  expect(() => reopen({ ...s, stereo: [1] })).toThrow()
  expect(() => importedPreset('Channel: R\nFilter: ON PK Fc 320 Hz Gain 40 dB Q 1', '')).toThrow()
})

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

test('overlapping protected spots match between Sweep and Music for an imported EQ', () => {
  const preset = importedPreset('Filter: ON PK Fc 2000 Hz Gain -3 dB Q 1', '')
  const marks = [
    { lo: 1000, hi: 4000, db: -6, excluded: false, pass: 1 },
    { lo: 1500, hi: 2200, db: 0, excluded: true, pass: 1 },
    { lo: 2200, hi: 3000, db: 0, excluded: true, pass: 1 },
  ]
  const session = reopen({ ...fresh(), ...preset, sweepMode: 'full', marks })
  const base = new Float64Array(session.base)
  const sweep = sweepCurve(session, base, session.marks)
  const music = reviewedLayers(session, base, session.upperHz).correction
  expect(Array.from(sweep)).toEqual(Array.from(music))
})

test('replacing one unnamed imported EQ with another still offers Restore for the original', () => {
  const first = importedPreset('Filter: ON PK Fc 200 Hz Gain 2 dB Q 1', '')
  const second = importedPreset('Filter: ON PK Fc 1000 Hz Gain -2 dB Q 1', '')
  const a = reopen({ ...fresh(), ...first })
  const b = reopen({ ...a, ...replaceStartingEQ(a, second) })
  expect(restorablePreset(b, '')).toEqual(first)
  expect(restorablePreset(b, null)).toBeUndefined()
})
