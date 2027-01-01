import { models } from './baseline'
import { at, flat, index, N, type Curve } from './grid'
import { autoEqRepository, catalogFingerprint } from './measurementCatalog'
import { alphabet, codes, files, fingerprint, fixtures, revision } from './measurementIndex'

const midStart = Math.ceil(index(300)), midEnd = Math.floor(index(3000))

// Graph only: the grid has equal samples per octave. A single narrow notch
// shouldn't shift the entire response, nor should a bass shelf or upper treble.
export function alignedResponse(response: Curve, eq?: Curve): Curve {
  let sum = 0
  for (let i = midStart; i <= midEnd; i++) sum += response[i] + (eq ? eq[i] : 0)
  const mean = sum / (midEnd - midStart + 1)
  return response.map((db, i) => db + (eq ? eq[i] : 0) - mean)
}

const overlapStart = Math.ceil(index(30)), overlapEnd = Math.floor(index(16000))
const midsStart = index(200), midsEnd = index(4000), perDb = 10

// Graph only: how far to move `b` so that as much of the two curves as possible coincides. The
// player matches loudness, so a constant difference isn't audible. An average or a median would
// land between a bass shelf and the rest, and match neither. The mids count double.
export function overlapOffset(a: Curve, b: Curve) {
  const near = 1.5 // dB apart that still looks like overlapping
  let low = Infinity, high = -Infinity
  for (let i = overlapStart; i <= overlapEnd; i++) {
    const gap = a[i] - b[i]
    low = Math.min(low, gap)
    high = Math.max(high, gap)
  }
  const first = Math.floor(low * perDb), counts = new Float64Array(Math.ceil(high * perDb) - first + 1)
  for (let i = overlapStart; i <= overlapEnd; i++) {
    counts[Math.round((a[i] - b[i]) * perDb) - first] += i >= midsStart && i <= midsEnd ? 2 : 1
  }
  let best = 0, most = -1
  for (let at = 0; at < counts.length; at++) {
    let score = 0
    for (let k = 0; k < counts.length; k++) if (counts[k]) score += counts[k] * Math.exp(-(((k - at) / perDb / near) ** 2) / 2)
    if (score > most) { most = score; best = at }
  }
  return (best + first) / perDb
}

export type Measurement = { source: string; url: string; curve: Curve }
let catalog: Promise<string[]> | undefined

async function fixtureFor(name: string) {
  if (!name) return null
  catalog ??= models().then(names => {
    if (names.length !== codes.length || catalogFingerprint(names) !== fingerprint)
      throw new Error('AutoEq measurement index and catalog differ.')
    return names
  }).catch(err => { catalog = undefined; throw err })
  return fixtureAt((await catalog).indexOf(name))
}

// For a row of autoeq.txt.
export const fixtureAt = (row: number) => row < 0 || codes[row] === '.' ? null : fixtures[alphabet.indexOf(codes[row])]

// Local lookup only: the exact source/fixture key from results/README.md.
export async function measurementSource(name: string): Promise<string | null> {
  const fixture = await fixtureFor(name)
  return fixture ? fixture[1] : null
}

const cell = (value: string) => value.trim().replace(/^"(.*)"$/, '$1').trim()
const invalid = 'Invalid AutoEq measurement CSV.'

// Both AutoEq measurements and results have frequency/raw columns. Never use
// the results' correction, error, target or equalized response as a measurement.
export function parseMeasurement(text: string): Curve {
  const lines = text.trim().split(/\r?\n/)
  const header = lines[0].split(',').map(value => cell(value).toLowerCase())
  const frequency = header.indexOf('frequency'), raw = header.indexOf('raw')
  if (frequency < 0 || raw < 0 || header.lastIndexOf('frequency') !== frequency || header.lastIndexOf('raw') !== raw)
    throw new Error(invalid)

  const curve = flat()
  let previous: number | undefined, lastDb = 0, i = 0, count = 0
  for (let row = 1; row < lines.length; row++) {
    if (!lines[row].trim()) continue
    const values = lines[row].split(',')
    if (values.length !== header.length) throw new Error(invalid)
    const bin = index(Number(cell(values[frequency]))), gain = cell(values[raw]), db = Number(gain)
    if (!Number.isFinite(bin) || !gain || !Number.isFinite(db) || (previous !== undefined && bin <= previous))
      throw new Error(invalid)

    while (i < N && i <= bin) {
      curve[i] = previous === undefined ? db : lastDb + (db - lastDb) * (i - previous) / (bin - previous)
      i++
    }
    previous = bin
    lastDb = db
    count++
  }
  if (count < 2) throw new Error(invalid)
  curve.fill(lastDb, i)
  const reference = at(curve, 1000)
  for (let i = 0; i < N; i++) {
    curve[i] -= reference
    if (!Number.isFinite(curve[i])) throw new Error(invalid)
  }
  return curve
}

// The graphs and Diamond share requests. A failed one is forgotten, so that anyone can try again.
// Callers can leave on their own. The request only stops once nobody waits for it anymore.
const loaded = new Map<string, Measurement>()
const running = new Map<string, { result: Promise<Measurement>; waiting: number; stop: () => void }>()
export async function loadMeasurement(name: string, signal?: AbortSignal): Promise<Measurement> {
  signal?.throwIfAborted()
  const cached = loaded.get(name)
  if (cached) return cached
  const fixture = await fixtureFor(name)
  if (!fixture) throw new Error('No published AutoEq measurement for this model.')
  signal?.throwIfAborted()
  const done = loaded.get(name)
  if (done) return done
  let request = running.get(name)
  if (!request) {
    const controller = new AbortController()
    const fresh = { result: download(name, fixture, controller), waiting: 0, stop: () => { forget(); controller.abort() } }
    const forget = () => { if (running.get(name) === fresh) running.delete(name) }
    fresh.result.then(data => { loaded.set(name, data); forget() }, forget)
    running.set(name, request = fresh)
  }
  const { result, stop } = request, shared = request
  shared.waiting++
  let leave: (() => void) | undefined
  try {
    if (!signal) return await result
    return await Promise.race([result, new Promise<never>((_, reject) => signal.addEventListener('abort', leave = () => reject(signal.reason)))])
  } finally {
    if (leave) signal!.removeEventListener('abort', leave)
    if (!--shared.waiting) stop()
  }
}

async function download(name: string, [directory, key]: [string, string], controller: AbortController): Promise<Measurement> {
  // Directories in other repositories start with owner/name/revision.
  const own = /^(?:measurements|results)\//.test(directory)
  const path = (own ? `${autoEqRepository}/${revision}/${directory}` : directory).split('/').map(encodeURIComponent).join('/')
  const file = encodeURIComponent(files[name] ?? name)
  const suffix = directory.startsWith('results/') ? `${file}/${file}.csv` : `${file}.csv`
  const url = `https://raw.githubusercontent.com/${path}/${suffix}`
  // Safari has AbortSignal.any only since 17.4.
  const timeout = setTimeout(() => controller.abort(new DOMException('AutoEq measurement: timeout', 'TimeoutError')), 15000)
  try {
    const response = await fetch(url, { signal: controller.signal, credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error' })
    if (!response.ok) throw new Error(`AutoEq measurement: HTTP ${response.status}`)
    const text = await response.text()
    return { source: key.replace('/', ' · '), url, curve: parseMeasurement(text) }
  } finally { clearTimeout(timeout) }
}
