import { OCT, type Curve } from './grid'
import { preference, propose } from './inference'
import { catalogFingerprint } from './measurementCatalog'
import { codes, fingerprint } from './measurementIndex'
import type { Session, SweepReview } from './session'
import { listeningSummary, type ListeningSummary } from './listening'
import { limitEQ, maxUpperHz, minUpperHz } from './upperEQ'
import { estimatedStrengths } from './sweep-strength'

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
  indices: number[]; strength: number | null; after: number; guided: 0 | 1; mode: typeof reviewMode[keyof typeof reviewMode]
  second: { indices: number[]; strength: number } | null
  from?: number[]
}

function reviewData({ indices, strength, after, guided, local, second, direct, from }: SweepReview): ReviewData {
  return {
    indices, strength: strength === null ? null : hundredths(strength), after,
    guided: guided ? 1 : 0, mode: direct ? reviewMode.direct : from ? reviewMode.estimatedScale : reviewMode[local ?? 'rebalanced'],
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

export function tuningPayload(session: Session, correction: Curve, final: Curve, names: readonly string[], tuningRef: string): Tuning | null {
  const { base, name, startingTarget, settings, marks, choices, pass, upperHz, balanceEnd, reviews } = session
  const { low, high, pace, delay, linearSeconds } = settings
  if (marks.length > maxMarks || choices.length > maxChoices || (reviews?.length ?? 0) > maxReviews) return null

  // Untagged saved profiles can be private files, even if a filename matches a model.
  // The actual correction incorporates the starting EQ, so withhold that too.
  const row = name && (!base.length || startingTarget) && names.length === codes.length && catalogFingerprint(names) === fingerprint
    ? names.indexOf(name) : -1
  const model = row < 0 ? null : row
  const target = !base.length ? 'none' : model === null ? null
    : startingTarget === 'Diamond' ? 'Diamond' : startingTarget === 'AutoEq' ? 'AutoEq' : null

  // v2 separates automatic rebalancing from tonal choices. Both inputs to
  // the difference are upper-limited preference layers, never the starting
  // EQ, Sweep correction or manual filters. Local reviews add no projection.
  const projected = reviews?.some(r => !r.local && r.strength !== null)
  const tonal = projected ? limitEQ(preference(choices), upperHz) : final
  const estimates = session.sweepMode === 'partial' && marks.some(m => !m.excluded && m.db)
    || reviews?.some(r => !r.direct && r.from)
  const history = {
    reviews: reviews?.map(reviewData) ?? [],
    compensation: projected ? sample(final, curveBins, 100, tonal) : null,
  }
  const schema = estimates ? {
    version: 3 as const, ...history, sweepMode: session.sweepMode ?? 'full',
    estimatedStrengths: estimatedStrengths(marks).map((level, i) => marks[i].excluded ? null : level),
  } : reviews?.length ? { version: 2 as const, ...history } : { version: 1 as const }

  // A listener can resume Balance after fine-tuning. Replay the actual prefix
  // through the last guided choice, including edits already heard at that point.
  const end = choices.findLastIndex(c => !c.fineTune) + 1
  const guidedHistory = end === choices.length ? choices : choices.slice(0, end)
  const balanceComplete = end > 0 && (session.finishedEarly === true || propose(guidedHistory, session.seed).done)
  const preferred = sample(tonal, curveBins, 100)
  const afterBalance = end === choices.length ? preferred
    : sample(limitEQ(preference(guidedHistory), upperHz), curveBins, 100)
  return {
    ...schema, catalog: fingerprint, model, target, listening: listeningSummary(choices),
    settings: { low, high, pace, delay, ...(linearSeconds !== undefined ? { linearSeconds } : {}) },
    pass, upperHz: upperHz ?? null,
    marks: marks.map(m => ({ lo: hundredths(m.lo), hi: hundredths(m.hi), db: hundredths(m.db), pass: m.pass, excluded: m.excluded })),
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

type Tuning = {
  catalog: number; model: number | null; target: 'none' | 'Diamond' | 'AutoEq' | null
  settings: Session['settings']; pass: number; upperHz: number | null; marks: Session['marks']
  balanceEnd: number | null; balanceComplete: boolean
  listening: ListeningSummary | null
  choices: { fineTune: boolean; range: number[] | null; value: number | null; direction: number[] }[]
  correction: number[] | null; afterBalance: number[]; preference: number[]
  tuningRef: string
} & ({ version: 1 } | ({ reviews: ReviewData[]; compensation: number[] | null } &
  ({ version: 2 } | { version: 3; sweepMode: 'partial' | 'full'; estimatedStrengths: (number | null)[] })))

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
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(value)
}

function validRating(value: unknown) {
  return value === null || typeof value === 'string' && Object.hasOwn(ratingLabels, value)
}

export function validFeedback(data: unknown): data is Feedback & { tuningRef: string | null } {
  if (!fields(data, ['stock', 'previousEQ', 'comment', 'tuningRef'])) return false
  const { stock, previousEQ, comment, tuningRef } = data
  return (tuningRef === null || validRef(tuningRef)) && validRating(stock) && validRating(previousEQ)
    && typeof comment === 'string' && comment.length <= commentLimit && !comment.includes('\0')
    && (stock !== null || previousEQ !== null || comment.trim().length > 0)
}

const tuningKeys = ['version', 'catalog', 'model', 'target', 'settings', 'pass', 'upperHz', 'marks', 'balanceEnd',
  'balanceComplete', 'choices', 'correction', 'afterBalance', 'preference', 'tuningRef', 'listening']
const reviewedKeys = [...tuningKeys, 'reviews', 'compensation']
const estimatedKeys = [...reviewedKeys, 'sweepMode', 'estimatedStrengths']

export function validTuning(data: unknown): data is Tuning {
  if (!fields(data, tuningKeys) && !fields(data, reviewedKeys) && !fields(data, estimatedKeys)) return false
  if (!validRef(data.tuningRef)) return false
  const { model, target, settings, pass, upperHz, marks, balanceEnd, balanceComplete, choices, correction } = data
  const reviewed = Object.hasOwn(data, 'reviews')
  const estimates = Object.hasOwn(data, 'estimatedStrengths')
  if (data.version !== (estimates ? 3 : reviewed ? 2 : 1) || data.catalog !== fingerprint || !(model === null || integer(model, 0, codes.length - 1))) return false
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
    && Array.isArray(marks) && marks.length <= maxMarks && marks.every(m => fields(m, ['lo', 'hi', 'db', 'pass', 'excluded'])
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
