import { decodeSession, defaultSweepMode, fresh, newResearchId, sessionVersion, startingFit, type Session } from './session'
import { modelPreset, sameBase, startingLabel, type StartingPreset } from './startingEQ'
import { retainedReviews, trimReviewUndo } from './sweep-history'
import { finishRefining } from './balanceFlow'

export type Entry = { id: number; title: string; session: Session; legacyModel?: string }
export type Library = { active: Entry; others: Entry[] }

function hasCalibration(s: Session) {
  return !!(s.marks.length || s.sweepUndo?.length || s.pass > 1 || s.choices.length || s.balanceEnd !== undefined)
}

export function hasWork(s: Session) {
  return !!s.manual?.length || hasCalibration(s)
}

// Only a model-only *old* calibration can be missing the previous AutoEq.
// A new session with the same model and marks deliberately started without it.
function missingModel(s: Session) {
  return s.name && !s.base.length && !s.originalEQ?.base.length && hasCalibration(s) ? s.name : undefined
}

const names = [
  'Aria', 'Ballad', 'Cadence', 'Duet', 'Encore', 'Fugue', 'Glissando', 'Harmony', 'Interlude',
  'Jazz', 'Keynote', 'Legato', 'Melody', 'Nocturne', 'Overture', 'Prelude', 'Quartet', 'Rondo',
  'Sonata', 'Tempo', 'Unison', 'Vibrato', 'Waltz', 'Xylophone', 'Yodel', 'Zither',
]

// Both storage formats can receive a session assembled from a fresh baseline
// and an existing history. Derive its version without mutating shared entries.
export function versionedEntry(entry: Entry): Entry {
  const { session } = entry
  const version = sessionVersion(session.choices)
  return version === session.version ? entry : { ...entry, session: { ...session, version } }
}

export function initialLibrary(session: Session): Library {
  const title = session.name.trim() || names[0]
  return { active: versionedEntry({ id: 1, title, session, legacyModel: missingModel(session) }), others: [] }
}

function nextId({ active, others }: Library) {
  return others.reduce((max, item) => Math.max(max, item.id), active.id) + 1
}

export function nextSessionTitle(library: Library, title = '', id = nextId(library)) {
  const { active, others } = library
  const taken = (name: string) => active.title === name || others.some(item => item.title === name)
  const start = (id - 1) % names.length
  if (!title.trim()) {
    for (let i = 0; i < names.length; i++) {
      const candidate = names[(start + i) % names.length]
      if (!taken(candidate)) return candidate
    }
  }
  const name = title.trim() || names[start]
  let unique = name
  for (let n = 2; taken(unique); n++) unique = `${name} (${n})`
  return unique
}

function entry(library: Library, session: Session, title: string, legacyModel?: string): Entry {
  const id = nextId(library)
  return versionedEntry({ id, title: nextSessionTitle(library, title, id), session, legacyModel })
}

// Before the picker is ready, edits can also start a session or make a
// starting-sound backup. Allocate their final IDs and unique names against
// the complete index, without replaying edits or changing the open tuning.
export function finishOpening(loaded: Library, draft: Library): Library {
  if (draft.active === loaded.active) return loaded
  if (!draft.others.length) return { active: draft.active, others: loaded.others }
  const known = { active: loaded.active, others: [...loaded.others] }
  function restore(item: Entry) {
    if (item.id === loaded.active.id) return item
    const added = entry(known, item.session, item.title, item.legacyModel)
    known.others.push(added)
    return added
  }
  return { active: restore(draft.active), others: [...draft.others.map(restore), ...loaded.others] }
}

// Opens a new session. The current one stays in Sessions.
export function add(library: Library, session: Session, title: string, legacyModel?: string): Library {
  return { active: entry(library, session, title, legacyModel), others: [library.active, ...library.others] }
}

export function newSession(library: Library, title: string) {
  return add(library, fresh(), title)
}

export function changeModel(library: Library, name: string, sweeping: boolean) {
  const { settings, fit, upperHz } = library.active.session
  return add(library, { ...fresh(), ...modelPreset(name), settings, fit: startingFit(fit, undefined), upperHz, resume: sweeping ? 'Sweep' : undefined }, name)
}

export function changeStartingEQ(library: Library, preset: StartingPreset, sweeping: boolean) {
  const { settings, fit, upperHz } = library.active.session
  const baseTitle = preset.name.trim() || library.active.title
  const title = [baseTitle, startingLabel(preset)].filter(Boolean).join(' · ')
  return add(library, { ...fresh(), ...preset, sweepMode: defaultSweepMode(preset.base), settings, fit: startingFit(fit, preset.startingTarget), upperHz, resume: sweeping ? 'Sweep' : undefined }, title)
}

function firstReplacement<T>(previous?: T[], next?: T[]) {
  if (previous && previous !== next) {
    for (let i = 0; i < previous.length; i++) if (previous[i] !== next?.[i]) return i
  }
  return Infinity
}

export function editSession(library: Library, changes: Partial<Session>): Library {
  const { active } = library
  const before = active.session
  const session = { ...before, ...changes }
  const baseChanged = !sameBase(session, before)
  // Entering another editor commits the comparisons already heard. Previewing
  // Compare or Export, switching sessions and reloading can all resume in place.
  if (before.refining && session.refining && (changes.resume === 'Fine tune' || changes.resume === 'Sweep'
    || session.upperHz !== before.upperHz || baseChanged)) Object.assign(session, finishRefining(before))
  if (session.choices !== before.choices || session.version !== before.version) session.version = sessionVersion(session.choices)
  if (session.balanceEnd === undefined) delete session.finishedEarly
  if (session.marks !== before.marks) {
    // remember/undo supply the exact positional change, including duplicates.
    // A raw replacement has no corresponding inverse.
    if (!('reviews' in changes) || session.sweepUndo === before.sweepUndo && session.reviews === before.reviews) {
      session.reviews = retainedReviews(before, session.marks)
    }
    if (session.sweepUndo === before.sweepUndo) session.sweepUndo = []
  }
  if (baseChanged) {
    session.fit = startingFit(session.fit, session.startingTarget)
    if (!hasWork(before)) session.sweepMode = defaultSweepMode(session.base)
    session.reviews = undefined
    session.sweepUndo = trimReviewUndo(session.sweepUndo)
    session.researchId = newResearchId()
  } else if (session.sweepUndo?.length) {
    const reviews = session.marks === before.marks ? firstReplacement(before.reviews, session.reviews) : Infinity
    const choices = firstReplacement(before.choices, session.choices)
    if (reviews !== Infinity || choices !== Infinity) session.sweepUndo = trimReviewUndo(session.sweepUndo, choices, reviews)
  }
  if (baseChanged && hasWork(before)) {
    // Save the previous version under its own name. Keep the active session
    // and deck in place. Immutable edits can share the untouched history.
    const backup = entry(library, before, `${active.title} · ${startingLabel(before)}`, active.legacyModel)
    return { active: { id: active.id, title: active.title, session }, others: [backup, ...library.others] }
  }
  return { ...library, active: { ...active, session } }
}

export function duplicate(library: Library, retry = false) {
  const { session, title, legacyModel } = library.active
  const copy = retry ? { ...session, choices: [], reviews: undefined, sweepUndo: trimReviewUndo(session.sweepUndo),
    manual: undefined, balanceEnd: undefined, finishedEarly: undefined, refining: undefined, resume: 'Balance' as const } : session
  return add(library, { ...structuredClone(copy), researchId: newResearchId() }, `${title} · ${retry ? 'Balance' : 'Copy'}`, legacyModel)
}

export function recover(library: Library, { name, base, stereo, startingTarget }: StartingPreset) {
  const { session, title } = library.active
  const restored = { ...session, name, base, stereo, startingTarget, fit: startingFit(session.fit, startingTarget), originalEQ: undefined,
    reviews: undefined, sweepUndo: trimReviewUndo(session.sweepUndo), researchId: newResearchId() }
  return add(library, restored, `${title} · ${startingLabel(restored)}`)
}

export function switchSession({ active, others }: Library, entry: Entry): Library {
  return { active: entry, others: [active, ...others.filter(other => other !== entry)] }
}

export function deleteActive({ others }: Library): Library {
  return others.length ? { active: others[0], others: others.slice(1) } : initialLibrary(fresh())
}

// Keep downloads compatible with the original single-session JSON format.
export function sessionJSON(entry: Entry) {
  const { session, title, legacyModel } = versionedEntry(entry)
  return JSON.stringify({ ...session, sessionTitle: title, legacyModel: legacyModel ?? null })
}

export function importSession(library: Library, json: string) {
  const { sessionTitle, legacyModel, ...data } = JSON.parse(json)
  const session = decodeSession(data)
  const collides = session.researchId !== undefined && (
    library.active.session.researchId === session.researchId
    || library.others.some(other => other.session.researchId === session.researchId)
  )
  const imported = !session.researchId || collides ? { ...session, researchId: newResearchId() } : session
  const title = typeof sessionTitle === 'string' && sessionTitle.trim() || imported.name || 'Imported session'
  return add(library, imported, title, legacyModel === undefined || legacyModel === imported.name ? missingModel(imported) : undefined)
}
