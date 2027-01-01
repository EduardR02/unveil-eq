import { afterEach, expect, test } from 'bun:test'

const kept = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
afterEach(() => { if (kept) Object.defineProperty(globalThis, 'localStorage', kept); else delete (globalThis as { localStorage?: Storage }).localStorage })
function storage(saved: Record<string, string> | null) {
  const get = () => { if (!saved) throw new Error('blocked'); return { getItem: (key: string) => saved[key] ?? null, setItem: (key: string, value: string) => { saved[key] = value } } }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get })
}
/** What a page knows right after loading. */
const load = async (): Promise<typeof import('../src/demoOnce')> => import(`../src/demoOnce?${Math.random()}`)
const fresh = { marks: [], sweepUndo: undefined, pass: 1 }
const used = { marks: [{ lo: 5000, hi: 6000, db: -3, excluded: false, pass: 1 }], sweepUndo: undefined, pass: 2 } as unknown as Parameters<Awaited<ReturnType<typeof load>>['newToSweep']>[0]

test('every browser gets the demo once, also with sessions and the old popup closed', async () => {
  for (const saved of [{}, { 'overtone.sweepIntro': 'seen' }] as Record<string, string>[]) {
    storage(saved)
    const page = await load()
    expect(page.demoDue()).toBe(true)
    expect(page.demoDue()).toBe(true) // Asking isn't showing.
    page.demoSeen()
    expect(page.demoDue()).toBe(false)
    expect((await load()).demoDue()).toBe(false)
  }
})

test('only someone new to Sweep gets the words for beginners', async () => {
  storage({})
  const page = await load()
  expect(page.newToSweep(fresh)).toBe(true)
  expect(page.newToSweep(used)).toBe(false)
  page.demoSeen()
  expect(page.newToSweep(fresh)).toBe(false)
  storage({ 'overtone.sweepIntro': 'seen' })
  expect((await load()).newToSweep(fresh)).toBe(false)
})

test('without storage it stays once per page', async () => {
  storage(null)
  const page = await load()
  expect(page.demoDue()).toBe(true)
  page.demoSeen()
  expect(page.demoDue()).toBe(false)
  expect((await load()).demoDue()).toBe(true)
})

test('the two halves of the Fine tune demo are remembered apart from each other and from Sweep', async () => {
  storage({ 'overtone.sweepDemo': 'seen' })
  const page = await load()
  expect([page.demoDue('range'), page.demoDue('marks')]).toEqual([true, true])
  page.demoSeen('range')
  const next = await load()
  expect([next.demoDue(), next.demoDue('range'), next.demoDue('marks')]).toEqual([false, false, true])
  expect([next.fineDue(false), next.fineDue(true)]).toEqual([undefined, 'marks'])
  storage({})
  const fresh = await load()
  expect([fresh.fineDue(false), fresh.fineDue(true)]).toEqual(['range', 'all'])
})
