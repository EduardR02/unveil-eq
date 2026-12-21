import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { flat } from '../src/grid'
import { focusDirection, preference, rangeDirection } from '../src/inference'
import { decodeSession, fresh, type Session } from '../src/session'
import { tuningPayload } from '../src/tuningResearch'
import { fileNumbers, listeningSummary, picks } from '../src/listening'
import worker from '../worker'
import { activityDelta, startSource, type ActivityHistory } from '../src/activity'

const schema = (await Promise.all(['0001_research', '0002_activity', '0003_starting_eq'].map(name =>
  Bun.file(new URL(`../migrations/${name}.sql`, import.meta.url)).text()))).join('\n')
const models = (await Bun.file(new URL('../public/autoeq.txt', import.meta.url)).text()).trim().split(/\r?\n/)
const session: Session = { ...fresh(), name: models[3], seed: 78234617, balanceEnd: 2, finishedEarly: true,
  marks: [{ lo: 7400, hi: 8000, pass: 1, db: 5, excluded: true }],
  choices: [
    { direction: focusDirection('low', 1), value: 0.6 },
    { direction: focusDirection('high', 2), value: null },
    { direction: rangeDirection(100, 300, 3), value: -0.75, fineTune: true, range: { lowHz: 100, highHz: 300 } },
  ] }
const tuningRef = 'a1939999-eaa5-402a-a68f-dc528f36d2dc'
const data = tuningPayload(session, flat(), preference(session.choices), models, tuningRef)!
const site = 'https://test.invalid'
function setup() {
  const db = new Database(':memory:')
  db.exec(schema)
  const limiter = { async limit() { return { success: true } } }
  const env = { DB: { prepare(sql: string) { return { bind(...args: (number|string|null)[]) { return { async run() { return db.run(sql, ...args) } } } } } }, VISITS: limiter, SUBMISSIONS: limiter }
  async function send(path: string, value: unknown, origin = site) {
    const body = JSON.stringify(value)
    const request = new Request(`${site}/api/${path}`, { method: 'POST', body,
      headers: { origin, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), 'cf-connecting-ip': '192.0.2.33' } })
    const response = await worker.fetch(Object.assign(request, { cf: { country: 'DE' } }), env)
    return response.status
  }
  return { db, send }
}

test('post-balance and final curves differ after a manual edit, with no identity or location in research', async () => {
  const { db, send } = setup()
  try {
    expect(await send('tuning', data)).toBe(204)
    const row = db.query('SELECT * FROM tunings').get() as { data: string }
    expect(row).toMatchObject({ model: 3, marks: 1, target: 'none', fine_tunes: 1, ties: 1, completed: 1 })
    const saved = JSON.parse(row.data)
    expect(saved).not.toHaveProperty('feedback')
    expect(db.query('SELECT * FROM feedback').all()).toEqual([])
    expect(saved.choices[2].range).toEqual([100, 300])
    expect(saved.marks[0].excluded).toBe(true)
    expect(saved.afterBalance).not.toEqual(saved.preference)
    expect(saved.afterBalance).toEqual([...preference(session.choices.slice(0, 2))].filter((_, i) => i % 4 === 0).map(x => Math.round(x * 100) || 0))
    expect(row.data).not.toContain(session.name)
    expect(row.data).not.toContain(String(session.seed))
    expect(JSON.stringify(row)).not.toMatch(/192\.0\.2|DE|country/)
  } finally { db.close() }
})

test('research stores linear timing only when enabled and rejects invalid settings or extension fields', async () => {
  const { db, send } = setup()
  try {
    expect(data.settings).not.toHaveProperty('linearSeconds')
    const settings = { ...session.settings, linearSeconds: 30 }
    const body = tuningPayload({ ...session, settings }, flat(), preference(session.choices), models, tuningRef)!
    for (const invalid of [{ linearSeconds: 1 }, { linearSeconds: 201 }, { linearSeconds: '30' }, { linearSeconds: null }, { notes: 'private' }]) {
      expect(await send('tuning', { ...body, settings: { ...settings, ...invalid } })).toBe(400)
    }
    expect(await send('tuning', body)).toBe(204)
    const row = db.query('SELECT data FROM tunings').get() as { data: string }
    expect(JSON.parse(row.data).settings).toStrictEqual(settings)
  } finally { db.close() }
})

test('feedback can precede export, links to just its tuning, and keeps both ratings and the comment once', async () => {
  const { db, send } = setup()
  try {
    const feedback = { stock: 'muchBetter', previousEQ: 'slightlyBetter', comment: "Bass is great.\\nI’m not sure about the highs.", tuningRef }
    expect(await send('feedback', feedback)).toBe(204)
    expect(db.query('SELECT * FROM tunings').all()).toEqual([])
    expect(await send('tuning', data)).toBe(204)
    expect(await send('feedback', feedback)).toBe(204)
    expect(db.query(`SELECT model, stock, previous_eq, comment FROM feedback
      JOIN tunings ON tuning_ref = json_extract(data, '$.tuningRef')`).all()).toEqual([
      { model: 3, stock: feedback.stock, previous_eq: feedback.previousEQ, comment: feedback.comment },
    ])
  } finally { db.close() }
})

test('unlinked comments and either rating work without sending a preset', async () => {
  const { db, send } = setup()
  try {
    const answers = [
      { stock: null, previousEQ: null, comment: 'ä'.repeat(1000) },
      { stock: 'same', previousEQ: null, comment: '' },
      { stock: null, previousEQ: 'worse', comment: "Don't change the bass." },
      { stock: 'better', previousEQ: null, comment: '' },
    ]
    for (const answer of answers) expect(await send('feedback', { ...answer, tuningRef: null })).toBe(204)
    expect(db.query('SELECT stock, previous_eq AS previousEQ, comment FROM feedback WHERE tuning_ref IS NULL ORDER BY rowid').all()).toEqual(answers)
    expect(db.query('SELECT * FROM tunings').all()).toEqual([])
  } finally { db.close() }
})

test('reject blank, oversized, malformed and cross-site feedback', async () => {
  const { db, send } = setup()
  try {
    const answer = { stock: null, previousEQ: null, comment: 'Less harsh', tuningRef: null }
    for (const invalid of [{ comment: '  ' }, { comment: 'a'.repeat(1001) }, { comment: null }, { comment: 'a\0b' },
      { stock: 'muchWorse' }, { previousEQ: 'constructor' }, { tuningRef: 'me' }, { session: 'private' }]) {
      expect(await send('feedback', { ...answer, ...invalid })).toBe(400)
    }
    expect(await send('feedback', answer, 'https://other.invalid')).toBe(403)
    expect(await send('feedback', { ...answer, comment: 'a'.repeat(8192) })).toBe(413)
    expect(db.query('SELECT * FROM feedback').all()).toEqual([])
  } finally { db.close() }
})

test('a private starting preset is withheld even when named after a catalog model', () => {
  for (const name of [models[0], 'personal-room-preset.txt']) {
    const privateBase = flat().fill(6)
    const safe = tuningPayload({ ...session, name, base: [...privateBase] }, privateBase, flat(), models, tuningRef)
    expect(safe).toMatchObject({ model: null, target: null, correction: null })
    expect(JSON.stringify(safe)).not.toContain(name)
  }
})

test('imported mono and stereo EQs never identify a model or contribute a correction, even with a catalog name', async () => {
  const { db, send } = setup()
  try {
    const curve = flat().fill(6)
    const source: Session = { ...session, base: [...curve], startingTarget: 'Imported' }
    const safe = { ...data, model: null, target: null, correction: null }
    for (const stereo of [undefined, [...flat().fill(2)]]) {
      const body = tuningPayload({ ...source, stereo }, curve, preference(session.choices), models, tuningRef)
      expect(body).toEqual(safe)
    }
    for (const extra of [{ model: 3 }, { target: 'Imported' }, { correction: data.correction }, { stereo: source.base }]) {
      expect(await send('tuning', { ...safe, ...extra })).toBe(400)
    }
    expect(await send('tuning', safe)).toBe(204)
    expect(db.query('SELECT data FROM tunings').get()).toEqual({ data: JSON.stringify(safe) })
  } finally { db.close() }
})

test('reject free text, invalid ranges, unwanted properties, cross-site and oversized submissions without persisting them', async () => {
  const { db, send } = setup()
  try {
    for (const invalid of [{ model: 'personal.txt' }, { name: 'me' }, { marks: [{ ...data.marks[0], file: 'music.flac' }] },
      { choices: [{ ...data.choices[2], range: [300, 100] }] }, { preference: [1000] }, { catalog: -1 },
      { tuningRef: 'private.txt' }, { feedback: { comment: 'draft' } }]) {
      expect(await send('tuning', { ...data, ...invalid })).toBe(400)
    }
    expect(await send('tuning', data, 'https://other.invalid')).toBe(403)
    expect(await send('tuning', 'a'.repeat(131072))).toBe(413)
    expect(db.query('SELECT * FROM tunings').all()).toEqual([])
  } finally { db.close() }
})

test('music actions accumulate separately from plays, rejecting unlisted videos, URLs and personal data', async () => {
  const { db, send } = setup()
  try {
    const actions = ['add:files', 'connect:tab', 'click:playlist', ...picks.map(p => `click:${p.id}`)]
    for (const action of actions) expect(await send('music', action)).toBe(204)
    expect(db.query("SELECT count(*) AS n FROM music_usage WHERE event LIKE 'play:%'").get()).toEqual({ n: 0 })
    const plays = ['play:file', 'play:tab']
    for (const play of plays) expect(await send('music', play)).toBe(204)
    expect(await send('music', 'click:playlist')).toBe(204)
    for (const bad of ['choose:builtIn', 'play:bugablue', 'play:marriage-of-figaro',
      'click:unlisted123', 'https://example.com', 'play:private.mp3', { name: 'click:playlist' }, ['play:tab']]) {
      expect(await send('music', bad)).toBe(400)
    }
    expect(await send('music', 'play:tab', 'https://other.invalid')).toBe(403)
    expect(await send('music', 'a'.repeat(65))).toBe(413)
    expect(db.query('SELECT event, total FROM music_usage WHERE total > 1').all()).toEqual([{ event: 'click:playlist', total: 2 }])
    expect(db.query('SELECT sum(total) AS n FROM music_usage').get()).toEqual({ n: actions.length + plays.length + 1 })
    expect(db.query('SELECT * FROM traffic').all()).toEqual([])
  } finally { db.close() }
})

test('resuming a tuning ignores retired recordings without dropping choices or other sources', () => {
  const restored = decodeSession({ ...session, choices: [
    { ...session.choices[0], music: ['bugablue'] },
    { ...session.choices[1], music: ['marriage-of-figaro', 4, 'tab'] },
    { ...session.choices[2], music: [4, 'bugablue'] },
  ] })
  expect(restored.choices).toEqual([
    session.choices[0], { ...session.choices[1], music: [4, 'tab'] }, { ...session.choices[2], music: [4] },
  ])
  expect(listeningSummary(restored.choices)).toEqual({ rounds: 2, files: 1, tab: true })
  expect(listeningSummary(restored.choices.slice(0, 1))).toBeNull()
})

test('shared listening counts deduplicate auditions, follow undo and never identify files or infer songs from a tab', async () => {
  const { db, send } = setup()
  try {
    const file = (name: string) => new File(['abc'], name, { lastModified: 25 })
    const key = fileNumbers([])
    const first = key(file('private.mp3'))
    const saved: Session = { ...session, choices: [
      { ...session.choices[0], music: [first, 'tab'] },
      { ...session.choices[1], music: ['tab', key(file('private.mp3'))] },
      { ...session.choices[2], music: [key(file('different.mp3'))] },
    ] }
    expect(listeningSummary(saved.choices.slice(0, -1))).toEqual({ rounds: 2, tab: true, files: 1 })
    expect(fileNumbers(saved.choices)(file('third.mp3'))).toBeGreaterThan(2)
    expect(listeningSummary([{ music: ['tab'] }, {}])).toEqual({ rounds: 1, tab: true, files: 0 })
    expect(data.listening).toBeNull()
    const body = tuningPayload(saved, flat(), preference(saved.choices), models, tuningRef)!
    expect(body.choices).toEqual(data.choices)
    expect(body.listening).toEqual({ rounds: 3, tab: true, files: 2 })
    expect(await send('tuning', body)).toBe(204)
    for (const invalid of [{ files: -1 }, { builtIns: 0 }, { rounds: 0 }, { rounds: 4 }, { tab: 'title' }, { file: 'private.mp3' },
      { rounds: 1, files: 0, tab: false }]) {
      expect(await send('tuning', { ...body, listening: { ...body.listening, ...invalid } })).toBe(400)
    }
    const decoded = decodeSession(structuredClone(saved))
    expect(decoded.choices.map(c => c.music)).toEqual(saved.choices.map(c => c.music))
    for (const badMusic of ['tab', [0], [-1], [1.5], ['private.mp3']]) {
      const stripped = decodeSession({ ...structuredClone(saved), choices: [{ ...session.choices[0], music: badMusic }] })
      expect(stripped.choices).toHaveLength(1)
      expect(stripped.choices[0].music).toBeUndefined()
    }
    const rows = db.query('SELECT data FROM tunings').all()
    expect(rows).toEqual([{ data: JSON.stringify(body) }])
    expect(JSON.stringify(body)).not.toMatch(/mp3|bugablue|marriage-of-figaro/)
  } finally { db.close() }
})

test('opening Export is not an export; copying, downloading and layer exports count without a research row', async () => {
  const { db, send } = setup()
  const seen: ActivityHistory = {}
  try {
    for (const action of ['open', 'see_export', 'layer_download'] as const) {
      expect(await send('activity', activityDelta(seen, '2026-12-19', action))).toBe(204)
    }
    expect(db.query('SELECT * FROM daily_activity').get()).toMatchObject({ opened_export: 1, exported_full: 0, exported_any: 1 })
    for (const action of ['full_copy', 'full_download', 'open', 'full_copy'] as const) {
      expect(await send('activity', activityDelta(seen, '2026-12-19', action))).toBe(204)
    }
    expect(db.query('SELECT * FROM daily_activity').get()).toMatchObject({
      active_browsers: 1, exported_full: 1, exported_any: 1, full_copies: 2, full_downloads: 1,
    })
    expect(db.query('SELECT * FROM tunings').all()).toEqual([])
    expect(db.query('SELECT * FROM activity WHERE event LIKE \'funnel_%\'').all()).toEqual([])
  } finally { db.close() }
})

test('repeated passes, direct entry and returning browsers count separately from ordered conversion', async () => {
  const { db, send } = setup()
  const seen: ActivityHistory = {}
  try {
    for (const action of ['open', 'balance_choice', 'balance_finish', 'sweep_manual', 'sweep_play', 'sweep_play',
      'sweep_end', 'full_download', 'balance_choice', 'balance_finish'] as const) {
      expect(await send('activity', activityDelta(seen, '2026-12-18', action))).toBe(204)
    }
    expect(db.query("SELECT * FROM activity WHERE event='funnel_export'").get()).toBeNull()
    db.run("UPDATE activity SET day=date('now','-1 day')")
    // An open tab crosses midnight. Reaching Export again should not create a new browser.
    expect(await send('activity', activityDelta(seen, '2026-12-19', 'full_copy'))).toBe(204)
    expect(await send('activity', activityDelta({}, '2026-12-19', 'open'))).toBe(204)
    const totals = (name: string) => db.query('SELECT * FROM activity_totals WHERE event=?').get(name)
    expect(totals('open')).toMatchObject({ distinct_browsers: 2, browser_days: 3 })
    expect(totals('sweep_listen')).toMatchObject({ distinct_browsers: 1, actions: 3 })
    expect(totals('export_full')).toMatchObject({ distinct_browsers: 1, browser_days: 2, actions: 2 })
    expect(totals('funnel_export')).toMatchObject({ distinct_browsers: 1, actions: 1 })
    expect(db.query("SELECT * FROM daily_activity WHERE day=date('now')").get()).toMatchObject({ first_seen: 1, returning_browsers: 1 })
  } finally { db.close() }
})

test('only real listening or tuning starts count, once per starting sound across edits, steps and session switches', async () => {
  const { db, send } = setup()
  const started = new WeakSet<number[]>(), seen: ActivityHistory = {}
  const imported: Session = { ...session, name: 'private.txt', base: [...flat()], stereo: [...flat().fill(2)], startingTarget: 'Imported' }
  try {
    for (const action of ['open', 'see_sweep', 'see_balance', 'see_export', 'full_download'] as const) {
      expect(startSource(started, imported, action)).toBeUndefined()
    }
    for (const s of [imported, session, { ...session, base: [...flat()], startingTarget: 'Diamond' },
      { ...session, base: [...flat()], startingTarget: 'AutoEq' }, { ...session, base: [...flat()] },
      { ...imported, pass: 2 }] as Session[]) {
      const action = s.base.length ? 'sweep_play' : 'play_tab'
      const changes = activityDelta(seen, '2026-12-19', action, startSource(started, s, action))
      expect(await send('activity', changes)).toBe(204)
      expect(startSource(started, { ...s, choices: [] }, 'balance_choice')).toBeUndefined()
    }
    expect(db.query('SELECT * FROM daily_starts').get()).toMatchObject({
      starts: 5, with_preset: 4, no_eq: 1, diamond: 1, imported: 1, autoeq: 1, saved: 1,
    })
    expect(db.query("SELECT * FROM activity_totals WHERE event='start_preset'").get()).toMatchObject({
      actions: 4, distinct_browsers: 1,
    })
    expect(db.query('SELECT * FROM tunings').all()).toEqual([])
  } finally { db.close() }
})

test('start counts require a listening action, a single category and matching totals', async () => {
  const { db, send } = setup()
  try {
    for (const packet of [
      [['start_imported', 2]],
      [['see_sweep', 2], ['start_any', 2], ['start_none', 2]],
      [['play_file', 2], ['start_any', 2], ['start_imported', 2]],
      [['play_tab', 2], ['start_any', 2], ['start_preset', 2], ['start_diamond', 2], ['start_imported', 2]],
      [['play_tab', 2], ['start_any', 2], ['start_preset', 2], ['start_private.txt', 2]],
    ]) expect(await send('activity', packet)).toBe(400)
    expect(db.query('SELECT * FROM activity').all()).toEqual([])
  } finally { db.close() }
})

test('invalid activity packets cannot inject names, dates, duplicates or arbitrary counters', async () => {
  const { db, send } = setup()
  try {
    for (const bad of [[], [['private.mp3', 1]], [['open', 3]], [['open', 0.1]], [['open', 1, 'user']],
      [['open', 1], ['open', 0]], [['sweep_play', '1']], { event: 'open' }]) {
      expect(await send('activity', bad)).toBe(400)
    }
    expect(await send('activity', [['open', 2]], 'https://other.invalid')).toBe(403)
    expect(await send('activity', 'a'.repeat(161))).toBe(413)
    expect(db.query('SELECT * FROM activity').all()).toEqual([])
  } finally { db.close() }
})

test('views, stage reaches and foreground seconds accumulate without event rows', async () => {
  const { db, send } = setup()
  try {
    expect(await send('visit', [1, 1, 1, 0, 0])).toBe(204)
    expect(await send('visit', [0, 0, 0, 60, 3])).toBe(204)
    expect(await send('visit', [0, 0, 1, 30, 20])).toBe(204)
    for (const bad of [[0, 0, 0, 121, 0], [1, 0, 0, 0, 0], [1, 0, 1, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 1, 32], [0, 1, 1, 5, 'title']]) {
      expect(await send('visit', bad)).toBe(400)
    }
    expect(db.query('SELECT country, seconds FROM traffic').all()).toEqual([{ country: 'DE', seconds: 90 }])
    expect(db.query('SELECT * FROM daily').get()).toMatchObject({ browsers: 1, visits: 1, views: 2, minutes_per_visit: 1.5,
      sweep: 1, balance: 1, fine_tune: 1, compare: 0, export: 1 })
  } finally { db.close() }
})
