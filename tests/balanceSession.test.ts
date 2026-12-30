import { expect, test } from 'bun:test'
import { focusDirection, preference, propose, rangeDirection } from '../src/inference'
import { decodeSession, fresh, key, load, type Session } from '../src/session'
import { retryBalance, editSession, importSession, initialLibrary, sessionJSON } from '../src/sessions'
import { openSessions } from '../src/sessionStore'

test('Balance resumes and undoes the same measurements across legacy choices, manual edits and changed limits', () => {
  const saved: Session = { ...fresh(), seed: 3462, upperHz: 12000, resume: 'Balance', choices: [
    { direction: focusDirection('low', 1), value: -0.5 },
    { direction: focusDirection('high', 2), value: 0.43, balance: { version: 3, upperHz: 20000, support: 0.66291, tracks: [3, 'tab'] } },
    { direction: rangeDirection(200, 500, 0), value: 0.1, fineTune: true, range: { lowHz: 200, highHz: 500 } },
    { direction: focusDirection('mid', 3), value: 0, balance: { version: 3, upperHz: 8000, support: 1 } },
    { direction: focusDirection('low', 4), value: 1, balance: { version: 3, support: 0 } },
    { direction: focusDirection('high', 6), value: -0.33, balance: { version: 3, upperHz: 12000 } },
  ] }
  const empty = initialLibrary(fresh())
  const restored = importSession(empty, sessionJSON(initialLibrary(saved).active))
  expect(restored.active.session.resume).toBe('Balance')
  expect(restored.active.session.choices).toStrictEqual(saved.choices)
  expect(preference(restored.active.session.choices)).toEqual(preference(saved.choices))

  const previous = saved.choices.slice(0, -1)
  const edit = editSession(restored, { choices: restored.active.session.choices.slice(0, -1) })
  const undone = importSession(empty, sessionJSON(edit.active)).active.session
  expect(preference(undone.choices)).toEqual(preference(previous))
  expect(propose(undone.choices, undone.seed, undone.upperHz)).toEqual(propose(previous, saved.seed, saved.upperHz))
})

test('Retry Balance reuses a saved Sweep without changing the original tuning', () => {
  const saved: Session = { ...fresh(), seed: 3462, upperHz: 12000, balanceEnd: 1, finishedEarly: true,
    marks: [{ lo: 3200, hi: 3700, pass: 1, db: -3, excluded: false }],
    choices: [{ direction: focusDirection('low', 1), value: -0.5, balance: { version: 3, tracks: [3] } }] }
  const empty = initialLibrary(fresh())
  const original = importSession(empty, sessionJSON(initialLibrary(saved).active))
  const retry = retryBalance(original)
  const { choices, seed, upperHz } = retry.active.session
  expect(choices).toEqual([])
  const first = propose(choices, seed, upperHz)
  const edited = editSession(retry, { choices: [
    { direction: first.direction, value: -0.35, balance: { version: 3, upperHz, tracks: [4, 'tab'], support: 0.876 } },
    { direction: rangeDirection(200, 500, 0), value: 0.1, fineTune: true, range: { lowHz: 200, highHz: 500 } },
    { direction: focusDirection('high', 2), value: 0, balance: { version: 3 } },
  ] })
  const resumed = importSession(empty, sessionJSON(edited.active)).active.session
  expect(resumed.version).toBe(3)
  expect(resumed.marks).toStrictEqual(saved.marks)
  expect(resumed.balanceEnd).toBeUndefined()
  expect(resumed.choices).toStrictEqual(edited.active.session.choices)
  expect(preference(resumed.choices)).toEqual(preference(edited.active.session.choices))
  expect(propose(resumed.choices, resumed.seed, resumed.upperHz)).toEqual(propose(edited.active.session.choices, seed, upperHz))
  expect(edited.others[0].session.choices).toStrictEqual(saved.choices)
})

test('an older tuning without Balance tags loads and sounds exactly as it did', () => {
  const range = { lowHz: 200, highHz: 500 }
  const saved: Session = { ...fresh(), seed: 77, balanceEnd: 5, resume: 'Compare', choices: [
    { direction: focusDirection('low', 0), value: 0.6 },
    { direction: focusDirection('high', 5), value: -0.45 },
    { direction: rangeDirection(200, 500, 0), value: 0.8, range, fineTune: true },
    { direction: focusDirection('mid', 4), value: null },
    { direction: focusDirection('low', 2), value: 1 },
    { direction: focusDirection('low', 0), value: 1 },
  ] }
  const { choices } = importSession(initialLibrary(fresh()), sessionJSON(initialLibrary(saved).active)).active.session
  expect(choices).toStrictEqual(saved.choices)
  expect(choices.some(choice => 'balance' in choice)).toBe(false)
  const curve = preference(choices)
  // Every 1.25 octaves, as played before answers were tagged. The bass is close to its limit.
  const before = [11.664499, 11.278304, 4.04474, 1.277895, -4.270344, -4.49412, -5.857516, -5.701491, -4.459612]
  for (const [i, gain] of before.entries()) expect(curve[i * 120]).toBeCloseTo(gain, 5)

  // Carrying on adds to that sound; undoing the new answer returns to it.
  const direction = focusDirection('high', 1)
  const resumed = decodeSession({ ...saved, choices: [...choices, { direction, value: 0.4, balance: { version: 3 } }] })
  expect(preference(resumed.choices)).not.toEqual(curve)
  expect(preference(resumed.choices.slice(0, -1))).toEqual(curve)
})

test('early tagged v2 and current histories retain interleaved answers without repeating the v1 migration', () => {
  const saved: Session = { ...fresh(), version: 2, resume: 'Balance', balanceEnd: 1, choices: [
    { direction: focusDirection('low', 1), value: 0.3 },
    { direction: focusDirection('mid', 2), value: 0.5, fineTune: true },
    { direction: focusDirection('high', 3), value: -0.5, balance: { version: 3, support: 0.8, tracks: [5] } },
  ] }
  const imported = importSession(initialLibrary(fresh()), JSON.stringify(saved))
  expect(imported.active.session.version).toBe(3)
  const restored = load({ getItem: () => sessionJSON(imported.active) })
  expect(restored.choices).toStrictEqual(saved.choices)
  expect(restored.resume).toBe('Balance')
  expect(restored.balanceEnd).toBe(1)
  expect(preference(restored.choices)).toEqual(preference(saved.choices))

  const undone = editSession(imported, { choices: saved.choices.slice(0, -1) })
  const untagged = JSON.parse(sessionJSON(undone.active))
  expect(untagged.version).toBe(2)
  expect(decodeSession(untagged).choices).toStrictEqual(saved.choices.slice(0, -1))
  expect(() => decodeSession({ ...untagged, version: 3 })).toThrow()
})

test('a tuning with answers from another version is refused without changing any saved tuning', async () => {
  const answer = (version: number) => ({ direction: focusDirection('mid', version), value: 0.25, balance: { version } })
  const library = initialLibrary(decodeSession({ ...fresh(), choices: [answer(3)] }))
  const other = { ...library.active, id: 2, title: 'Other', session: { ...fresh(), choices: [answer(3), answer(4)] } }
  const before = structuredClone(library)
  expect(() => importSession(library, JSON.stringify(other.session))).toThrow()
  expect(library).toEqual(before)

  // Found in the browser's storage, it must not lead to a save that drops the others.
  const rows = [{ revision: 3, ids: [1, 2] }, library.active, other]
  const modes: (string | undefined)[] = []
  const db = { close() {}, transaction(_: string, mode?: string) {
    modes.push(mode)
    let pending = 0
    const tx = {
      oncomplete: () => {},
      onabort: () => {},
      aborted: false,
      abort() { this.aborted = true; this.onabort() },
      objectStore: () => ({
        count: () => ({ result: rows.length }),
        get(id: number) {
          const req = { result: structuredClone(rows[id]), onsuccess: () => {} }
          pending++
          queueMicrotask(() => {
            req.onsuccess()
            if (!--pending && !tx.aborted) tx.oncomplete()
          })
          return req
        },
      }),
    }
    return tx
  } }
  const open = () => {
    const request = { result: db, onsuccess: () => {} }
    queueMicrotask(() => request.onsuccess())
    return request
  }
  const globals = { indexedDB: { open }, localStorage: { getItem: () => null } }
  const previous = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true })
  try {
    const opened = await openSessions()
    expect(opened.save).toBeUndefined()
    expect(opened.warning).toContain('They haven’t been changed')
    expect(modes).toEqual([undefined])
    rows[2] = { ...other, session: { ...other.session, choices: [answer(3)] } }
    const repaired = await openSessions()
    expect(repaired.save).toBeDefined()
    expect([repaired.library.active, ...repaired.library.others].map(({ session }) => session.choices[0].balance)).toEqual([{ version: 3 }, { version: 3 }])
  } finally {
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})

test('Balance keeps only anonymous track keys and supported fields, independent of the stored clone', () => {
  const tracks = Array.from({ length: 32 }, (_, i) => i + 1)
  const choice = { direction: focusDirection('mid', 4), value: 1,
    balance: { version: 3, tracks, file: 'private.flac', extra: { title: 'private' } } }
  const restored = decodeSession({ ...fresh(), choices: [choice] })
  expect(restored.choices[0].balance).toStrictEqual({ version: 3, tracks })
  tracks[0] = 100
  expect(restored.choices[0].balance!.tracks![0]).toBe(1)
  expect(sessionJSON(initialLibrary(restored).active)).not.toContain('private')
})

test('damaged Balance measurements reject the tuning rather than replaying as legacy or manual moves', () => {
  const version = 3, choice = { direction: focusDirection('low', 0), value: 0, balance: { version } }
  const saved = fresh()
  for (const balance of [
    null, false, [], {}, { version: 1 }, { version: 2 }, { version: 4 }, { version: String(version) },
    ...[7999, 20001, 8000.5, '9000', null, NaN].map(upperHz => ({ version, upperHz })),
    ...[-0.001, 1.001, NaN, Infinity, '0', null].map(support => ({ version, support })),
    ...['tab', [0], [-1], [1.5], [2 ** 53], [1, 'private.wav'], Array(33).fill(1), Array(2)].map(tracks => ({ version, tracks })),
  ]) {
    expect(() => decodeSession({ ...saved, choices: [{ ...choice, balance }] })).toThrow()
  }
  const sparse = [...choice.direction]
  delete sparse[0]
  for (const invalid of [{ fineTune: true }, { fineTune: 'false' }, { range: { lowHz: 20, highHz: 300 } },
    { value: NaN }, { value: 1.01 }, { direction: sparse }]) {
    expect(() => decodeSession({ ...saved, choices: [{ ...choice, ...invalid }] })).toThrow()
  }
  expect(() => decodeSession({ ...saved, version: 1, choices: [choice] })).toThrow()
})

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
