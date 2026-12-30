import { decodeSession, defaults, defaultSweepMode, fresh, newResearchId, sessionVersion, startingFit, type Session } from './session'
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

const counter = / \(\d{1,2}\)$/

// The first free name, so deleting a session frees its name again.
export function nextSessionTitle({ active, others }: Library, title = '') {
  const taken = new Set([active, ...others].map(item => item.title))
  const wanted = title.trim()
  if (!wanted) {
    for (let n = 1; ; n++) for (const name of names) {
      const candidate = n === 1 ? name : `${name} (${n})`
      if (!taken.has(candidate)) return candidate
    }
  }
  if (!taken.has(wanted)) return wanted
  const name = wanted.replace(counter, '')
  for (let n = 2; ; n++) if (!taken.has(`${name} (${n})`)) return `${name} (${n})`
}

const startingLabels = ['No starting EQ', 'PEQdB Diamond', 'Imported EQ', 'From Try EQs', 'Saved AutoEq', 'Saved EQ']

// A copy of "Aria \u00B7 Copy" is "Aria \u00B7 Copy (2)", and a new starting EQ replaces the one in the name.
function withSuffix(title: string, suffix: string) {
  const at = title.lastIndexOf(' \u00B7 '), last = title.slice(at + 3).replace(counter, '')
  const replaced = at > 0 && (last === suffix || startingLabels.includes(suffix) && startingLabels.includes(last))
  return `${replaced ? title.slice(0, at) : title} · ${suffix}`
}

function entry(library: Library, session: Session, title: string, legacyModel?: string): Entry {
  return versionedEntry({ id: nextId(library), title: nextSessionTitle(library, title), session, legacyModel })
}

// Whether deleting it loses more than a name and a headphone model.
export function hasTuning(s: Session) {
  return hasWork(s) || !!s.base.length || !!s.originalEQ?.base.length
}

// An empty session nobody named or set up. The next one can take its place.
function unused({ title, session }: Entry) {
  const { settings, upperHz } = session, name = title.replace(counter, '')
  return !hasTuning(session) && upperHz === undefined && (names.includes(name) || name === session.name)
    && settings.linearSeconds === undefined && (Object.keys(defaults) as (keyof typeof defaults)[]).every(key => settings[key] === defaults[key])
}

// PEQdB Diamond can be chosen again, so a different model doesn't need to save it.
export function keepsNothing(s: Session) {
  return !hasTuning(s) || !hasWork(s) && !s.originalEQ?.base.length && s.startingTarget === 'Diamond'
}

// A name for the active session itself, so its present one doesn't count as taken.
function retitled({ active, others }: Library, title: string) {
  return nextSessionTitle({ active: { ...active, title: '' }, others }, title)
}

// Before the picker is ready, edits can also start a session or make a
// starting-sound backup. Allocate their final IDs and unique names against
// the complete index, without replaying edits or changing the open tuning.
export function finishOpening(loaded: Library, draft: Library): Library {
  if (draft.active === loaded.active) return loaded
  if (!draft.others.length) {
    const { active } = draft
    return { active: active.title === loaded.active.title ? active : { ...active, title: retitled(loaded, active.title) }, others: loaded.others }
  }
  const known = { active: loaded.active, others: [...loaded.others] }
  function restore(item: Entry) {
    if (item.id === loaded.active.id) return item
    const added = entry(known, item.session, item.title, item.legacyModel)
    known.others.push(added)
    return added
  }
  return { active: restore(draft.active), others: [...draft.others.map(restore), ...loaded.others] }
}

// Opens a new session. The current one stays in Sessions, unless it was never used.
export function add(library: Library, session: Session, title: string, legacyModel?: string): Library {
  const { active, others } = library
  if (unused(active)) return { active: versionedEntry({ id: active.id, title: retitled(library, title), session, legacyModel }), others }
  return { active: entry(library, session, title, legacyModel), others: [active, ...others] }
}

// Asking for a session by name always keeps the current one too.
export function newSession(library: Library, title: string): Library {
  return title.trim() ? { active: entry(library, fresh(), title), others: [library.active, ...library.others] } : add(library, fresh(), '')
}

export function changeModel(library: Library, name: string, sweeping: boolean): Library {
  const { active, others } = library, { session, title } = active, { settings, fit, upperHz } = session
  const next: Session = { ...fresh(), ...modelPreset(name), settings, fit: startingFit(fit, undefined), upperHz, resume: sweeping ? 'Sweep' : undefined }
  // Trying a few models before tuning shouldn't leave a session behind for each one.
  if (keepsNothing(session)) {
    const named = !!session.name && [session.name, `${session.name} · ${startingLabel(session)}`].includes(title.replace(counter, ''))
    return { active: { id: active.id, title: named ? retitled(library, name) : title, session: next }, others }
  }
  return add(library, next, name)
}

export function changeStartingEQ(library: Library, preset: StartingPreset, sweeping: boolean) {
  const { settings, fit, upperHz } = library.active.session
  const baseTitle = preset.name.trim() || library.active.title
  const title = withSuffix(baseTitle, startingLabel(preset))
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
    const backup = entry(library, before, withSuffix(active.title, startingLabel(before)), active.legacyModel)
    return { active: { id: active.id, title: active.title, session }, others: [backup, ...library.others] }
  }
  return { ...library, active: { ...active, session } }
}

// The copy goes next to the open session, which stays open.
export function duplicate(library: Library): Library {
  const { active, others } = library, { session, title, legacyModel } = active
  const copy = entry(library, { ...structuredClone(session), researchId: newResearchId() }, withSuffix(title, 'Copy'), legacyModel)
  return { active, others: [copy, ...others] }
}

export function retryBalance(library: Library) {
  const { session, title, legacyModel } = library.active
  const copy = { ...session, choices: [], reviews: undefined, sweepUndo: trimReviewUndo(session.sweepUndo),
    manual: undefined, balanceEnd: undefined, finishedEarly: undefined, refining: undefined, resume: 'Balance' as const }
  return add(library, { ...structuredClone(copy), researchId: newResearchId() }, withSuffix(title, 'Balance'), legacyModel)
}

export function recover(library: Library, { name, base, stereo, startingTarget }: StartingPreset) {
  const { session, title } = library.active
  const restored = { ...session, name, base, stereo, startingTarget, fit: startingFit(session.fit, startingTarget), originalEQ: undefined,
    reviews: undefined, sweepUndo: trimReviewUndo(session.sweepUndo), researchId: newResearchId() }
  return add(library, restored, withSuffix(title, startingLabel(restored)))
}

export function switchSession({ active, others }: Library, entry: Entry): Library {
  return { active: entry, others: [active, ...others.filter(other => other !== entry)] }
}

export function renameSession({ active, others }: Library, id: number, title: string): Library {
  const rename = (item: Entry) => item.id === id ? { ...item, title } : item
  return { active: rename(active), others: others.map(rename) }
}

// Deleting the open session opens the one used before it.
export function deleteSession({ active, others }: Library, id: number): Library {
  if (id !== active.id) return { active, others: others.filter(item => item.id !== id) }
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
