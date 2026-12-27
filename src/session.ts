import { at, clamp, flat, index, N, type Curve } from './grid'
import { correct, guidedCount, legacyCompleted, type Choice, type Mark } from './inference'
import { balanceLimit, refinementLimit } from './balance'
import { Player } from './audio'
import { applyInverse, validUndo, type SweepUndo } from './sweep-history'
import { shift } from './sweep-time'
import { limitEQ, maxUpperHz, minUpperHz } from './upperEQ'
import { isTrackKey, type TrackKey } from './listening'
import { decodeManual, type ManualFilter } from './manual'
import { exportModes, validFilterLimit, type ExportFit } from './peq'

export const player = new Player()
export const markLimit = 512, choiceLimit = 256
export const stages = ['Start', 'Sweep', 'Balance', 'Fine tune', 'Compare', 'Export'] as const
export type Stage = typeof stages[number]
export type Settings = { low: number; high: number; pace: number; delay: number; linearSeconds?: number }
// A local check scales the contributions actually playing, or sets absolute
// levels when restoring disabled marks. Earlier rebalanced judgments include
// their Balance projection, which must stay frozen under subsequent edits.
export type SweepReview = {
  indices: number[]; strength: number | null; after: number; local?: 'scale' | 'set'
  guided: false // Nothing reads this, but older versions can't open a session without it.
  from?: number[] // Strength heard for each index before scaling or switching off.
  direct?: true // Disable/restore without a listening comparison.
  // Two absolute settings from one gesture share one place in the history.
  second?: { indices: number[]; strength: number }
}
// A model name alone never implies a correction. The saved curve is the
// source of truth, including for older AutoEq and custom starting EQs.
// Imported channels share the same edits. Store their mean and half-difference in dB.
type StartingEQ = { name: string; base: number[]; stereo?: number[]; startingTarget?: 'AutoEq' | 'Diamond' | 'Imported' | 'Shared' }
export type Session = StartingEQ & {
  version: 2 | 3 | 4
  refining?: true
  researchId?: string
  marks: Mark[]; choices: (Choice & { music?: TrackKey[] })[]; pass: number; seed: number; settings: Settings
  balanceEnd?: number // History length at finish; each choice records its own stage.
  finishedEarly?: true // An explicit finish, not a pause caused by editing in Fine tune.
  reviews?: SweepReview[]
  sweepMode?: 'partial' | 'full'
  originalEQ?: StartingEQ
  fit: ExportFit
  upperHz?: number
  manual?: ManualFilter[]
  sharedManual?: ManualFilter[] // What came with a used EQ, to tell whether you changed it.
  sweepUndo?: SweepUndo[]
  resume?: Exclude<Stage, 'Start'>
}
// Older readers must reject a fit they would silently replay as ordinary
// guided answers. Undo and Retry only need the version of the remaining edits.
export function sessionVersion(choices: Session['choices']): Session['version'] {
  if (choices.some(choice => choice.balance?.refine)) return 4
  return choices.some(choice => choice.balance !== undefined) ? 3 : 2
}
const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/
export function isUuidV4(value: unknown): value is string {
  return typeof value === 'string' && uuidV4.test(value)
}
export function newResearchId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID().toLowerCase()
  const bytes = new Uint8Array(16)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes)
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}
export const defaults: Settings = { low: 1000, high: 20000, pace: 6, delay: 190 }
export const exportRates = [44100, 48000, 88200, 96000, 192000]
// A starting EQ already corrects part of what the sweep picks up. Without
// one, play the amounts the listener settled on.
export function defaultSweepMode(base: ArrayLike<number>): Session['sweepMode'] {
  return base.length ? 'partial' : 'full'
}
const defaultFit: ExportFit = { rate: 48000, mode: 'balanced' }
export function fresh(): Session {
  return { version: 2, researchId: newResearchId(), sweepMode: defaultSweepMode([]), name: '', base: [], marks: [], choices: [], pass: 1, seed: Math.floor(Math.random() * 1e8),
    settings: { ...defaults }, fit: { ...defaultFit }, sweepUndo: [], balanceEnd: undefined,
    startingTarget: undefined, originalEQ: undefined, resume: undefined }
}
// Read-only source for the first migration to named sessions.
export const key = 'overtone.session.v1'
export function validRange(low: number, high: number) {
  return low >= 20 && high <= 20000 && high / low >= Math.SQRT2
}
function validBase(base: number[]) {
  return Array.isArray(base) && (!base.length || base.length === N && base.every(x => Number.isFinite(x) && Math.abs(x) <= 36))
}
function decodeStartingEQ({ name, base, stereo, startingTarget }: StartingEQ): StartingEQ {
  const clean: StartingEQ = { name, base: [...base], startingTarget: undefined }
  if (base.length && (startingTarget === 'AutoEq' || startingTarget === 'Diamond' || startingTarget === 'Imported' || startingTarget === 'Shared')) {
    clean.startingTarget = startingTarget
  }
  if (stereo !== undefined) {
    if (clean.startingTarget !== 'Imported' || !validBase(stereo) || stereo.length !== N
      || stereo.some((s, i) => Math.abs(s) + Math.abs(base[i]) > 36 + 1e-10)) throw new Error('Invalid stereo EQ')
    if (stereo.some(Boolean)) clean.stereo = [...stereo]
  }
  return clean
}
function validSession({ version, name, base, marks, choices, pass, seed, settings }: Session) {
  if (!settings || typeof settings !== 'object') return false
  const { low, high, pace, delay, linearSeconds } = settings
  const bounded = (x: number, limit: number) => Number.isFinite(x) && Math.abs(x) <= limit
  if (!Array.isArray(choices) || choices.length > choiceLimit) return false
  // IndexedDB preserves sparse arrays. Array.every would skip missing bins.
  for (const choice of choices) {
    if (!choice || choice.value !== null && !bounded(choice.value, 1)
      || !Array.isArray(choice.direction) || choice.direction.length !== N) return false
    for (const x of choice.direction) if (!bounded(x, 7.000001)) return false
  }
  return typeof name === 'string' && name.length <= 200 && Number.isInteger(pass) && pass > 0 && Number.isInteger(seed)
    && [low, high, pace, delay].every(Number.isFinite) && validRange(low, high)
    && pace >= 2 && pace <= 20 && delay >= 0 && delay <= 1000
    && (linearSeconds === undefined || Number.isFinite(linearSeconds) && linearSeconds >= 2 && linearSeconds <= 200)
    && validBase(base)
    && Array.isArray(marks) && marks.length <= markLimit && marks.every(m => m && Number.isInteger(m.pass) && typeof m.excluded === 'boolean'
      && Number.isFinite(m.lo) && Number.isFinite(m.hi) && m.lo >= 20 - 1e-6 && m.hi <= 20000 + 1e-6
      && (m.hi > m.lo || (version === 2 || version === 3 || version === 4) && m.hi === m.lo && (m.lo >= high || m.hi <= low)) && bounded(m.db, 36))
}
function validStrength(value: number | null, nullable: boolean) {
  if (value === null) return nullable
  return Number.isFinite(value) && value >= 0 && value <= 1
}
function validUpperHz(value: number | undefined): value is number {
  return value !== undefined && Number.isInteger(value) && value >= minUpperHz && value <= maxUpperHz
}

type Balance = NonNullable<Choice['balance']>

// The tag changes how this answer and later answers are replayed. Never
// downgrade a damaged measurement to a legacy additive edit.
function decodeBalance({ balance, fineTune, range }: Choice): Balance {
  if (balance?.version !== 3
    || fineTune !== undefined && fineTune !== false || range !== undefined) throw new Error('Invalid Balance answer')
  const { upperHz, support, tracks } = balance
  if (upperHz !== undefined && !validUpperHz(upperHz)
    || support !== undefined && !validStrength(support, false)
    || tracks !== undefined && (!Array.isArray(tracks) || tracks.length > 32)) throw new Error('Invalid Balance answer')

  const clean: Balance = { version: 3 }
  if (balance.refine !== undefined) {
    if (balance.refine !== 'step' && balance.refine !== 'end') throw new Error('Invalid refinement answer')
    clean.refine = balance.refine
  }
  if (upperHz !== undefined) clean.upperHz = upperHz
  if (support !== undefined) clean.support = support
  if (tracks) {
    for (const key of tracks) if (!isTrackKey(key)) throw new Error('Invalid Balance track')
    clean.tracks = [...tracks]
  }
  return clean
}
// Refinement is a contiguous suffix of guided measurements. Fine tune can come
// before it or follow a final fit. Bound the observed history before running inference.
function validateRefinement(choices: Choice[], active: boolean) {
  const first = choices.findIndex(c => c.balance?.refine)
  const start = first < 0 ? choices.length : first
  const end = choices.findIndex(c => c.balance?.refine === 'end')
  const count = (end < 0 ? choices.length : end + 1) - start, rounds = guidedCount(choices.slice(0, start))
  if (rounds < 4 || rounds + count > balanceLimit || count > refinementLimit
    || active !== (end < 0) || active && (count === refinementLimit || rounds + count === balanceLimit)) {
    throw new Error('Invalid refinement history')
  }
  for (const [i, choice] of choices.entries()) {
    if (choice.fineTune && (i < start || end >= 0 && i > end)) continue
    if (end >= 0 && i > end || !choice.balance || choice.value === null || i >= start && !choice.balance.refine) throw new Error('Invalid refinement history')
  }
}

function reviewIndices(indices: number[], marks: Mark[], used?: Set<number>) {
  if (!Array.isArray(indices) || !indices.length || indices.length > marks.length) throw new Error('Invalid sweep review')
  for (const index of indices) {
    if (!Number.isInteger(index) || !marks[index] || marks[index].excluded || used?.has(index)) throw new Error('Invalid sweep review mark')
    used?.add(index)
  }
  return [...indices]
}
function decodeReviews(reviews: SweepReview[], marks: Mark[], choices: number) {
  if (!Array.isArray(reviews)) throw new Error('Invalid sweep reviews')
  const clean: SweepReview[] = []
  let previous = 0
  for (const review of reviews) {
    if (!review) throw new Error('Invalid sweep review')
    const { indices, strength, after, local, second, direct, from } = review
    if (!Number.isInteger(after) || after < previous || after > choices
      || (local !== undefined && local !== 'scale' && local !== 'set')
      || from !== undefined && (local !== 'scale' && !(direct && strength === 0) || !Array.isArray(from) || from.length !== indices?.length
        || !from.every(value => validStrength(value, false)))
      || direct !== undefined && (direct !== true || local !== 'set' || second || strength !== 0 && strength !== 1)
      || !validStrength(strength, second === undefined)
      || second !== undefined && (!second || local !== 'set' || !validStrength(second.strength, false))) {
      throw new Error('Invalid sweep review')
    }
    const used = second || indices?.length > 1 ? new Set<number>() : undefined
    const entry: SweepReview = { indices: reviewIndices(indices, marks, used), strength, after, guided: false, ...(local && { local }) }
    if (second) entry.second = { indices: reviewIndices(second.indices, marks, used), strength: second.strength }
    if (direct) entry.direct = true
    if (from) entry.from = [...from]
    clean.push(entry)
    previous = after
  }
  return clean
}

function decodeSlope(slope: Mark['slope']): Pick<Mark, 'slope'> | undefined {
  if (!Array.isArray(slope) || slope.length !== 2 || !slope.every(x => Number.isFinite(x) && Math.abs(x) <= 1)) return
  if (slope.some(Boolean)) return { slope: [slope[0], slope[1]] }
}

function decodeUndo(marks: Mark[], history: SweepUndo[] | undefined, choices: number) {
  if (!history || !validUndo(marks, history, markLimit)) return []
  // Saved checks refer to the marks *before* each edit, not today's indices.
  const prior = history.some(a => a.kind !== 'add' && a.restore) ? marks.slice() : undefined
  const clean = new Array<SweepUndo>(history.length)
  for (let i = history.length - 1; i >= 0; i--) {
    const action = history[i]
    if (prior) applyInverse(prior, action)
    const { kind, index } = action
    if (kind === 'add') {
      clean[i] = { kind, index }
      continue
    }
    const { lo, hi, db, pass, excluded, stimulus, slope } = action.mark
    const mark: Mark = { lo, hi, db, pass, excluded, ...(stimulus === 'tone' || stimulus === 'noise' ? { stimulus } : {}), ...decodeSlope(slope) }
    const entry: SweepUndo = { kind, index, mark }
    if (action.restore) {
      const reviews = decodeReviews(action.restore.map(r => r.review), prior!, choices)
      entry.restore = reviews.map((review, j) => ({ at: action.restore![j].at, review }))
    }
    clean[i] = entry
  }
  return clean
}

// Follow the same observation backwards through later inserts and deletes.
// An add ends its history, even if an older edit used the same slot.
function previousEdit(history: SweepUndo[], index: number) {
  for (let i = history.length - 1; i >= 0; i--) {
    const action = history[i]
    if (action.index > index) continue
    if (action.kind === 'delete') index++
    else if (action.index === index) return action.kind === 'edit' ? action.mark : undefined
    else if (action.kind === 'add') index--
  }
}

export function startingFit(fit: ExportFit, target: StartingEQ['startingTarget']): ExportFit {
  return fit.mode === 'split' && target !== 'Imported' ? { ...fit, mode: 'balanced' } : fit
}

function decodeFit(fit: ExportFit & { tolerance?: number; superCompact?: boolean }): ExportFit {
  if (!exportRates.includes(fit?.rate)) return { ...defaultFit }
  const { rate, mode, customLimit, tolerance, superCompact } = fit
  if (typeof mode === 'string' && Object.hasOwn(exportModes, mode)) {
    if (validFilterLimit(customLimit)) return { rate, mode, customLimit }
    return { rate, mode: mode === 'custom' ? 'balanced' : mode }
  }
  // Old Precision and Super Compact both stored 0.15.
  return { rate, mode: superCompact === true ? 'superCompact' : tolerance === 0.15 ? 'precision'
    : tolerance === 0.5 ? 'compact' : 'balanced' }
}

// Decode a private copy (JSON or an IndexedDB read). An invalid record must
// never look like an empty session that can safely be saved over the original.
export function decodeSession(value: unknown): Session {
  const session = value as Session
  const version: unknown = session?.version
  const legacy = version === undefined || version === 1
  if (!session || typeof session !== 'object' || (!legacy && version !== 2 && version !== 3 && version !== 4) || !validSession(session)) {
    throw new Error('Invalid or unsupported session')
  }
  const upperHz = validUpperHz(session.upperHz) ? session.upperHz : undefined
  const sweepUndo = decodeUndo(session.marks, session.sweepUndo, session.choices.length)
  const marks: Mark[] = session.marks.map(({ lo, hi, db, pass, excluded, stimulus, slope }, index) => {
    const mode = stimulus === 'tone' || stimulus === 'noise' ? { stimulus } : undefined
    // Older grip edits beyond a narrowed sweep could collapse the span.
    // Recover only its coordinates, and only from a validated edit inverse.
    if (lo === hi) {
      const prior = previousEdit(sweepUndo, index)
      if (!prior || prior.pass !== pass) throw new Error('Invalid or unsupported session')
      return { lo: prior.lo, hi: prior.hi, db, pass, excluded, ...mode, ...decodeSlope(slope) }
    }
    return { lo, hi, db, pass, excluded, ...mode, ...decodeSlope(slope) }
  })
  let balanceEnd = Number.isInteger(session.balanceEnd) && session.balanceEnd! >= 0 && session.balanceEnd! <= session.choices.length
    ? session.balanceEnd : undefined
  const choices: (Choice & { music?: TrackKey[] })[] = session.choices.map(choice => {
    const clean: Choice & { music?: TrackKey[] } = { direction: [...choice.direction], value: choice.value }
    if (choice.balance !== undefined) {
      if (legacy) throw new Error('Invalid Balance history')
      clean.balance = decodeBalance(choice)
    }
    // Bad plot metadata must not discard an otherwise playable choice.
    const range = choice.range
    if (range !== undefined && Number.isFinite(range?.lowHz) && Number.isFinite(range?.highHz)
      && range.lowHz >= 20 && range.highHz <= 20480 && range.lowHz < range.highHz) {
      clean.range = { lowHz: range.lowHz, highHz: range.highHz }
    }
    if (choice.fineTune === true) clean.fineTune = true
    if (Array.isArray(choice.music) && choice.music.length <= 32) {
      const music = choice.music.filter(isTrackKey)
      if (music.length) clean.music = music
    }
    return clean
  })
  // Early tagged sessions were written as v2. Read them without re-running
  // the v1 migration, but never silently downgrade a v3 missing its tags.
  const currentVersion = sessionVersion(choices)
  if (version === 3 && currentVersion !== 3 || (version === 4) !== (currentVersion === 4)) throw new Error('Invalid Balance history')
  const refining = session.refining === true
  if (refining || currentVersion === 4) {
    if (refining && balanceEnd !== undefined) throw new Error('Invalid refinement history')
    validateRefinement(choices, refining)
  }
  let resume = session.resume
  if (legacy) {
    // Manual adjustments used to share Balance. Migrate the finish point
    // once, before guided rounds and fine tunes can be interleaved.
    if (balanceEnd === undefined && legacyCompleted(choices)) balanceEnd = choices.length
    for (let i = 0; i < choices.length; i++) {
      if (choices[i].range || (balanceEnd !== undefined && i >= balanceEnd)) choices[i].fineTune = true
    }
    if (resume === 'Balance' && choices.at(-1)?.fineTune) resume = 'Fine tune'
  }
  const { low, high, pace, delay, linearSeconds } = session.settings
  const start = decodeStartingEQ(session)
  const clean: Session = {
    version: currentVersion,
    ...(refining && { refining: true as const }),
    ...start,
    marks,
    choices,
    pass: session.pass,
    seed: session.seed,
    settings: { low, high, pace, delay, ...(linearSeconds !== undefined ? { linearSeconds } : {}) },
    balanceEnd,
    fit: startingFit(decodeFit(session.fit), start.startingTarget),
    sweepUndo,
    ...(upperHz !== undefined ? { upperHz } : {}),
  }
  if (isUuidV4(session.researchId)) clean.researchId = session.researchId
  // Without marks there's no sweep to preserve, so follow the current default.
  // A saved tuning from before estimates existed was heard at full strength.
  if (!marks.length && !sweepUndo.length) clean.sweepMode = defaultSweepMode(clean.base)
  else if (session.sweepMode === 'partial' || session.sweepMode === 'full') clean.sweepMode = session.sweepMode
  if (balanceEnd !== undefined && session.finishedEarly === true) clean.finishedEarly = true
  if (session.manual !== undefined) clean.manual = decodeManual(session.manual)
  if (session.sharedManual !== undefined) clean.sharedManual = decodeManual(session.sharedManual)
  if (session.reviews !== undefined) clean.reviews = decodeReviews(session.reviews, marks, choices.length)
  const original = session.originalEQ
  if (original !== undefined && typeof original?.name === 'string' && original.name.length <= 200 && validBase(original.base)) {
    clean.originalEQ = decodeStartingEQ(original)
  }
  clean.resume = stages.some(step => step !== 'Start' && step === resume) ? resume
    : clean.reviews?.at(-1)?.after === choices.length ? 'Fine tune'
    : clean.manual?.length || choices.at(-1)?.fineTune ? 'Fine tune' : choices.length || balanceEnd !== undefined ? 'Balance'
      : marks.length || sweepUndo.length || clean.pass > 1 ? 'Sweep' : undefined
  return clean
}
export function load(storage: Pick<Storage, 'getItem'> = localStorage): Session {
  const json = storage.getItem(key)
  return json === null ? fresh() : decodeSession(JSON.parse(json))
}
export const number = (f: number) => Math.round(f).toLocaleString('en-US')
export const db = (gain: number) => `${gain > 0 ? '+' : ''}${gain.toFixed(2)} dB`
/** A mark's correction, as the listener set it: −3 dB, +1.25 dB. */
export const signed = (gain: number) => `${gain > 0 ? '+' : '−'}${Math.abs(gain)} dB`
export const short = (f: number) => f < 1000 ? `${Math.round(f)}` : `${+(f / 1000).toFixed(2)}k`
export const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`
export const idCurve = flat()
export const center = (m: Mark) => Math.sqrt(m.lo * m.hi)
export const width = (m: Mark) => Math.log2(m.hi / m.lo)
export function region(f: number, span: number, settings: Settings) {
  const step = 2 ** (clamp(span, 1 / 32, Math.min(1, Math.log2(settings.high / settings.low))) / 2)
  const mid = clamp(f, settings.low * step, settings.high / step)
  return { lo: mid / step, hi: mid * step }
}
export function held(a: number, b: number, settings: Settings, reverse: boolean): Omit<Mark,'pass'> {
  const seconds = (reverse ? 1 : -1) * settings.delay / 1000
  if (settings.linearSeconds === undefined) {
    return { ...region(shift(Math.sqrt(a * b), seconds, settings), Math.abs(Math.log2(a / b)), settings), db: 0, excluded: false }
  }
  // With constant Hz/s, compensate both edges before measuring the bandwidth.
  // At the start of a fast pass the offset can exceed the frequency itself.
  const offset = shift(0, seconds, settings)
  const x = clamp(a + offset, settings.low, settings.high)
  const y = clamp(b + offset, settings.low, settings.high)
  return { ...region(Math.sqrt(x * y), Math.abs(Math.log2(x / y)), settings), db: 0, excluded: false }
}
export function correction(base: Curve, marks: Mark[], innovations?: Curve[]) {
  if (!marks.length) return base
  // Exclusions are a set, while accepted observations must stay in listening order.
  // Merge before inference so shared edges also get just one fade.
  const protectedSpots = marks.filter(m => m.excluded).sort((a, b) => a.lo - b.lo)
  let count = 0
  for (const spot of protectedSpots) {
    const last = protectedSpots[count - 1]
    if (!last || spot.lo > last.hi) protectedSpots[count++] = spot
    else if (spot.hi > last.hi) protectedSpots[count - 1] = { ...last, hi: spot.hi }
  }
  if (count < protectedSpots.length) {
    protectedSpots.length = count
    marks = marks.filter(m => !m.excluded)
    marks.push(...protectedSpots)
  }
  const curve = correct(marks, innovations)
  if (base === idCurve) return curve
  for (let i = 0; i < curve.length; i++) curve[i] += base[i]
  // Bridge each protected span in log frequency, using the unedited baseline.
  for (const { lo, hi } of protectedSpots) {
    const start = index(lo), end = index(hi), left = at(base, lo)
    const slope = (at(base, hi) - left) / (end - start)
    for (let i = Math.floor(start) + 1; i < end; i++) curve[i] = left + slope * (i - start)
  }
  return curve
}
// A user-supplied EQ is fixed. Protect and the upper limit apply only to new changes.
export function sweepCurve(session: Session, base: Curve, marks: Mark[]) {
  if (session.startingTarget !== 'Imported') return limitEQ(correction(base, marks), session.upperHz)
  if (!marks.length) return base
  const sweep = limitEQ(correction(idCurve, marks), session.upperHz)
  for (let i = 0; i < N; i++) sweep[i] += base[i]
  return sweep
}
export function saveFile(filename: string, data: string | Blob) {
  const url = URL.createObjectURL(typeof data === 'string' ? new Blob([data], { type: 'text/plain' }) : data)
  const a = document.createElement('a'); a.href = url; a.download = filename; a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export type Update = (changes: Partial<Session>) => void
