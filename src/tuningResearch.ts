import { OCT, type Curve } from './grid'
import { guidedEnd, preference, propose } from './inference'
import { catalogFingerprint } from './measurementCatalog'
import { codes, fingerprint } from './measurementIndex'
import { maxManualFilters } from './manual'
import { exportModes, filterLimit, maxCustomFilters, scopes, type Scope } from './peq'
import { isUuidV4, newResearchId, type Session, type SweepReview } from './session'
import { listeningSummary, type ListeningSummary } from './listening'
import { limitEQ, maxUpperHz, minUpperHz } from './upperEQ'
import { estimatedStrengths } from './sweep-strength'

declare const APP_BUILD: string | null | undefined
const validBuild = /^[a-zA-Z0-9._-]{1,16}$/
export const appBuild: string | null = typeof APP_BUILD === 'string' && validBuild.test(APP_BUILD) ? APP_BUILD : null

export type ExportMode = keyof typeof exportModes
export type ExportInfo = {
  mode: ExportMode
  scope: Scope
  filterLimit: number | null
  manualFilters: number
}

export function exportSummary(session: Session, scope: Scope = 'both'): ExportInfo {
  const canSplit = session.startingTarget === 'Imported' && scope === 'both'
  const mode: ExportMode = session.fit.mode === 'split' && !canSplit ? 'precision' : session.fit.mode
  const rawLimit = filterLimit(mode === session.fit.mode ? session.fit : { ...session.fit, mode })
  return {
    mode,
    scope,
    filterLimit: rawLimit !== undefined && Number.isFinite(rawLimit) ? rawLimit : null,
    manualFilters: session.manual?.reduce((n, f) => n + Number(f.enabled), 0) ?? 0,
  }
}

// Sample i is at 20 * 2 ** (i / binsPerOctave) Hz, including both endpoints.
// Save the curves in hundredths of a dB. A/B axes are smoother and use tenths.
const curveBins = 24, axisBins = 12
const maxMarks = 256, maxChoices = 96, maxReviews = 256

function sample(curve: ArrayLike<number>, binsPerOctave: number, scale: number, subtract?: Curve) {
  const stride = OCT / binsPerOctave
  return Array.from({ length: 10 * binsPerOctave + 1 }, (_, i) => {
    const j = i * stride
    return Math.round((curve[j] - (subtract?.[j] ?? 0)) * scale)
  })
}

const hundredths = (n: number) => Math.round(n * 100) / 100

const reviewMode = { rebalanced: 0, scale: 1, set: 2, direct: 3, estimatedScale: 4 } as const
type ReviewData = {
  indices: number[]; strength: number | null; after: number; mode: typeof reviewMode[keyof typeof reviewMode]
  second: { indices: number[]; strength: number } | null
  from?: number[]
  guided: 0 | 1 // 1 was a check after Balance. The app no longer has it, but stored data does.
}

function reviewData({ indices, strength, after, local, second, direct, from }: SweepReview): ReviewData {
  return {
    indices, strength: strength === null ? null : hundredths(strength), after,
    guided: 0, mode: direct ? reviewMode.direct : from ? reviewMode.estimatedScale : reviewMode[local ?? 'rebalanced'],
    ...(!direct && from && { from: from.map(hundredths) }),
    second: second ? { indices: second.indices, strength: hundredths(second.strength) } : null,
  }
}

export const ratingLabels = {
  worse: 'Worse', same: 'Same', slightlyBetter: 'Slightly better', better: 'Better', muchBetter: 'Much better',
}
export const commentLimit = 1000
type Rating = keyof typeof ratingLabels
export type Feedback = { stock: Rating | null; previousEQ: Rating | null; comment: string }

export function tuningPayload(
  session: Session,
  correction: Curve,
  final: Curve,
  names: readonly string[],
  tuningRef: string,
  exportInfo: ExportInfo = exportSummary(session),
  sessionId: string = session.researchId ?? newResearchId(),
  build: string | null = appBuild,
): Tuning | null {
  const { base, name, startingTarget, settings, marks, choices, pass, upperHz, balanceEnd, reviews } = session
  const { low, high, pace, delay, linearSeconds } = settings
  if (marks.length > maxMarks || choices.length > maxChoices || (reviews?.length ?? 0) > maxReviews) return null

  // A file can be named after a catalog model. Only known public targets
  // may include a starting curve in the shared correction.
  const publicTarget = startingTarget === 'Diamond' || startingTarget === 'AutoEq'
  const row = name && (!base.length || publicTarget) && names.length === codes.length && catalogFingerprint(names) === fingerprint
    ? names.indexOf(name) : -1
  const model = row < 0 ? null : row
  const target = !base.length ? 'none' : model !== null && publicTarget ? startingTarget : null

  // v2 separates automatic rebalancing from tonal choices. Both inputs to
  // the difference are upper-limited preference layers, never the starting
  // EQ, Sweep correction or manual filters. Local reviews add no projection.
  const projected = reviews?.some(r => !r.local && r.strength !== null)
  const tonal = projected ? limitEQ(preference(choices), upperHz) : final

  // A listener can resume Balance after fine-tuning. Replay the actual prefix
  // through the last guided choice, including edits already heard at that point.
  const end = guidedEnd(choices)
  const guidedHistory = end === choices.length ? choices : choices.slice(0, end)
  const balanceComplete = end > 0 && (session.finishedEarly === true || propose(guidedHistory, session.seed, upperHz).done)
  const preferred = sample(tonal, curveBins, 100)
  const afterBalance = end === choices.length ? preferred
    : sample(limitEQ(preference(guidedHistory), upperHz), curveBins, 100)
  return {
    version: 4,
    sessionId,
    build,
    finishedEarly: session.finishedEarly === true,
    imported: startingTarget === 'Imported',
    stereo: !!session.stereo?.length,
    export: {
      mode: exportInfo.mode,
      scope: exportInfo.scope,
      filterLimit: exportInfo.filterLimit,
      manualFilters: exportInfo.manualFilters,
    },
    reviews: reviews?.map(reviewData) ?? [],
    compensation: projected ? sample(final, curveBins, 100, tonal) : null,
    sweepMode: session.sweepMode ?? 'full',
    estimatedStrengths: estimatedStrengths(marks).map((level, i) => marks[i].excluded ? null : level),
    catalog: fingerprint, model, target, listening: listeningSummary(choices),
    settings: { low, high, pace, delay, ...(linearSeconds !== undefined ? { linearSeconds } : {}) },
    pass, upperHz: upperHz ?? null,
    marks: marks.map(m => ({
      lo: hundredths(m.lo), hi: hundredths(m.hi), db: hundredths(m.db), pass: m.pass, excluded: m.excluded,
      ...(m.stimulus === 'tone' || m.stimulus === 'noise' ? { stimulus: m.stimulus } : {}),
    })),
    balanceEnd: balanceComplete ? balanceEnd ?? null : null, balanceComplete,
    choices: choices.map(({ fineTune, range, value, direction }) => ({
      fineTune: fineTune === true,
      range: range ? [hundredths(range.lowHz), hundredths(range.highHz)] : null,
      // Signed slider position from A (-1) to B (+1); a tie is not a center vote.
      value: value === null ? null : hundredths(value), direction: sample(direction, axisBins, 10),
    })),
    correction: target === null ? null : sample(correction, curveBins, 100),
    afterBalance, preference: preferred, tuningRef,
  }
}

export type Tuning = {
  catalog: number; model: number | null; target: 'none' | 'Diamond' | 'AutoEq' | null
  settings: Session['settings']; pass: number; upperHz: number | null; marks: Session['marks']
  balanceEnd: number | null; balanceComplete: boolean
  listening: ListeningSummary | null
  choices: { fineTune: boolean; range: number[] | null; value: number | null; direction: number[] }[]
  correction: number[] | null; afterBalance: number[]; preference: number[]
  tuningRef: string
} & ({ version: 1 } | ({ reviews: ReviewData[]; compensation: number[] | null } &
  ({ version: 2 } | ({ sweepMode: 'partial' | 'full'; estimatedStrengths: (number | null)[] } &
    ({ version: 3 } | {
      version: 4
      sessionId: string
      build: string | null
      finishedEarly: boolean
      imported: boolean
      stereo: boolean
      export: ExportInfo
    })))))

// Check the exact JSON shape on both sides. No free text or extension fields,
// including inside settings, observations and choices that become JSON columns.
function fields(value: unknown, keys: string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

function between(x: unknown, low: number, high: number): x is number {
  return typeof x === 'number' && x >= low && x <= high
}

function integer(x: unknown, low: number, high: number): x is number {
  return Number.isInteger(x) && between(x, low, high)
}

function samples(value: unknown, binsPerOctave: number, low: number, high: number) {
  return Array.isArray(value) && value.length === 10 * binsPerOctave + 1 && value.every(n => integer(n, low, high))
}

function validChoice(c: unknown) {
  if (!fields(c, ['fineTune', 'range', 'value', 'direction'])) return false
  const { fineTune, range, value, direction } = c
  return typeof fineTune === 'boolean' && (value === null || between(value, -1, 1))
    && (range === null || fineTune && Array.isArray(range) && range.length === 2
      && between(range[0], 20, 20480) && between(range[1], 20, 20480) && range[0] < range[1])
    && samples(direction, axisBins, -70, 70)
}

function validStrength(value: unknown): value is number {
  return between(value, 0, 1) && value === hundredths(value)
}

function validReviews(reviews: unknown, marks: Session['marks'], choices: number, compensation: unknown, estimates: boolean) {
  if (!Array.isArray(reviews) || (!estimates && !reviews.length) || reviews.length > maxReviews) return false
  let previous = 0, hadGuided = false, projected = false
  const used = new Set<number>()
  function group(indices: unknown) {
    if (!Array.isArray(indices) || !indices.length || indices.length > marks.length) return false
    for (const i of indices) {
      if (!integer(i, 0, marks.length - 1) || marks[i].excluded || used.has(i)) return false
      used.add(i)
    }
    return true
  }
  const keys = ['indices', 'strength', 'after', 'guided', 'mode', 'second']
  for (const review of reviews) {
    if (!fields(review, review?.mode === reviewMode.estimatedScale ? [...keys, 'from'] : keys)) return false
    const { indices, strength, after, guided, mode, second, from } = review
    used.clear()
    if (!group(indices) || !integer(after, previous, choices) || !integer(guided, 0, 1) || guided && hadGuided
      || !integer(mode, reviewMode.rebalanced, estimates ? reviewMode.estimatedScale : reviewMode.direct)
      || mode === reviewMode.direct && (guided || strength !== 0 && strength !== 1)
      || mode === reviewMode.estimatedScale && (!Array.isArray(from) || from.length !== used.size || !from.every(validStrength))
      || !(strength === null && second === null || validStrength(strength))) return false
    if (second !== null && (guided || mode !== reviewMode.set || !fields(second, ['indices', 'strength'])
      || !group(second.indices) || !validStrength(second.strength))) return false
    previous = after
    hadGuided ||= guided === 1
    projected ||= mode === reviewMode.rebalanced && strength !== null
  }
  return projected ? samples(compensation, curveBins, -300, 300) : compensation === null
}

function validRef(value: unknown) {
  return isUuidV4(value)
}

function validRating(value: unknown) {
  return value === null || typeof value === 'string' && Object.hasOwn(ratingLabels, value)
}

export function validFeedback(data: unknown): data is Feedback & { tuningRef: string | null; sessionId?: string | null } {
  const hasSession = typeof data === 'object' && data !== null && !Array.isArray(data) && Object.hasOwn(data, 'sessionId')
  if (!fields(data, hasSession ? ['stock', 'previousEQ', 'comment', 'tuningRef', 'sessionId'] : ['stock', 'previousEQ', 'comment', 'tuningRef'])) return false
  const { stock, previousEQ, comment, tuningRef } = data
  const sessionId = hasSession ? data.sessionId : null
  return (tuningRef === null || validRef(tuningRef))
    && (sessionId === null || validRef(sessionId))
    && validRating(stock) && validRating(previousEQ)
    && typeof comment === 'string' && comment.length <= commentLimit && !comment.includes('\0')
    && (stock !== null || previousEQ !== null || comment.trim().length > 0)
}

function validExportInfo(value: unknown): value is ExportInfo {
  if (!fields(value, ['mode', 'scope', 'filterLimit', 'manualFilters'])) return false
  const { mode, scope, filterLimit: limit, manualFilters } = value
  return typeof mode === 'string' && Object.hasOwn(exportModes, mode)
    && typeof scope === 'string' && Object.hasOwn(scopes, scope)
    && (limit === null || integer(limit, 1, maxCustomFilters))
    && integer(manualFilters, 0, maxManualFilters)
}

const tuningKeys = ['version', 'catalog', 'model', 'target', 'settings', 'pass', 'upperHz', 'marks', 'balanceEnd',
  'balanceComplete', 'choices', 'correction', 'afterBalance', 'preference', 'tuningRef', 'listening']
const reviewedKeys = [...tuningKeys, 'reviews', 'compensation']
const estimatedKeys = [...reviewedKeys, 'sweepMode', 'estimatedStrengths']
const v4Keys = [...estimatedKeys, 'sessionId', 'build', 'finishedEarly', 'imported', 'stereo', 'export']

export function validTuning(data: unknown): data is Tuning {
  if (!fields(data, tuningKeys) && !fields(data, reviewedKeys) && !fields(data, estimatedKeys) && !fields(data, v4Keys)) return false
  if (!validRef(data.tuningRef)) return false
  const { model, target, settings, pass, upperHz, marks, balanceEnd, balanceComplete, choices, correction } = data
  const v4 = Object.hasOwn(data, 'sessionId')
  const reviewed = Object.hasOwn(data, 'reviews')
  const estimates = Object.hasOwn(data, 'estimatedStrengths')
  if (data.version !== (v4 ? 4 : estimates ? 3 : reviewed ? 2 : 1)) return false
  // A tab opened before an update has an earlier headphone list. The stored fingerprint says which list the row is from.
  if (!integer(data.catalog, 0, 0xffffffff) || !(model === null || integer(model, 0, 65535))) return false
  if (v4) {
    if (!validRef(data.sessionId)) return false
    if (!(data.build === null || typeof data.build === 'string' && validBuild.test(data.build))) return false
    if (typeof data.finishedEarly !== 'boolean' || typeof data.imported !== 'boolean' || typeof data.stereo !== 'boolean') return false
    if (data.imported && (model !== null || target !== null || correction !== null)) return false
    if (data.stereo && !data.imported) return false
    if (!validExportInfo(data.export)) return false
  }
  const usage = data.listening
  if (usage !== null && !(fields(usage, ['rounds', 'files', 'tab'])
    && Array.isArray(choices) && integer(usage.rounds, 1, choices.length)
    && integer(usage.files, 0, 65535) && typeof usage.tab === 'boolean' && (usage.tab || usage.files > 0))) return false
  if (!(target === 'none' || target === null && model === null || model !== null && (target === 'AutoEq' || target === 'Diamond'))) return false
  if (!fields(settings, ['low', 'high', 'pace', 'delay'])
    && !(fields(settings, ['low', 'high', 'pace', 'delay', 'linearSeconds']) && between(settings.linearSeconds, 2, 200))) return false
  const { low, high, pace, delay } = settings
  return between(low, 20, 20000) && between(high, 20, 20000) && high / low >= Math.SQRT2
    && between(pace, 2, 20) && between(delay, 0, 1000) && integer(pass, 1, 1000)
    && (upperHz === null || integer(upperHz, minUpperHz, maxUpperHz))
    && Array.isArray(marks) && marks.length <= maxMarks && marks.every(m => (
      fields(m, ['lo', 'hi', 'db', 'pass', 'excluded'])
      || v4 && fields(m, ['lo', 'hi', 'db', 'pass', 'excluded', 'stimulus']) && (m.stimulus === 'tone' || m.stimulus === 'noise')
    )
      && between(m.lo, 20, 20000) && between(m.hi, 20, 20000) && m.lo < m.hi
      && between(m.db, -36, 36) && integer(m.pass, 1, pass) && typeof m.excluded === 'boolean')
    && Array.isArray(choices) && choices.length <= maxChoices && choices.every(validChoice)
    && (!estimates || (data.sweepMode === 'partial' || data.sweepMode === 'full')
      && Array.isArray(data.estimatedStrengths) && data.estimatedStrengths.length === marks.length
      && data.estimatedStrengths.every((level, i) => marks[i].excluded ? level === null : validStrength(level)))
    && (!reviewed || validReviews(data.reviews, marks, choices.length, data.compensation, estimates))
    && typeof balanceComplete === 'boolean' && (balanceEnd === null || balanceComplete && integer(balanceEnd, 0, choices.length))
    && (marks.length > 0 || choices.length > 0 || target === 'Diamond' || target === 'AutoEq')
    && (target === null ? correction === null : samples(correction, curveBins, -4800, 4200))
    && samples(data.afterBalance, curveBins, -1200, 1200) && samples(data.preference, curveBins, -1200, 1200)
}

function canonical(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map(item => item === undefined ? 'null' : canonical(item)).join(',')}]`
  const obj = value as Record<string, unknown>
  const keys = Object.keys(obj).filter(k => obj[k] !== undefined).sort()
  return `{${keys.map(k => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(',')}}`
}

export async function tuningStateHash(data: Tuning): Promise<string> {
  const copy: Record<string, unknown> = { ...data }
  delete copy.tuningRef
  delete copy.build
  const bytes = new TextEncoder().encode(canonical(copy))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('')
}
