import { decodeSession, fresh, type Session } from './session'
import { modelPreset, startingLabel, type StartingPreset } from './startingEQ'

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

export function initialLibrary(session: Session): Library {
  const title = session.name.trim() || 'Session 1'
  return { active: { id: 1, title, session, legacyModel: missingModel(session) }, others: [] }
}

function nextId({ active, others }: Library) {
  return others.reduce((max, item) => Math.max(max, item.id), active.id) + 1
}

export function nextSessionTitle(library: Library, title = '', id = nextId(library)) {
  const { active, others } = library
  const name = title.trim() || `Session ${id}`
  let unique = name
  for (let n = 2; active.title === unique || others.some(item => item.title === unique); n++) unique = `${name} (${n})`
  return unique
}

function entry(library: Library, session: Session, title: string, legacyModel?: string): Entry {
  const id = nextId(library)
  return { id, title: nextSessionTitle(library, title, id), session, legacyModel }
}

function add(library: Library, session: Session, title: string, legacyModel?: string): Library {
  return { active: entry(library, session, title, legacyModel), others: [library.active, ...library.others] }
}

export function newSession(library: Library, title: string) {
  return add(library, fresh(), title)
}

export function changeModel(library: Library, name: string, sweeping: boolean) {
  const { settings, fit, upperHz } = library.active.session
  return add(library, { ...fresh(), ...modelPreset(name), settings, fit, upperHz, resume: sweeping ? 'Sweep' : undefined }, name)
}

export function changeStartingEQ(library: Library, preset: StartingPreset, sweeping: boolean) {
  const { settings, fit, upperHz } = library.active.session
  const baseTitle = preset.name.trim() || library.active.title
  const title = `${baseTitle} · ${startingLabel(preset)}`
  return add(library, { ...fresh(), ...preset, settings, fit, upperHz, resume: sweeping ? 'Sweep' : undefined }, title)
}

export function sameBase(a: number[], b: number[]) {
  return a === b || a.length === b.length && a.every((v, i) => v === b[i])
}

export function editSession(library: Library, changes: Partial<Session>): Library {
  const { active } = library
  const before = active.session
  const session = { ...before, ...changes }
  // Reviews address the original marks by position, not frequency.
  if (session.reviews && (session.marks !== before.marks || !sameBase(session.base, before.base))) session.reviews = undefined
  if (changes.base && hasWork(before)) {
    // Save the previous version under its own name. Keep the active session
    // and deck in place. Immutable edits can share the untouched history.
    const backup = entry(library, before, `${active.title} · ${startingLabel(before)}`, active.legacyModel)
    return { active: { id: active.id, title: active.title, session }, others: [backup, ...library.others] }
  }
  return { ...library, active: { ...active, session } }
}

export function duplicate(library: Library, retry = false) {
  const { session, title, legacyModel } = library.active
  const copy = retry ? { ...session, choices: [], reviews: undefined, manual: undefined, balanceEnd: undefined, resume: 'Balance' as const } : session
  return add(library, structuredClone(copy), `${title} · ${retry ? 'Balance' : 'Copy'}`, legacyModel)
}

export function recover(library: Library, { name, base, startingTarget }: StartingPreset) {
  const { session, title } = library.active
  const restored = { ...session, name, base, startingTarget, originalEQ: undefined, reviews: undefined }
  return add(library, restored, `${title} · ${startingLabel(restored)}`)
}

export function switchSession({ active, others }: Library, entry: Entry): Library {
  return { active: entry, others: [active, ...others.filter(other => other !== entry)] }
}

export function deleteActive({ others }: Library): Library {
  return others.length ? { active: others[0], others: others.slice(1) } : initialLibrary(fresh())
}

// Keep downloads compatible with the original single-session JSON format.
export function sessionJSON({ session, title, legacyModel }: Entry) {
  return JSON.stringify({ ...session, sessionTitle: title, legacyModel: legacyModel ?? null })
}

export function importSession(library: Library, json: string) {
  const { sessionTitle, legacyModel, ...data } = JSON.parse(json)
  const session = decodeSession(data)
  const title = typeof sessionTitle === 'string' && sessionTitle.trim() || session.name || 'Imported session'
  return add(library, session, title, legacyModel === undefined || legacyModel === session.name ? missingModel(session) : undefined)
}
