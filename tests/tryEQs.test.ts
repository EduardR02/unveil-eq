import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test'
import { correctionFor, diamondTarget } from '../src/diamond'
import { add, at, flat, hz, index, N, OCT, type Curve } from '../src/grid'
import { preference, propose, type Choice, type Mark } from '../src/inference'
import { createManualLayer, type ManualFilter } from '../src/manual'
import { alignedResponse } from '../src/measurement'
import { decodeSession, fresh, idCurve, type Session } from '../src/session'
import { add as addSession, initialLibrary } from '../src/sessions'
import { eqPath, mainOrigin, newID } from '../src/eqLink'
import { CookieError, deleteEQ, getEQ, hear, likeEQ, linkedEQ, listEQs, loadOwn, publishEQ, reloadOwn, reportEQ, SharedError } from '../src/sharedAPI'
import { heardOf, isOwn, ownFor } from '../src/sharedLocal'
import { carryOver, graphOf, graphPoints, pack, safeCurve, sharedCurve, unpack, withinLimits, type SharedDetail, type SharedEQ } from '../src/sharedEQ'
import { adjusted, graphCurve, graphDistance, MeasurementError, ownGraph, publishProblem, sharedSession, toSharedEQ, triedCurve, tryOn, type TriedEQ } from '../src/sharedSession'
import { reviewedLayers } from '../src/sweepReview'
import { limitEQ } from '../src/upperEQ'

const shape = (gain: number, center: number, width: number): Curve =>
  flat().map((_, i) => gain * Math.exp(-0.5 * (Math.log2(hz(i) / center) / width) ** 2))
const warm = shape(4, 60, 1.5), soft = shape(-3, 9000, 0.6)
const diamondA = shape(3, 200, 1), diamondB = shape(-4, 2500, 0.8)
const filters = [{ type: 'PK' as const, freq: 9000, gain: -2.5, q: 1.4 }]
const eq = (changes: Partial<SharedEQ> = {}): SharedEQ =>
  ({ model: 'A', start: 'none', base: null, preference: pack(add(warm, soft)), manual: filters, ...changes })
const tried = (shared: SharedEQ, model = shared.model, from: Curve | null = null, to: Curve | null = null): TriedEQ => ({
  detail: { id: '', name: 'Warm', by: '', model: shared.model, published: 0, tries: 0, likes: 0, graph: [], eq: shared } satisfies SharedDetail,
  model, from, to,
})

const marks: Mark[] = [
  { lo: 5800, hi: 6400, db: -5, excluded: false, pass: 1 }, { lo: 5900, hi: 6500, db: -4, excluded: false, pass: 1 },
  { lo: 9000, hi: 9900, db: 3, excluded: false, pass: 1 }, { lo: 3000, hi: 3300, db: 0, excluded: true, pass: 1 },
]
const choices: Choice[] = [{ direction: Array.from(warm), value: 0.5 }, { direction: Array.from(soft), value: -0.7 }]
const own: ManualFilter[] = [{ type: 'LSC', freq: 100, gain: 6, q: 0.7, enabled: true }]
const listener = (changes: Partial<Session> = {}): Session =>
  ({ ...fresh(), name: 'B', marks, choices, manual: own, sweepMode: 'full', ...changes })

// The same layers the studio adds up for a saved session.
function heard(session: Session) {
  const base = session.base.length ? new Float64Array(session.base) : idCurve
  const { correction, compensation } = reviewedLayers(session, base, session.upperHz)
  const preferred = limitEQ(add(preference(session.choices), compensation), session.upperHz)
  const manual = createManualLayer(session.fit.rate)(session.manual ?? []).gain ?? idCurve
  return add(add(correction, preferred), manual)
}
function close(a: Curve, b: Curve, tolerance = 1e-9) {
  for (let i = 0; i < N; i++) if (!(Math.abs(a[i] - b[i]) <= tolerance)) throw new Error(`${a[i]} and ${b[i]} differ at ${hz(i)} Hz`)
}

const listeners: Record<string, Session> = {
  'without a sweep': listener({ marks: [] }),
  'with a sweep': listener(),
  'with an estimated sweep, an upper limit and another rate': listener({ sweepMode: 'partial', upperHz: 9500, fit: { rate: 44100, mode: 'balanced' } }),
  'with a stereo import': listener({ base: Array.from(diamondA), stereo: Array.from(shape(1, 3000, 1)), startingTarget: 'Imported' }),
  'with sweep checks from before and after Balance': listener({ balanceEnd: 2, reviews: [
    { indices: [0], strength: 0.5, after: 1, guided: false },
    { indices: [2], strength: 0.4, after: 2, guided: false, local: 'set' },
  ] }),
}
for (const [name, session] of Object.entries(listeners)) {
  test(`Use this EQ sounds like the comparison ${name}`, () => {
    for (const eqs of [tried(eq()), tried(eq(), 'B', diamondA, diamondB),
      tried(eq({ start: 'Diamond', base: pack(diamondA) }), 'B', null, diamondB)]) {
      const saved = decodeSession(JSON.parse(JSON.stringify(sharedSession(session, eqs))))
      close(heard(saved), triedCurve(session, eqs))
      expect(saved).toMatchObject({ name: 'B', marks: session.marks, choices: [], resume: 'Fine tune', manual: [{ ...filters[0], enabled: true }] })
      expect(saved.startingTarget).toBe('Shared')
      expect(saved.stereo).toBeUndefined()
    }
  })
}

test('with the sweep off, an EQ plays as published and is kept without sweep marks', () => {
  const reviewed = listeners['with sweep checks from before and after Balance']
  for (const session of [listener(), listener({ sweepMode: 'partial' }), reviewed]) {
    for (const [eqs, carried] of [
      [tried(eq(), 'B', diamondA, diamondB), carryOver(eq({ manual: [] }), 'B', diamondA, diamondB)],
      [tried(eq()), sharedCurve(eq({ manual: [] }))],
    ] as const) {
      const played = triedCurve(session, eqs, false), saved = decodeSession(JSON.parse(JSON.stringify(sharedSession(session, eqs, false))))
      const filtered = createManualLayer(48000)(filters.map(filter => ({ ...filter, enabled: true }))).gain!
      close(played, add(carried, filtered))
      close(heard(saved), played)
      expect(saved).toMatchObject({ name: 'B', marks: [], choices: [], pass: 1, startingTarget: 'Shared' })
      expect(saved.reviews).toBeUndefined()
      expect(triedCurve(session, eqs)).not.toEqual(played)
    }
  }
  expect(reviewed.marks).toBe(marks)
})

test('a tried EQ is the carried-over EQ plus only the sweep', () => {
  const unprotected = marks.filter(m => !m.excluded)
  const session = listener({ marks: unprotected, base: Array.from(diamondB), startingTarget: 'Diamond' })
  const sweep = reviewedLayers({ ...fresh(), marks: unprotected, sweepMode: 'full' }).correction
  const eqs = tried(eq(), 'B', diamondA, diamondB)
  close(triedCurve(session, eqs), add(carryOver(eqs.detail.eq, 'B', diamondA, diamondB), sweep))
  close(triedCurve({ ...session, marks: [] }, tried(eq())), sharedCurve(eq()))
})

// Two models as their rigs measured them: the listener's has less treble, plus
// a dip and a peak that another seating or ear would move.
const target = diamondTarget('oratory1990/over-ear')!
const goal = flat().map((_, i) => target(i))
const narrow = (gain: number, center: number) => shape(gain, center, 0.05)
const measuredA = add(goal, shape(3, 300, 1))
const duller = add(goal, flat().map((_, i) => hz(i) > 5000 ? -5 : 0))
const measuredB = add(duller, add(narrow(-10, 9000), narrow(8, 12500)))
const correct = (measured: Curve) => correctionFor(goal.map((db, i) => db - measured[i]))

test('carries over the broad balance between two headphones, not narrow treble detail', () => {
  const from = correct(measuredA), to = correct(measuredB), shared = eq({ preference: pack(warm), manual: [] })
  const change = carryOver(shared, 'B', from, to).map((db, i) => db - warm[i])
  const broad = carryOver(shared, 'B', from, correct(duller)).map((db, i) => db - warm[i])
  // The author's 3 dB at 300 Hz is undone and the missing 5 dB of treble is added...
  expect(at(broad, 300) - at(broad, 2500)).toBeGreaterThan(2.4)
  for (const f of [8000, 12000, 20000]) expect(at(broad, f) - at(broad, 3000)).toBeCloseTo(5, 0)
  // ...while the 10 dB dip and 8 dB peak mostly stay behind.
  for (let i = Math.round(index(6000)); i < N; i++) expect(Math.abs(change[i] - broad[i])).toBeLessThan(2)
  // The same tuning gives the same result whether or not it started from Diamond.
  const started = eq({ start: 'Diamond', base: pack(from), preference: pack(warm), manual: [] })
  const plain = eq({ preference: pack(add(from, warm)), manual: [] })
  close(carryOver(started, 'B', null, to), carryOver(plain, 'B', from, to), 0.002)
  // Your own model stays exact, even if its measurements were loaded.
  close(carryOver(plain, 'A', from, to), sharedCurve(plain))
})

test('the response graph of a carried-over EQ is right on the listener’s measurement', () => {
  const from = correct(measuredA), to = correct(duller)
  // Made on A to reach the target, then tried by someone wearing B without a sweep.
  const eqs = tried(eq({ start: 'Diamond', base: pack(from), preference: pack(flat()), manual: [] }), 'B', null, to)
  const played = triedCurve(listener({ marks: [] }), eqs), wanted = alignedResponse(goal)
  // CompareResponse draws alignedResponse(the listener's measurement, EQ) for both A and B.
  const error = (measured: Curve, curve: Curve) => {
    const response = alignedResponse(measured, curve)
    return Math.max(...[60, 300, 1000, 3000, 6500, 16000].map(f => Math.abs(at(response, f) - at(wanted, f))))
  }
  expect(error(duller, played)).toBeLessThan(1)
  expect(error(measuredA, played)).toBeGreaterThan(3) // the author's measurement would be wrong
  expect(error(duller, sharedCurve(eqs.detail.eq))).toBeGreaterThan(3) // so would the unadjusted EQ
})

test('an EQ that is only safe with its author’s starting EQ can’t get loud', () => {
  const bump = shape(17, 3500, 0.2)
  const attacks: [SharedEQ, Curve | null][] = [
    // The starting EQ cancels a boost and is replaced or left out on other headphones.
    [eq({ start: 'Diamond', base: pack(bump.map(db => -2.4 * db)), preference: pack(bump.map(db => 2.6 * db)), manual: [] }), diamondB],
    [eq({ start: 'Diamond', base: pack(bump.map(db => -2.4 * db)), preference: pack(bump.map(db => 2.6 * db)), manual: [] }), null],
    // An upper limit removes the curve that cancels manual filters, or a low overall level.
    [eq({ preference: pack(shape(-34, 14000, 0.3)), manual: [1, 2].map(() => ({ type: 'PK', freq: 14000, gain: 18, q: 2 })) }), diamondB],
    [eq({ preference: pack(warm.map(db => db - 35)), manual: [] }), diamondB],
  ]
  for (const [shared, to] of attacks) {
    expect(safeCurve(sharedCurve(shared))).toBe(true)
    for (const model of ['A', 'B']) for (const upperHz of [undefined, 9500]) {
      const session = listener({ marks: [], upperHz }), eqs = tried(shared, model, diamondA, to)
      expect(withinLimits(triedCurve(session, eqs))).toBe(true)
      close(heard(sharedSession(session, eqs)), triedCurve(session, eqs))
    }
  }
  // Ordinary EQs aren't touched.
  const ordinary = tried(eq(), 'B', diamondA, diamondB)
  close(triedCurve(listener({ marks: [] }), ordinary), carryOver(ordinary.detail.eq, 'B', diamondA, diamondB))
  expect(sharedSession(listener(), ordinary).manual).toHaveLength(1)
})

test('tells a failed measurement download from a model without one', async () => {
  const mock = (csv: () => Response) => {
    globalThis.fetch = (async (path: string) => String(path) === './autoeq.txt'
      ? new Response(Bun.file(new URL('../public/autoeq.txt', import.meta.url))) : csv()) as unknown as typeof globalThis.fetch
  }
  const { detail } = tried(eq({ model: 'Philips SHP9500' }))
  mock(() => status(500))
  await expect(tryOn(detail, 'Not a headphone')).rejects.toBeInstanceOf(MeasurementError)
  mock(() => new Response('frequency,raw\n20,0\n20000,0'))
  expect((await tryOn(detail, 'Not a headphone')).to).toBeNull()
  expect(adjusted(await tryOn(detail, 'Philips SHP9500'))).toBeUndefined()
  expect((await tryOn(detail, 'Not a headphone')).from).not.toBeNull()
})

test('says whether an EQ made on another model could be adjusted', () => {
  const diamond = eq({ start: 'Diamond', base: pack(diamondA) })
  expect(adjusted(tried(eq()))).toBeUndefined()
  expect(adjusted(tried(eq(), 'B', diamondA, diamondB))).toBe(true)
  expect(adjusted(tried(eq(), 'B', null, diamondB))).toBe(false)
  expect(adjusted(tried(eq(), 'B', diamondA, null))).toBe(false)
  expect(adjusted(tried(diamond, 'B', null, diamondB))).toBe(true)
  expect(adjusted(tried(diamond, 'B'))).toBe(false)
  expect(adjusted(tried(eq(), ''))).toBeUndefined()
})

test('compares shapes, ignoring overall gain and the sweep', () => {
  const zero = new Array<number>(graphPoints).fill(0), steps = zero.map((_, i) => i % 2 ? 30 : -30)
  expect(graphDistance(steps, steps)).toBe(0)
  expect(graphDistance(steps, steps.map(v => v + 60))).toBeCloseTo(0)
  expect(graphDistance(zero.concat(0), steps.concat(-30))).toBeCloseTo(3, 1)
  expect(graphDistance(zero, steps)).toBe(graphDistance(steps, zero))

  const session = listener({ base: Array.from(diamondB), startingTarget: 'Diamond', upperHz: 9500 })
  expect(ownGraph(session)).toEqual(graphOf(toSharedEQ(session)))
  expect(ownGraph({ ...session, marks: [], upperHz: undefined })).toEqual(ownGraph(session))
  expect(ownGraph(listener({ choices: [], manual: undefined }))).toBeNull()
  expect(ownGraph(listener({ choices: [], manual: undefined, base: Array.from(diamondA), startingTarget: 'Imported' }))).not.toBeNull()
})

test('using an EQ keeps the current session', () => {
  const library = initialLibrary(listener())
  const next = addSession(library, sharedSession(library.active.session, tried(eq())), 'Warm')
  expect(next.active.title).toBe('Warm')
  expect(next.others).toEqual([library.active])
})

test('publishing leaves out the sweep, upper limit and disabled filters', () => {
  const session = listener({ base: Array.from(diamondB), startingTarget: 'Diamond', upperHz: 9500,
    manual: [...own, { type: 'PK', freq: 500, gain: 3, q: 1, enabled: false }] })
  const shared = toSharedEQ(session)
  expect(toSharedEQ({ ...session, marks: [], upperHz: undefined })).toEqual(shared)
  expect(shared).toMatchObject({ model: 'B', start: 'Diamond', manual: [{ type: 'LSC', freq: 100, gain: 6, q: 0.7 }] })
  expect(shared.preference).toEqual(pack(preference(choices)))
  expect(shared.base).toEqual(pack(diamondB))
  // The author still hears it with their own limit.
  close(triedCurve(session, tried(shared), false), heard({ ...session, marks: [] }), 0.002)
  expect(publishProblem(session, shared)).toBeUndefined()
})

test('says why a session can’t be published', () => {
  const problem = (session: Session) => publishProblem(session, toSharedEQ(session))
  const base = Array.from(diamondA)
  expect(problem(listener({ base, startingTarget: 'Imported' }))).toContain('imported or saved')
  expect(problem(listener({ base }))).toContain('imported or saved')
  // The publish dialog asks for a missing model itself.
  expect(problem(listener({ name: '' }))).toBeUndefined()
  expect(problem(listener({ name: '', choices: [], manual: undefined }))).toContain('nothing to publish')
  for (const start of [{}, { base, startingTarget: 'Diamond' as const }]) {
    expect(problem(listener({ choices: [], manual: undefined, ...start }))).toContain('nothing to publish')
  }
  expect(problem(listener({ choices: [], manual: [{ type: 'PK', freq: 3000, gain: 0.2, q: 1, enabled: true }] }))).toContain('nothing to publish')
  expect(problem(listener({ manual: [{ type: 'PK', freq: 3000, gain: 18, q: 1, enabled: true }] }))).toContain('extreme')
})

test('publishes your version of a used EQ once you change it', () => {
  const used = sharedSession(listener(), tried(eq({ model: 'B' })))
  expect(publishProblem(used, toSharedEQ(used))).toContain('Change something')
  const filter = { ...used.manual![0], gain: -4 }
  for (const manual of [[filter], [...used.manual!, filter], undefined, [{ ...filter, enabled: false }]]) {
    const edited = { ...used, manual }
    expect(publishProblem(edited, toSharedEQ(edited))).toBeUndefined()
  }
  const reopened = decodeSession(JSON.parse(JSON.stringify({ ...used, manual: [...used.manual!, { ...filter, enabled: false }] })))
  expect(publishProblem(reopened, toSharedEQ(reopened))).toContain('Change something')
  const onlyFilters = sharedSession(listener(), tried(eq({ model: 'B', preference: pack(flat()) })))
  expect(onlyFilters.base).toEqual([])
  expect(publishProblem(onlyFilters, toSharedEQ(onlyFilters))).toContain('Change something')
  const imported = { ...used, choices, startingTarget: 'Imported' as const }
  expect(publishProblem(imported, toSharedEQ(imported))).toContain('imported or saved')
  const changed = { ...used, choices }
  const shared = toSharedEQ(changed)
  expect(publishProblem(changed, shared)).toBeUndefined()
  expect(shared).toMatchObject({ start: 'none', base: null })
  expect(shared.preference).toEqual(pack(add(new Float64Array(used.base), preference(choices))))
  expect(toSharedEQ({ ...changed, upperHz: 9500 })).toEqual(shared)
})

test('the sound of another headphone can only be published once you change it', () => {
  const another = tried(eq({ model: 'HD 600', preference: pack(flat()), manual: [] }), 'B', diamondA, diamondB)
  close(triedCurve(listener(), another, false), add(diamondB, diamondA.map(db => -db)))
  const used = decodeSession(JSON.parse(JSON.stringify(sharedSession(listener(), another))))
  close(heard(used), triedCurve(listener(), another))
  expect(used).toMatchObject({ name: 'B', startingTarget: 'Shared' })
  expect(publishProblem(used, toSharedEQ(used))).toContain('Change something')
  for (const change of [{ choices }, { manual: own }]) {
    const changed = { ...used, ...change }
    expect(publishProblem(changed, toSharedEQ(changed))).toBeUndefined()
    expect(toSharedEQ(changed).model).toBe('B')
  }
})

const id = 'k3f9x2tb'
test('finds the id in a link, whatever the words before it say', () => {
  for (const name of ['Less boxy, clear vocals', 'Für Élise!', '低音', '']) expect(linkedEQ(eqPath(id, name))).toBe(id)
  expect(eqPath(id, ' Für “Élise” + 3 dB ')).toBe(`/eq/fur-elise-3-db-${id}`)
  expect(eqPath(id, '低音')).toBe(`/eq/${id}`)
  expect(linkedEQ(`/eq/${id}/`)).toBe(id)
  for (const path of ['/', '/eq/', '/eq/../x', `/eq/${id}/like`, `/eq/a${id}`, `/${id}`, '/eq/aeiouaei']) expect(linkedEQ(path)).toBeUndefined()
  for (let i = 0; i < 100; i++) expect(linkedEQ(eqPath(newID()))).toBeDefined()
})

const { fetch } = globalThis
afterEach(() => { globalThis.fetch = fetch })
function serve(...replies: Response[]) {
  const sent: string[] = []
  let running = 0
  globalThis.fetch = (async (path: string) => {
    expect(++running).toBe(1)
    sent.push(path.slice(path.lastIndexOf('/') + 1))
    await Bun.sleep(1)
    running--
    return replies.shift()!
  }) as unknown as typeof globalThis.fetch
  return sent
}
const status = (status: number) => new Response(null, { status })

const saved = () => JSON.parse(localStorage.getItem('eq.shared')!)
let published = 1000
// Each test has an EQ of its own, because what this browser did stays until the page closes.
const another = () => ({ id: newID(), published: ++published })
beforeAll(() => {
  const values = new Map<string, string>()
  Object.assign(globalThis, { localStorage: {
    getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => { values.set(key, value) }, removeItem: (key: string) => { values.delete(key) },
  } })
})
afterAll(() => { delete (globalThis as { localStorage?: unknown }).localStorage })

test('writes run one at a time and continue after a failure', async () => {
  const sent = serve(status(500), Response.json({ likes: 1 })), eq = another()
  const [first, second] = await Promise.allSettled([likeEQ(eq, true), likeEQ(eq, true)])
  expect([first.status, second.status]).toEqual(['rejected', 'fulfilled'])
  expect(sent).toHaveLength(2)
})

test('a listener is counted once, also on later visits, until the curve changes', async () => {
  const eq = another()
  let sent = serve(status(500), Response.json({ tries: 4, liked: false }))
  await Promise.all([hear(eq), hear(eq)])
  expect(heardOf(eq)).toMatchObject({ counted: false, liked: false }) // Enough to like it.
  expect(saved()?.heard[eq.id]).toBeUndefined()
  await hear(eq)
  await hear(eq)
  expect(sent).toEqual(['heard', 'heard'])
  expect(heardOf(eq)).toMatchObject({ counted: true, tries: 4 })
  expect(saved().heard[eq.id]).toEqual([eq.published, 0])

  const newer = { ...eq, published: ++published }
  expect(heardOf(newer)).toBeUndefined()
  sent = serve(Response.json({ tries: 1, liked: true })) // Liked before, but this browser had forgotten.
  await hear(newer)
  expect(sent).toEqual(['heard'])
  expect(saved().heard[eq.id]).toEqual([newer.published, 1])
})

test('a like refused after the author’s changes is retried once', async () => {
  const sent = serve(status(403), Response.json({ tries: 1, liked: false }), Response.json({ likes: 3 })), eq = another()
  await likeEQ(eq, true)
  expect(heardOf(eq)).toMatchObject({ likes: 3, liked: true })
  expect(sent).toEqual(['like', 'heard', 'like'])
  serve(status(403), Response.json({ tries: 1, liked: false }), status(500))
  await expect(likeEQ(eq, false)).rejects.toBeInstanceOf(SharedError)
})

test('nothing is asked for twice, except what failed or your own changes affect', async () => {
  const page = { eqs: [], next: null }, model = 'A'
  localStorage.setItem('eq.shared', JSON.stringify({ heard: {}, own: [], changed: 0 }))
  let sent = serve(status(500), Response.json(page), Response.json({ id }))
  await expect(listEQs({ model })).rejects.toBeInstanceOf(SharedError)
  await Promise.all([listEQs({ model }), listEQs({ model })])
  await getEQ(id)
  await getEQ(id)
  expect(sent).toHaveLength(3)

  // Now the browser's cached copies are too old, so ask with another address.
  await loadOwn()
  sent = serve(Response.json({ id: 'kkkkkkkk' }), Response.json({ eqs: [{ id: 'kkkkkkkk' }], next: null }), Response.json(page), status(204), Response.json(page))
  await publishEQ({ name: 'Warm', by: '', eq: eq() })
  expect(isOwn('kkkkkkkk')).toBe(true)
  await getEQ('kkkkkkkk') // It came with the answer.
  await listEQs({ model })
  await loadOwn()
  await deleteEQ('kkkkkkkk')
  expect(isOwn('kkkkkkkk')).toBe(false)
  expect(saved().own).toEqual([])
  await listEQs({ model })
  expect(sent.map(path => path.replace(/v=\w+/, 'v'))).toEqual(['eqs', 'mine', 'eqs?model=A&v', 'kkkkkkkk', 'eqs?model=A&v'])
  localStorage.setItem('eq.shared', JSON.stringify({ ...saved(), changed: 1 }))
})

test('asks which EQs are yours only if there may be some', async () => {
  const sent = serve(Response.json({ eqs: [{ id }], next: null }), Response.json({ eqs: [], next: null }), Response.json({ id: 'zzzzzzzz' }), Response.json({ eqs: [], next: null }))
  localStorage.setItem('eq.shared', JSON.stringify({ heard: {}, own: [], changed: 0 }))
  await loadOwn()
  expect(sent).toEqual([])
  localStorage.removeItem('eq.shared') // Cleared, but the cookie is still there.
  await loadOwn()
  expect(sent).toEqual(['mine'])
  expect(isOwn(id)).toBe(true)
  expect(saved().own).toEqual([id])
})

test('asks again for your EQs when another tab may have published one', async () => {
  localStorage.removeItem('eq.shared')
  const sent = serve(Response.json({ eqs: [], next: null }), Response.json({ eqs: [{ id, model: 'A' }], next: null }))
  await reloadOwn()
  expect(ownFor('A')).toBeUndefined()
  localStorage.setItem('eq.shared', JSON.stringify({ ...saved(), own: [id] })) // The other tab.
  await loadOwn()
  expect(ownFor('A')).toBeUndefined()
  await reloadOwn()
  expect(ownFor('A')?.id).toBe(id)
  expect(ownFor('B')).toBeUndefined()
  expect(sent).toEqual(['mine', 'mine'])
})

test('notices when the browser blocks the cookie', async () => {
  const eqs = { name: 'Warm', by: '', eq: eq() }, blocked = () => Response.json({ tries: 1, liked: false }), heard = another()
  serve(Response.json({ id }), Response.json({ eqs: [], next: null }))
  expect(await publishEQ(eqs)).toMatchObject({ id, mine: false })
  expect(isOwn(id)).toBe(false)
  serve(Response.json({ id }), status(500))
  expect(await publishEQ(eqs)).toMatchObject({ mine: true })

  serve(status(403), blocked(), status(403), status(403), blocked(), status(403), status(403))
  await expect(likeEQ(heard, true)).rejects.toThrow('Your browser blocks cookies, so likes don’t work.')
  await expect(reportEQ(heard.id, true)).rejects.toBeInstanceOf(CookieError)
  await expect(reportEQ(heard.id, false)).rejects.toBeInstanceOf(SharedError) // Not heard yet.
})

test('links use the main address, and local copies keep their own', () => {
  expect(mainOrigin('https://unveil-eq.lightconelabs.workers.dev')).toBe('https://unveileq.com')
  for (const origin of ['https://unveileq.com', 'http://localhost:8791']) expect(mainOrigin(origin)).toBe(origin)
})

test('a published EQ continues smoothly above the upper limit it was made with', () => {
  const session: Session = { ...fresh(), name: 'HIFIMAN Ananda Nano', upperHz: 14000 }
  for (let round = 0; round < 6; round++) {
    const { direction } = propose(session.choices, 4, session.upperHz)
    const treble = direction[700] - direction[300]
    session.choices = [...session.choices, { direction, value: treble > 0 ? 0.8 : -0.8, balance: { version: 3, upperHz: session.upperHz, tracks: [round] } }]
  }
  const graph = ownGraph(session)!, shared = unpack(toSharedEQ(session).preference)
  const limit = Math.ceil(index(14000) - OCT / 12)
  expect(Math.abs(shared[limit] - shared[300])).toBeGreaterThan(2)
  for (let i = limit; i < N; i++) expect(Math.abs(shared[i] - shared[i - 1])).toBeLessThan(0.1)
  for (let i = graph.length - 8; i < graph.length; i++) expect(Math.abs(graph[i] - graph[i - 1])).toBeLessThan(8)
  // The author hears the same as before, and nothing above the limit.
  const played = limitEQ(shared, 14000)
  expect(played.slice(0, limit)).toEqual(shared.slice(0, limit))
  expect(played.slice(Math.ceil(index(14000))).every(db => db === 0)).toBe(true)
})
