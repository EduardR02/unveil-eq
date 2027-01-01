import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { flat, OCT } from '../src/grid'
import { focusDirection, preference, propose, rangeDirection, roundLimit } from '../src/inference'
import { limitEQ } from '../src/upperEQ'
import { decodeSession, fresh, type Session } from '../src/session'
import { tuningPayload, tuningStateHash } from '../src/tuningResearch'
import { fileNumbers, listeningSummary, picks } from '../src/listening'
import worker from '../worker'
import { activityDelta, startSource, type ActivityHistory } from '../src/activity'

const schema = (await Promise.all(['0001_research', '0002_activity', '0003_starting_eq', '0004_telemetry'].map(name =>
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
function setup(options: { visitsAllowed?: boolean; submissionsAllowed?: boolean } = {}) {
  const db = new Database(':memory:')
  db.exec(schema)
  let batchCalls = 0
  const visitsLimiter = { async limit() { return { success: options.visitsAllowed ?? true } } }
  const submissionsLimiter = { async limit() { return { success: options.submissionsAllowed ?? true } } }
  const env = {
    DB: {
      prepare(sql: string) {
        return {
          bind(...args: (number | string | null)[]) {
            return {
              async run() { return db.run(sql, ...args) },
            }
          },
        }
      },
      async batch(statements: { run(): Promise<unknown> }[]) {
        batchCalls++
        const results = []
        for (const stmt of statements) results.push(await stmt.run())
        return results
      },
    },
    VISITS: visitsLimiter,
    SUBMISSIONS: submissionsLimiter,
  }
  async function send(path: string, value: unknown, origin = site) {
    const body = JSON.stringify(value)
    const request = new Request(`${site}/api/${path}`, { method: 'POST', body,
      headers: { origin, 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(body)), 'cf-connecting-ip': '192.0.2.33' } })
    const response = await worker.fetch(Object.assign(request, { cf: { country: 'DE' } }), env)
    return response.status
  }
  return { db, send, get batchCalls() { return batchCalls } }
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
    const monoSafe = { ...data, model: null, target: null, correction: null, imported: true, stereo: false }
    const stereoSafe = { ...monoSafe, stereo: true }
    expect(tuningPayload(source, curve, preference(session.choices), models, tuningRef)).toEqual(monoSafe)
    expect(tuningPayload({ ...source, stereo: [...flat().fill(2)] }, curve, preference(session.choices), models, tuningRef)).toEqual(stereoSafe)
    for (const extra of [{ model: 3 }, { target: 'Imported' }, { correction: data.correction }, { stereo: source.base }, { imported: false, stereo: true }]) {
      expect(await send('tuning', { ...monoSafe, ...extra })).toBe(400)
    }
    expect(await send('tuning', monoSafe)).toBe(204)
    expect(db.query('SELECT data FROM tunings').get()).toEqual({ data: JSON.stringify(monoSafe) })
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

test('a tuning made with an earlier headphone list is stored with the fingerprint of that list', async () => {
  const { db, send } = setup()
  try {
    const earlier = { ...data, catalog: 2773241529, model: models.length + 5 }
    expect(await send('tuning', earlier)).toBe(204)
    expect(db.query('SELECT data FROM tunings').all()).toEqual([{ data: JSON.stringify(earlier) }])
    for (const invalid of [{ catalog: 2 ** 32 }, { catalog: 0.5 }, { catalog: '2773241529' }, { catalog: null }, { model: -1 }, { model: 65536 }]) {
      expect(await send('tuning', { ...earlier, ...invalid })).toBe(400)
    }
  } finally { db.close() }
})

test('music actions accumulate separately from plays, rejecting unlisted videos, URLs and personal data', async () => {
  const { db, send } = setup()
  try {
    const actions = ['add:files', 'add:preview', 'connect:tab', 'click:playlist', ...picks.map(p => `click:${p.id}`)]
    for (const action of actions) expect(await send('telemetry', { music: [[action, 1]] })).toBe(204)
    expect(db.query("SELECT count(*) AS n FROM music_usage WHERE event LIKE 'play:%'").get()).toEqual({ n: 0 })
    const plays = ['play:file', 'play:tab']
    for (const play of plays) expect(await send('telemetry', { music: [[play, 1]] })).toBe(204)
    expect(await send('telemetry', { music: [['click:playlist', 1]] })).toBe(204)
    for (const bad of ['choose:builtIn', 'play:bugablue', 'play:marriage-of-figaro',
      'click:unlisted123', 'https://example.com', 'play:private.mp3']) {
      expect(await send('telemetry', { music: [[bad, 1]] })).toBe(400)
    }
    expect(await send('telemetry', { music: [['play:tab', 1]] }, 'https://other.invalid')).toBe(403)
    expect(db.query('SELECT event, total FROM music_usage WHERE total > 1').all()).toEqual([{ event: 'click:playlist', total: 2 }])
    expect(db.query('SELECT sum(total) AS n FROM music_usage').get()).toEqual({ n: actions.length + plays.length + 1 })
    expect(db.query('SELECT * FROM traffic').all()).toEqual([])
  } finally { db.close() }
})

test('resumed files avoid both private and shared track numbers without opting private listening into research', () => {
  const choices: Session['choices'] = [
    { ...session.choices[0], music: [4] },
    { ...session.choices[1], balance: { version: 3, tracks: [8, 'tab'], support: 0.7 } },
  ]
  const next = fileNumbers(choices)
  const file = new File(['abc'], 'private.flac', { lastModified: 1 })
  expect(next(file)).toBeGreaterThan(8)
  expect(listeningSummary(choices)).toEqual({ rounds: 1, files: 1, tab: false })
  expect(listeningSummary(choices.slice(1))).toBeNull()
  const body = tuningPayload({ ...session, choices }, flat(), preference(choices), models, tuningRef)!
  expect(body.listening).toEqual({ rounds: 1, files: 1, tab: false })
  expect(body.choices).toEqual(data.choices.slice(0, 2))
})

test('resumed file numbers wrap safely past the largest track key and skip both kinds of evidence', () => {
  const max = Number.MAX_SAFE_INTEGER
  const file = (name: string) => new File(['abc'], name, { lastModified: 1 })
  for (const sharedMax of [false, true]) {
    const { choices } = decodeSession({ ...session, choices: [
      { ...session.choices[0], music: [1, 'tab', sharedMax ? max : max - 1] },
      { ...session.choices[1], balance: { version: 3, tracks: [3, sharedMax ? max - 1 : max] } },
    ] })
    const next = fileNumbers(choices)
    const ids = ['a', 'b', 'a', 'c'].map(name => next(file(name)))
    expect(ids).toEqual([2, 4, 2, 5])
    const saved = [...choices, { ...session.choices[0], balance: { version: 3, tracks: ids } }]
    const reopened = decodeSession(JSON.parse(JSON.stringify({ ...session, choices: saved })))
    expect(reopened.choices).toStrictEqual(saved)
    expect(fileNumbers(reopened.choices)(file('d'))).toBe(6)
  }

  const next = fileNumbers([{ music: [max - 1, 1, 3] }])
  expect(['a', 'b', 'c', 'a'].map(name => next(file(name)))).toEqual([max, 2, 4, max])
})

test('research captures a completed upper-limited Balance and later edits without sending local evidence', async () => {
  const { db, send } = setup()
  try {
    const source: Session = { ...fresh(), seed: 78234617, upperHz: 8000 }
    const { choices, seed, upperHz } = source
    for (let i = 0; i < roundLimit; i++) {
      const question = propose(choices, seed, upperHz)
      if (question.done) break
      choices.push({ direction: question.direction, value: i === 0 ? 0.5 : 0,
        balance: { version: 3, upperHz, support: 0.8173, tracks: [97, 'tab'] } })
    }
    source.balanceEnd = choices.length
    const balanced = limitEQ(preference(choices), upperHz)
    choices.push(session.choices[2])
    const final = limitEQ(preference(choices), upperHz)
    const body = tuningPayload(source, flat(), final, models, tuningRef)!
    expect(body.balanceComplete).toBe(true)
    expect(body.balanceEnd).toBe(source.balanceEnd)
    expect(body.listening).toBeNull()
    expect(await send('tuning', body)).toBe(204)
    const row = db.query('SELECT data FROM tunings').get() as { data: string }
    const saved = JSON.parse(row.data)
    const samples = (curve: typeof final) => [...curve].filter((_, i) => i % (OCT / 24) === 0).map(x => Math.round(x * 100) || 0)
    expect(saved.afterBalance).toEqual(samples(balanced))
    expect(saved.preference).toEqual(samples(final))
    expect(saved.preference).not.toEqual(saved.afterBalance)
    expect(row.data).not.toMatch(/"balance"|"tracks"|"support"|"tab"/)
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

const batchActivity = (changes: ReturnType<typeof activityDelta>) =>
  changes.map(([event, reach]) => [event, 1, reach > 0 ? 1 : 0, reach === 2 ? 1 : 0])

test('opening Export is not an export; copying, downloading and layer exports count without a research row', async () => {
  const { db, send } = setup()
  const seen: ActivityHistory = {}
  try {
    for (const action of ['open', 'see_export', 'layer_download'] as const) {
      expect(await send('telemetry', { activity: batchActivity(activityDelta(seen, '2026-12-19', action)) })).toBe(204)
    }
    expect(db.query('SELECT * FROM daily_activity').get()).toMatchObject({ opened_export: 1, exported_full: 0, exported_any: 1 })
    for (const action of ['full_copy', 'full_download', 'open', 'full_copy'] as const) {
      expect(await send('telemetry', { activity: batchActivity(activityDelta(seen, '2026-12-19', action)) })).toBe(204)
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
      expect(await send('telemetry', { activity: batchActivity(activityDelta(seen, '2026-12-18', action)) })).toBe(204)
    }
    expect(db.query("SELECT * FROM activity WHERE event='funnel_export'").get()).toBeNull()
    db.run("UPDATE activity SET day=date('now','-1 day')")
    // An open tab crosses midnight. Reaching Export again should not create a new browser.
    expect(await send('telemetry', { activity: batchActivity(activityDelta(seen, '2026-12-19', 'full_copy')) })).toBe(204)
    expect(await send('telemetry', { activity: batchActivity(activityDelta({}, '2026-12-19', 'open')) })).toBe(204)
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
      expect(await send('telemetry', { activity: batchActivity(changes) })).toBe(204)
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
      [['start_imported', 1, 1, 1]],
      [['see_sweep', 1, 1, 1], ['start_any', 1, 1, 1], ['start_none', 1, 1, 1]],
      [['play_file', 1, 1, 1], ['start_any', 1, 1, 1], ['start_imported', 1, 1, 1]],
      [['play_tab', 1, 1, 1], ['start_any', 1, 1, 1], ['start_preset', 1, 1, 1], ['start_diamond', 1, 1, 1], ['start_imported', 1, 1, 1]],
      [['play_tab', 1, 1, 1], ['start_any', 1, 1, 1], ['start_preset', 1, 1, 1], ['start_private.txt', 1, 1, 1]],
    ]) expect(await send('telemetry', { activity: packet })).toBe(400)
    expect(db.query('SELECT * FROM activity').all()).toEqual([])
  } finally { db.close() }
})

test('invalid activity packets cannot inject names, dates, duplicates or arbitrary counters', async () => {
  const { db, send } = setup()
  try {
    for (const bad of [[], [['private.mp3', 1, 1, 0]], [['open', 1, 3, 0]], [['open', 0.1, 0, 0]], [['open', 1, 1, 'user']],
      [['open', 1, 1, 0], ['open', 1, 0, 0]], [['sweep_play', '1', 0, 0]], { event: 'open' }]) {
      expect(await send('telemetry', { activity: bad })).toBe(400)
    }
    expect(await send('telemetry', { activity: [['open', 1, 1, 1]] }, 'https://other.invalid')).toBe(403)
    expect(db.query('SELECT * FROM activity').all()).toEqual([])
  } finally { db.close() }
})

test('views, stage reaches and foreground seconds accumulate without event rows', async () => {
  const { db, send } = setup()
  try {
    expect(await send('telemetry', { visit: [1, 1, 1, 0, 0] })).toBe(204)
    expect(await send('telemetry', { visit: [0, 0, 0, 60, 3] })).toBe(204)
    expect(await send('telemetry', { visit: [0, 0, 1, 30, 20] })).toBe(204)
    for (const bad of [[0, 0, 0, 601, 0], [1, 0, 0, 0, 0], [1, 0, 1, 0, 0], [0, 0, 0, 0, 0], [0, 0, 0, 1, 32], [0, 1, 1, 5, 'title']]) {
      expect(await send('telemetry', { visit: bad })).toBe(400)
    }
    expect(await send('visit', [1, 1, 1, 0, 0])).toBe(404)
    expect(await send('activity', [['open', 2]])).toBe(404)
    expect(await send('music', 'play:tab')).toBe(404)
    expect(db.query('SELECT country, seconds FROM traffic').all()).toEqual([{ country: 'DE', seconds: 90 }])
    expect(db.query('SELECT * FROM daily').get()).toMatchObject({ browsers: 1, visits: 1, views: 2, minutes_per_visit: 1.5,
      sweep: 1, balance: 1, fine_tune: 1, compare: 0, export: 1 })
  } finally { db.close() }
})

test('batched /api/telemetry updates traffic, device, referrer, activity and music in one D1 batch call', async () => {
  const harness = setup()
  const { db, send } = harness
  try {
    expect(await send('telemetry', {
      visit: [1, 1, 1, 180, 3],
      context: { device: 'desktop', tabAudio: true, referrer: 'reddit.com' },
      activity: [
        ['open', 1, 1, 1],
        ['sweep_play', 2, 1, 1],
        ['sweep_noise', 1, 1, 1],
        ['start_none', 1, 1, 1],
        ['start_any', 1, 1, 1],
        ['export_balanced', 1, 1, 1],
        ['export_editable', 2, 1, 1],
        ['err_file_decode', 2, 1, 1],
      ],
      music: [['add:files', 1], ['play:file', 2]],
    })).toBe(204)
    expect(harness.batchCalls).toBe(1)

    // A reload (visit=0) validates context cleanly without inflating visit/browser counts in device/referrer tables.
    expect(await send('telemetry', {
      visit: [0, 0, 1, 600, 16],
      context: { device: 'mobile', tabAudio: false, referrer: 'direct' },
      activity: [['compare_blind', 1, 1, 1], ['err_audio_context', 1, 1, 1]],
    })).toBe(204)
    expect(harness.batchCalls).toBe(2)

    expect(await send('telemetry', {
      visit: [1, 1, 1, 120, 0],
      context: { device: 'mobile', tabAudio: false, referrer: 'direct' },
    })).toBe(204)

    expect(db.query('SELECT * FROM daily').get()).toMatchObject({
      browsers: 2, visits: 2, views: 3, sweep: 1, balance: 1, export: 1,
    })
    expect(db.query('SELECT * FROM daily_devices').get()).toMatchObject({
      desktop_visits: 1, mobile_visits: 1, tab_audio_visits: 1,
      desktop_browsers: 1, mobile_browsers: 1, tab_audio_browsers: 1,
    })
    expect(db.query('SELECT host, visits, browsers FROM daily_referrers ORDER BY host').all()).toEqual([
      { host: 'direct', visits: 1, browsers: 1 },
      { host: 'reddit.com', visits: 1, browsers: 1 },
    ])
    expect(db.query('SELECT * FROM daily_features').get()).toMatchObject({
      sweep_noise: 1, compare_blind: 1, export_balanced: 1, export_editable: 2,
    })
    const indexes = db.query("SELECT name FROM sqlite_master WHERE type='index'").all() as { name: string }[]
    const indexNames = indexes.map(r => r.name)
    expect(indexNames).toContain('tunings_session_state')
    expect(indexNames).toContain('feedback_session')
    expect(indexNames).not.toContain('tunings_session')
    expect(db.query('SELECT * FROM daily_errors').get()).toMatchObject({
      file_decode: 2, audio_context: 1, tab_capture: 0, measurement_fetch: 0, export_blocked: 0,
    })
    expect(db.query('SELECT event, total FROM music_usage ORDER BY event').all()).toEqual([
      { event: 'add:files', total: 1 },
      { event: 'play:file', total: 2 },
    ])
  } finally { db.close() }
})

test('/api/telemetry enforces validation, size limit, origin and rate limits', async () => {
  const { db, send } = setup()
  try {
    for (const bad of [
      {},
      { extra: true, visit: [1, 1, 1, 0, 0] },
      { visit: [0, 0, 0, 601, 0] },
      { context: { device: 'desktop', tabAudio: true, referrer: 'direct' } },
      { visit: [1, 1, 1, 0, 0], context: { device: 'tablet', tabAudio: false, referrer: 'direct' } },
      { visit: [1, 1, 1, 0, 0], context: { device: 'desktop', tabAudio: true, referrer: 'https://reddit.com/r/headphones' } },
      { visit: [1, 1, 1, 0, 0], context: { device: 'desktop', tabAudio: true, referrer: 'localhost' } },
      { visit: [1, 1, 1, 0, 0], context: { device: 'desktop', tabAudio: true, referrer: '127.0.0.1' } },
      { visit: [1, 1, 1, 0, 0], context: { device: 'desktop', tabAudio: true, referrer: '192.168.1.5' } },
      { visit: [1, 1, 1, 0, 0], context: { device: 'desktop', tabAudio: true, referrer: 'mybox.local' } },
      { visit: [1, 1, 1, 0, 0], context: { device: 'desktop', tabAudio: true, referrer: 'corp.internal' } },
      { visit: [1, 1, 1, 0, 0], context: { device: 'desktop', tabAudio: true, referrer: 'router.lan' } },
      { activity: [] },
      { activity: [['open', 0, 0, 0]] },
      { activity: [['open', 1, 2, 0]] },
      { activity: [['open', 2, 1, 2]] },
      { activity: [['open', 1, 1, 1], ['open', 1, 0, 0]] },
      { activity: [['start_diamond', 1, 1, 1], ['start_any', 1, 1, 1], ['start_preset', 1, 1, 1]] },
      { activity: [['sweep_play', 1, 1, 1], ['start_diamond', 1, 1, 1], ['start_any', 1, 1, 1]] },
      { music: [] },
      { music: [['play:file', 0]] },
      { music: [['play:private.mp3', 1]] },
    ]) {
      expect(await send('telemetry', bad)).toBe(400)
    }
    expect(await send('telemetry', { visit: [1, 1, 1, 0, 0] }, 'https://other.invalid')).toBe(403)
    expect(await send('telemetry', { visit: [1, 1, 1, 0, 0], pad: 'x'.repeat(4100) })).toBe(413)
    expect(db.query('SELECT * FROM traffic').all()).toEqual([])
    expect(db.query('SELECT * FROM activity').all()).toEqual([])
  } finally { db.close() }

  const limited = setup({ visitsAllowed: false })
  try {
    expect(await limited.send('telemetry', { visit: [1, 1, 1, 0, 0] })).toBe(429)
  } finally { limited.db.close() }
})

test('server-side state_hash deduplicates re-exports across reloads/builds while keeping edited revisions and linking feedback via session_id', async () => {
  const { db, send } = setup()
  try {
    const sid = '22222222-2222-4222-8222-222222222222'
    const ref1 = '33333333-3333-4333-8333-333333333333'
    const ref2 = '44444444-4444-4444-8444-444444444444'
    const ref3 = '55555555-5555-4555-8555-555555555555'
    const otherSid = '66666666-6666-4666-8666-666666666666'
    const ref4 = '77777777-7777-4777-8777-777777777777'

    const first = tuningPayload({ ...session, researchId: sid }, flat(), preference(session.choices), models, ref1, undefined, sid, 'abc1234')!
    const reloadSameState = tuningPayload({ ...session, researchId: sid }, flat(), preference(session.choices), models, ref2, undefined, sid, 'def5678')!
    const editedSession: Session = { ...session, researchId: sid, upperHz: 12000 }
    const editedState = tuningPayload(editedSession, flat(), preference(editedSession.choices), models, ref3, undefined, sid, 'def5678')!
    const forkedSession = tuningPayload({ ...session, researchId: otherSid }, flat(), preference(session.choices), models, ref4, undefined, otherSid, 'def5678')!

    expect(await send('tuning', first)).toBe(204)
    // Identical state after reload & new build is deduplicated even with a new tuningRef.
    expect(await send('tuning', reloadSameState)).toBe(204)
    expect(db.query('SELECT count(*) AS n FROM tunings').get()).toEqual({ n: 1 })

    // Editing the session creates a new revision row sharing the same session_id.
    expect(await send('tuning', editedState)).toBe(204)
    expect(db.query('SELECT count(*) AS n FROM tunings').get()).toEqual({ n: 2 })
    expect(db.query('SELECT count(*) AS n FROM tunings WHERE session_id = ?').get(sid)).toEqual({ n: 2 })

    // A forked/different session with the exact same curves is stored separately.
    expect(await send('tuning', forkedSession)).toBe(204)
    expect(db.query('SELECT * FROM daily_tunings').get()).toMatchObject({
      submissions: 3, unique_presets: 2, completed: 2, finished_early: 2,
    })

    // Feedback sent after reload (with ref2, which was deduplicated) still links to sid via session_id.
    expect(await send('feedback', { stock: 'better', previousEQ: null, comment: 'Cleaner treble', tuningRef: ref2, sessionId: sid })).toBe(204)
    expect(db.query('SELECT DISTINCT t.session_id, f.stock, f.comment FROM feedback f JOIN tunings t ON f.session_id = t.session_id').all()).toEqual([
      { session_id: sid, stock: 'better', comment: 'Cleaner treble' },
    ])

    // Canonical state hashing ignores explicit undefined properties just like JSON.stringify.
    const withUndefined = { ...first, settings: { ...first.settings, linearSeconds: undefined } }
    expect(await tuningStateHash(withUndefined)).toBe(await tuningStateHash(first))
  } finally { db.close() }
})
