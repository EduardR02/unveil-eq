// bun run headphones — add new headphones and look up their measurements. Nobody's saved name may stop working,
// so names are only ever added, at the end. autoeq.bin has AutoEq's corrections for the first 6,033, which only
// sessions from before Diamond need. It stays as scripts/autoeq.ts made it in commit 98541e5.
import { join } from 'node:path'
import { sources } from '../src/fixtures.json'
import { parseMeasurement } from '../src/measurement'
import { autoEqRepository, catalogFingerprint } from '../src/measurementCatalog'
import * as saved from '../src/measurementIndex'

const root = join(import.meta.dir, '..')
const ownRepository = 'EduardR02/unveil-eq'

// More measurements in AutoEq's format, only for models that have none. Set `allowed` once whoever measured them has agreed.
export const collections = [{
  // Pull request 1104: 78 new measurements by oratory1990, read from his PDFs. AutoEq hasn't checked or merged it.
  allowed: false, source: 'oratory1990', revision: '105d625347b4b5caaf42e9a165edb3b3feecb9bb',
}]

// Squiglink databases belong to the reviewer who measured. Until one agrees (`allowed`), we only read the names, to see
// what we lack. Then their curves are copied to measurements/, because reviewers move and replace their files.
// `key` is the rig. Without a calibration in src/fixtures.json, a model gets its graph in Compare but no Diamond.
// `only` is how the files from that rig end, if the reviewer has used several.
export const reviewers: { allowed: boolean; url: string; form: string; key: string; only?: string }[] = [
  { allowed: false, url: 'https://squig.link/headphones', form: 'over-ear', key: 'Super Review/over-ear' },
  { allowed: false, url: 'https://kuulokenurkka.squig.link', form: 'over-ear', key: 'Kuulokenurkka/over-ear', only: ' **' },
  { allowed: false, url: 'https://sai.squig.link', form: 'over-ear', key: 'Unheard Lab/GRAS 43AG-4 over-ear' },
  { allowed: false, url: 'https://gadgetrytech.squig.link/headsets', form: 'over-ear', key: 'Gadgetry Tech/KB006x over-ear' },
  { allowed: false, url: 'https://ish.squig.link', form: 'over-ear', key: 'Kyle/KB501x over-ear' },
  { allowed: false, url: 'https://squig.link', form: 'in-ear', key: 'Super Review/in-ear' },
  { allowed: false, url: 'https://jaytiss.squig.link', form: 'in-ear', key: 'Jaytiss/in-ear' },
  { allowed: false, url: 'https://precog.squig.link', form: 'in-ear', key: 'Precogvision/in-ear' },
  { allowed: false, url: 'https://hbb.squig.link', form: 'in-ear', key: 'Hawaii Bad Boy/in-ear' },
]

export type Found = { directory: string; key: string; file: string; sha: string }
type Entry = { type: string; path: string; sha: string }

async function download(url: string) {
  const response = await fetch(url)
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`)
  return response
}
async function tree(sha: string, recursive = false) {
  const data = await (await download(`https://api.github.com/repos/${autoEqRepository}/git/trees/${sha}${recursive ? '?recursive=1' : ''}`))
    .json() as { tree: Entry[]; truncated: boolean }
  if (data.truncated) throw new Error(`Incomplete AutoEq tree ${sha}`)
  return new Map(data.tree.map(item => [item.path, item]))
}

// AutoEq publishes crinacle's corrections, but not his measurements. If someone else measured
// exactly the same model with a rig we have calibrated, use that. Best agreement between rigs first.
const preferred = ['oratory1990', 'Kuulokenurkka', 'Super Review', 'Regan Cipher', 'Rtings', 'kr0mka', 'Kazi', 'Jaytiss']
const rank = (key: string) => (preferred.indexOf(key.split('/')[0]) + 1) || preferred.length + 1

// Every model AutoEq recommends, with the measurement we use for it.
async function autoEq(revision: string) {
  const [top, index] = await Promise.all([tree(revision),
    download(`https://raw.githubusercontent.com/${autoEqRepository}/${revision}/results/README.md`).then(r => r.text())])
  // The full results tree is too big for a single GitHub response. Only inspect
  // sources without a standalone raw CSV, once per source (primarily crinacle).
  const [raw, results] = await Promise.all([tree(top.get('measurements')!.sha, true), tree(top.get('results')!.sha)])
  const fallback = new Map<string, Map<string, Entry>>(), others = new Map<string, (Found & { form: string })[]>()
  for (const [path, { type, sha }] of raw) {
    const match = /^(.+?)\/data\/(over-ear|in-ear|earbud)(?:\/(.+))?\/([^/]+)\.csv$/.exec(path)
    if (type !== 'blob' || !match) continue
    const [, folder, form, rig, name] = match
    const key = `${folder === 'rtings' ? 'Rtings' : folder}/${rig ? `${rig} ` : ''}${form}`
    if (!Object.hasOwn(sources, key)) continue
    others.set(name, [...others.get(name) ?? [], { directory: `measurements/${path.slice(0, -name.length - 5)}`, key, file: name, sha, form }])
  }
  const models = new Map<string, Found | null>()
  for (const [, name, path] of index.matchAll(/^- \[(.+?)\]\(\.\/(.+)\)\r?$/gm)) {
    const [source, fixture, model, extra] = decodeURIComponent(path).split('/')
    const match = /^(?:(.+) )?(over-ear|in-ear|earbud)$/.exec(fixture)
    if (!match || model !== name || extra !== undefined || models.has(name)) throw new Error(`Unexpected AutoEq path: ${path}`)
    const [, rig, form] = match, key = `${source}/${fixture}`
    // AutoEq has both Rtings/ and rtings/ in measurements.
    const own = (source === 'Rtings' ? ['Rtings', 'rtings'] : [source]).map(folder => `${folder}/data/${form}${rig ? `/${rig}` : ''}`)
      .flatMap(dir => {
        const entry = raw.get(`${dir}/${name}.csv`)
        return entry?.type === 'blob' ? [{ directory: `measurements/${dir}`, key, file: name, sha: entry.sha }] : []
      })
    if (own.length > 1) throw new Error(`Ambiguous measurement: ${path}`)
    if (!own.length && !fallback.has(source)) fallback.set(source, await tree(results.get(source)!.sha, true))
    // Never substitute a similarly named model, another form or a correction.
    const result = fallback.get(source)?.get(`${fixture}/${name}/${name}.csv`)
    const other = others.get(name)?.filter(item => item.form === form).sort((a, b) => rank(a.key) - rank(b.key) || (a.key < b.key ? -1 : 1))[0]
    models.set(name, own[0] ?? (result?.type === 'blob' ? { directory: `results/${key}`, key, file: name, sha: result.sha } : other ?? null))
  }
  return models
}

async function collected({ source, revision }: typeof collections[number]) {
  const top = await tree(revision), raw = await tree(top.get('measurements')!.sha, true), models = new Map<string, Found>()
  for (const [path, { type, sha }] of raw) {
    const match = /^(.+?)\/data\/(over-ear|in-ear|earbud)\/([^/]+)\.csv$/.exec(path)
    if (type === 'blob' && match?.[1] === source)
      models.set(match[3], { directory: `${autoEqRepository}/${revision}/measurements/${source}/data/${match[2]}`, key: `${source}/${match[2]}`, file: match[3], sha })
  }
  return models
}

export type Book = { name: string; phones: (string | { name: string | string[]; file?: string | string[] })[] }[]
export const bookEntries = (book: Book) => book.flatMap(({ name: brand, phones }) => phones.map(phone => {
  const { name, file = name } = typeof phone === 'string' ? { name: phone } : phone
  return { name: `${brand} ${[name].flat()[0]}`, files: [file].flat() }
}))

// REW and AudioTools exports have comments and a frequency, a level and sometimes a phase per line.
export function reviewerCSV(channels: string[]) {
  const read = channels.map(text => text.split(/\r?\n/).map(line => line.trim().split(/[\s,;]+/).map(Number))
    .filter(([f, db]) => f >= 20 && f <= 20000 && Number.isFinite(db)))
  if (!read.length || read.some(rows => rows.length !== read[0].length || rows.some(([f], i) => f !== read[0][i][0]))) throw new Error('The channels differ')
  const csv = ['frequency,raw', ...read[0].map(([f], i) => `${f},${(read.reduce((sum, rows) => sum + rows[i][1], 0) / read.length).toFixed(2)}`)].join('\n')
  parseMeasurement(csv)
  return csv
}

// Copies what a reviewer allowed us to use, for models without a measurement. Files we already have aren't loaded again.
async function reviewed({ url, key, only = '' }: typeof reviewers[number], book: Book, wanted: Map<string, string>) {
  const models = new Map<string, Found>(), folder = `measurements/${key}`
  for (const { name, files } of bookEntries(book)) {
    const model = wanted.get(spelling(name)), file = files.find(file => file.endsWith(only))
    if (!model || !file || models.has(model)) continue
    const path = join(root, folder, `${model}.csv`)
    if (!await Bun.file(path).exists()) {
      const channels: string[] = []
      for (const side of ['L', 'R']) {
        const response = await fetch(`${url}/data/${encodeURIComponent(`${file} ${side}.txt`)}`)
        if (response.ok) channels.push(await response.text())
        await Bun.sleep(500)
      }
      try { await Bun.write(path, reviewerCSV(channels)) } catch (error) { console.warn(`${key}: ${name}: ${error}`); continue }
    }
    models.set(model, { directory: `${ownRepository}/main/${folder}`, key, file: model, sha: '' })
  }
  return models
}

// The same name in another spelling, such as HD600 for HD 600 or QoA for Queen of Audio. Brackets have a variant or how it was measured.
export const spelling = (name: string) => name.normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}+(]/gu, '')
  .replace(/^qoa/, 'queenofaudio').replace(/^letshuoer/, 'shuoer')

export type Row = { name: string; found: Found | null }
const same = (a: Found | null, b: Found | null) => a?.directory === b?.directory && a?.key === b?.key && a?.file === b?.file

// `before` has what the current rows use. `after` is AutoEq now, `extra` has other measurements in order of preference,
// and `listed` the names from scripts/models.txt. Rows keep their name and place whatever happens to them elsewhere.
export function merge(before: Row[], after: Map<string, Found | null>, extra: Map<string, Found>[], listed: string[]) {
  const names = new Set(before.map(row => row.name)), spelled = new Map(before.map(row => [spelling(row.name), row.name]))
  const added: string[] = [], renamed: [string, string][] = [], other = new Map<string, string>()
  for (const name of [...after.keys(), ...listed]) {
    if (names.has(name)) continue
    const known = spelled.get(spelling(name))
    if (known) {
      if (!after.get(known)) other.set(known, name)
      renamed.push([known, name])
      continue
    }
    names.add(name)
    spelled.set(spelling(name), name)
    added.push(name)
  }
  const spelledIn = extra.map(models => new Map([...models].map(([name, found]) => [spelling(name), found])))
  const find = (name: string) => after.get(name) ?? after.get(other.get(name) ?? '')
    ?? extra.map((models, i) => models.get(name) ?? spelledIn[i].get(spelling(name))).find(Boolean) ?? null
  const rows = [...before.map(row => row.name), ...added].map((name): Row => ({ name, found: find(name) }))
  const changes = before.flatMap(({ name, found }, i) => {
    const now = rows[i].found
    if (!found) return now ? [{ name, what: 'measured' as const }] : []
    return !now ? [{ name, what: 'lost' as const }] : !same(found, now) ? [{ name, what: 'moved' as const }]
      : found.sha && found.sha !== now.sha ? [{ name, what: 'edited' as const }] : []
  })
  return { rows, added, renamed, changes }
}

export function indexSource(rows: Row[], revision: string) {
  // The known fixtures keep their letter, so a diff only shows what changed.
  const fixtures = saved.fixtures.slice()
  const codes = rows.map(({ found }) => {
    if (!found) return '.'
    let code = fixtures.findIndex(([directory]) => directory === found.directory)
    if (code < 0) code = fixtures.push([found.directory, found.key]) - 1
    if (code >= saved.alphabet.length) throw new Error('Too many fixtures')
    return saved.alphabet[code]
  }).join('')
  const files = Object.fromEntries(rows.flatMap(({ name, found }) => found && found.file !== name ? [[name, found.file]] : []))
  return `// Generated by scripts/headphones.ts in public/autoeq.txt order.
export const revision = '${revision}'
export const fingerprint = ${catalogFingerprint(rows.map(row => row.name))}
export const alphabet = '${saved.alphabet}'
export const codes = '${codes}'
export const files: Readonly<Record<string, string>> = ${JSON.stringify(files)} // where the measurement spells the name differently
export const fixtures: readonly [string, string][] = [
${fixtures.map(pair => `  ${JSON.stringify(pair)},`).join('\n')}
]
`
}

// Loosely, so that most of what's left is really missing: without brand suffixes, collaborations and versions in brackets.
const filler = new Set('audio acoustics acoustic x and the by headphone headphones crinacle gizaudio hbb hangout drop jadeaudio fiio letshuoer shuoer wireless mk'.split(' '))
const gist = (name: string) => [...new Set(name.normalize('NFKD').replace(/\p{M}|\(.*?\)|\[.*?\]/gu, '').toLowerCase()
  .replace(/\b(?:ii|2nd)\b/g, '2').replace(/\biii\b/g, '3').replace(/^tin /, 'tinhifi ').replace(/(?<=[a-z])(?=\d)|(?<=\d)(?=[a-z])/g, ' ').split(/[^a-z\d]+/)
  .filter(word => word && !filler.has(word)))].sort().join(' ')

export function lacking(books: Book[], names: string[], least = 3) {
  const have = new Set(names.map(gist)), seen = new Map<string, { name: string; count: number }>()
  for (const book of books) {
    for (const [key, name] of new Map(bookEntries(book).map(({ name }) => [gist(name), name]))) {
      if (!key || have.has(key)) continue
      const entry = seen.get(key) ?? { name, count: 0 }
      entry.count++
      seen.set(key, entry)
    }
  }
  return [...seen.values()].filter(({ count }) => count >= least).sort((a, b) => b.count - a.count).map(({ name }) => name)
}

if (import.meta.main) {
  const listed = (await Bun.file(join(import.meta.dir, 'models.txt')).text()).split(/\r?\n/)
    .filter(line => line && line[0] !== '#').map(line => line.split('\t')[0])
  const names = (await Bun.file(join(root, 'public/autoeq.txt')).text()).trim().split(/\r?\n/)
  if (names.length !== saved.codes.length || catalogFingerprint(names) !== saved.fingerprint) throw new Error('public/autoeq.txt and src/measurementIndex.ts differ.')

  const { sha: revision } = await (await download(`https://api.github.com/repos/${autoEqRepository}/commits/HEAD`)).json() as { sha: string }
  const after = await autoEq(revision), old = revision === saved.revision ? after : await autoEq(saved.revision)
  // What the app uses now, with the version of the file.
  const before = names.map((name, row): Row => {
    const fixture = saved.fixtures[saved.alphabet.indexOf(saved.codes[row])]
    if (!fixture) return { name, found: null }
    const [directory, key] = fixture, file = saved.files[name] ?? name, known = old.get(file)
    return { name, found: { directory, key, file, sha: known?.directory === directory ? known.sha : '' } }
  })

  const books: Book[] = [], extra: Map<string, Found>[] = []
  for (const collection of collections) if (collection.allowed) extra.push(await collected(collection))
  listed.push(...extra.flatMap(models => [...models.keys()]))
  const unmeasured = new Map([...names, ...after.keys(), ...listed].filter(name => !after.get(name)).map(name => [spelling(name), name]))
  for (const reviewer of reviewers) {
    try {
      const book = await (await download(`${reviewer.url}/data/phone_book.json`)).json() as Book
      books.push(book)
      if (reviewer.allowed) extra.push(await reviewed(reviewer, book, unmeasured))
    } catch (error) {
      if (reviewer.allowed) throw error // Otherwise its models would look lost.
      console.warn(`Couldn’t read the names from ${reviewer.url}: ${error}`)
    }
  }

  const { rows, added, renamed, changes } = merge(before, after, extra, listed)
  const show = (title: string, list: string[]) => { if (list.length) console.log(`\n${title} (${list.length}):\n  ${list.join('\n  ')}`) }
  const measured = new Set(rows.filter(row => row.found).map(row => row.name))
  show('New', added.map(name => measured.has(name) ? name : `${name}, no measurement`))
  show('Already here in another spelling', renamed.map(([known, name]) => `${name} is ${known}`))
  show('Has a measurement now', changes.filter(({ what }) => what === 'measured').map(({ name }) => name))
  const risky = changes.filter(({ what }) => what !== 'measured')
  show('Would change for people who already use them', risky.map(({ name, what }) => `${name}: ${{
    lost: 'measurement is gone', moved: 'uses a different measurement', edited: 'measurement was edited' }[what as 'lost' | 'moved' | 'edited']}`))
  const upstream = new Set([...after.keys(), ...listed])
  show('No longer in AutoEq or scripts/models.txt, but stays in our list', names.filter(name => !upstream.has(name) && !renamed.some(([known]) => known === name)))
  const rigs = new Set(rows.flatMap(({ found }) => found && !Object.hasOwn(sources, found.key) ? [found.key] : []))
  show('Rigs without a calibration, so no Diamond', [...rigs].sort())
  show('Measured by at least three reviewers, but missing here. Check the name with its maker, then add it to scripts/models.txt',
    lacking(books, rows.map(row => row.name)))

  if (risky.length && !Bun.argv.includes('--accept')) {
    console.error('\nNothing was saved. Look at the changes above, then run it again with --accept.')
    process.exit(1)
  }
  await Promise.all([
    Bun.write(join(root, 'public/autoeq.txt'), rows.map(row => row.name).join('\n')),
    Bun.write(join(root, 'src/measurementIndex.ts'), indexSource(rows, revision)),
  ])
  console.log(`\n${rows.length} headphones, ${measured.size} with a measurement. AutoEq ${revision.slice(0, 8)}${revision === saved.revision ? ', nothing new there' : ''}.`)
}
