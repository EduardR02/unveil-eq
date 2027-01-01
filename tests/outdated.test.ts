import { expect, test } from 'bun:test'
import { reloadIfGone, reloadOnlyIf } from '../src/outdated'
import worker from '../worker'

const get = (path: string) => worker.fetch(new Request(`https://test.invalid${path}`), {} as Parameters<typeof worker.fetch>[1])

// One browser tab. Each page load runs the script again, a little later.
function tab(script: string, { blocked = false, loadMs = 500 } = {}) {
  const stored = new Map<string, string>(), state = { now: 1e12, loads: 0 }
  const sessionStorage = {
    getItem(key: string) { if (blocked) throw new Error('blocked'); return stored.get(key) ?? null },
    setItem(key: string, value: unknown) { if (blocked) throw new Error('blocked'); stored.set(key, String(value)) },
  }
  // Until a page stays as it is. 100 loads count as never.
  function open() {
    state.loads = 0
    for (let next = true; next && state.loads < 100;) {
      next = false
      const reload = () => { next = true }
      const run = new Function('sessionStorage', 'location', 'performance', 'setTimeout', 'Date', script)
      const type = state.loads++ ? 'reload' : 'navigate'
      state.now += loadMs
      run(sessionStorage, { reload }, { getEntriesByType: () => [{ type }] }, (again: () => void, ms: number) => { state.now += ms; again() }, { now: () => state.now })
    }
    return state.loads
  }
  return { open, state }
}

test('a main file that is gone answers with a script that is never stored, and everything else missing stays a 404', async () => {
  const response = await get('/main-mcx406h9.js')
  expect([response.status, response.headers.get('content-type'), response.headers.get('cache-control')]).toEqual([200, 'text/javascript', 'no-store'])
  for (const path of ['/main-mcx406h9.css', '/main.js', '/main-a/b.js', '/track.worker-hnw92rg8.js', '/autoeq.2e845878.txt', '/api/main-mcx406h9.js']) {
    expect((await get(path)).status).toBe(404)
  }
})

test('an outdated page reloads at once, keeps trying for a while and then stops, also on a slow phone or without storage', async () => {
  const script = await (await get('/main-mcx406h9.js')).text()
  for (const loadMs of [50, 500, 20000, 60000]) {
    const { open, state } = tab(script, { loadMs }), start = state.now
    const loads = open()
    expect(loads).toBeGreaterThan(1)
    expect(loads).toBeLessThan(13)
    if (loadMs < 1000) expect(state.now - start).toBeGreaterThan(30000)
    // A later release is a new start.
    state.now += 600000
    expect(open()).toBe(loads)
  }
  expect(tab(script, { blocked: true }).open()).toBe(2)
})

test('an open tab reloads once for a file that is gone, and never while offline, for other errors or with unsaved work', async () => {
  const stored = new Map<string, string>()
  let reloads = 0, status: number | undefined, saved = true, now = 1e12, blocked = false
  const globals = {
    fetch: async () => { if (!status) throw new TypeError('offline'); return new Response(null, { status }) },
    sessionStorage: { getItem: (key: string) => stored.get(key) ?? null, setItem(key: string, value: string) { if (blocked) throw new Error('blocked'); stored.set(key, value) } },
    location: { reload() { reloads++ } },
  }
  const previous = Object.keys(globals).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  const clock = Date.now
  for (const [name, value] of Object.entries(globals)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  Date.now = () => now
  reloadOnlyIf(async () => saved)
  const check = async () => { reloads = 0; await Promise.all([reloadIfGone('/a.js'), reloadIfGone('/b.js')]); return reloads }
  try {
    for (status of [undefined, 200, 403, 500]) expect(await check()).toBe(0)
    status = 404
    saved = false
    expect(await check()).toBe(0)
    saved = true
    blocked = true
    expect(await check()).toBe(0)
    blocked = false
    expect(await check()).toBe(1)
    now += 60000
    expect(await check()).toBe(0)
    now += 600000
    expect(await check()).toBe(1)
  } finally {
    Date.now = clock
    reloadOnlyIf(async () => true)
    for (const [name, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
})
