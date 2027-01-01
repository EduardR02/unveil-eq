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

// Random, so two tabs can't give new sessions the same ID, and a deleted session's ID never comes back.
// Older versions count up from the highest one, so leave them room.
function newId() {
  return 1 + Math.floor(Math.random() * 2 ** 52)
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
  return versionedEntry({ id: newId(), title: nextSessionTitle(library, title), session, legacyModel })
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

// Naming an unnamed pair keeps its tuning, unless that builds on an EQ from elsewhere.
export const onlyNames = ({ name, base, startingTarget }: Session) => !name && (!base.length || startingTarget === 'Imported')

// Whether another model leaves this tuning behind in Sessions.
export const leavesTuning = (s: Session) => !onlyNames(s) && !keepsNothing(s)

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
  if (unused(active)) return { active: versionedEntry({ id: newId(), title: retitled(library, title), session, legacyModel }), others }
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
  return others.length ? { active: others[0], others: others.slice(1) } : { active: { ...initialLibrary(fresh()).active, id: newId() }, others: [] }
}

export const entriesOf = ({ active, others }: Library) => [active, ...others]

function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((item, i) => equal(item, b[i]))
  const x = a as Record<string, unknown>, y = b as Record<string, unknown>
  return Object.keys({ ...x, ...y }).every(key => equal(x[key], y[key]))
}

// Decoding fills in defaults, so a session in use equals its stored copy. The open step isn't work.
export function sameWork(a: Entry, b: Entry) {
  if (a.session === b.session) return true
  const [x, y] = [a, b].map(entry => ({ ...decodeSession(versionedEntry(entry).session), resume: undefined }))
  return equal(x, y)
}

export function sameEntry(a: Entry, b: Entry) {
  return a.title === b.title && a.legacyModel === b.legacyModel && sameWork(a, b)
    && decodeSession(versionedEntry(a).session).resume === decodeSession(versionedEntry(b).session).resume
}

function mergeEntry(before: Entry, mine: Entry, theirs: Entry) {
  if (mine === before || mine === theirs) return theirs
  if (theirs === before) return mine
  const entry = sameWork(theirs, before) ? mine : sameWork(mine, before) || sameWork(mine, theirs) ? theirs : undefined
  if (!entry) throw new Error('Both tabs changed the same session')
  const title = mine.title === before.title ? theirs.title : mine.title
  return title === entry.title ? entry : { ...entry, title }
}

// Combines two sets of changes to the same sessions, the open one first. Throws if both changed one session's tuning.
// A session changed on one side and deleted on the other is kept.
export function mergeEntries(before: Entry[], mine: Entry[], theirs: Entry[]): Entry[] {
  const seen = new Map(before.map(entry => [entry.id, entry])), stored = new Map(theirs.map(entry => [entry.id, entry]))
  const kept: Entry[] = []
  for (const entry of mine) {
    const old = seen.get(entry.id), now = stored.get(entry.id)
    if (now && !old) throw new Error('Two sessions have the same ID')
    if (now && old) kept.push(mergeEntry(old, entry, now))
    else if (!old || entry.title !== old.title || !sameWork(entry, old)) kept.push(entry)
  }
  const listed = new Set(mine.map(entry => entry.id))
  const added = theirs.filter(entry => {
    const old = seen.get(entry.id)
    return !listed.has(entry.id) && (!old || entry.title !== old.title || !sameWork(entry, old))
  })
  const merged = [...kept.slice(0, 1), ...added, ...kept.slice(1)]
  if (!merged.length) return mine.slice(0, 1) // A library is never empty.
  for (const [i, entry] of merged.entries()) {
    if (stored.get(entry.id)?.title === entry.title) continue
    const title = retitled({ active: entry, others: merged.filter(other => other !== entry) }, entry.title)
    if (title !== entry.title) merged[i] = { ...entry, title }
  }
  return merged
}

// Moves a change made to an older copy of the library onto the current one. The session opened last stays open.
export function rebase(before: Library, next: Library, current: Library): Library {
  if (before === current) return next
  if (before === next) return current
  const [first, second] = current.active.id === before.active.id ? [next, current] : [current, next]
  const [active, ...others] = mergeEntries(entriesOf(before), entriesOf(first), entriesOf(second))
  return { active, others }
}

// Shows what's stored. The tuning of the session with the ID `keep` isn't replaced, even if another tab changed it.
// A deleted session stays open, and is saved again if it's edited.
export function adoptEntries(library: Library, stored: Entry[], keep?: number): Library {
  const { active } = library, now = stored.find(entry => entry.id === active.id)
  const others = stored.filter(entry => entry !== now)
  const kept = now && (keep !== active.id || now.session === active.session) ? now : active
  const title = now ? now.title : retitled({ active, others }, active.title)
  const shown = kept.title === title ? kept : { ...kept, title }
  const same = shown === active && others.length === library.others.length && others.every((entry, i) => entry === library.others[i])
  return same ? library : { active: shown, others }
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
