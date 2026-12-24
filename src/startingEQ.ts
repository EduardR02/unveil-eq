import { baseline, models } from './baseline'
import { diamond } from './diamond'
import type { Session } from './session'
import { musicProfile } from './musicProfile'

export type StartingPreset = Pick<Session, 'name' | 'base' | 'stereo' | 'startingTarget'>

export function importedPreset(text: string, name: string): StartingPreset {
  const { curve, right } = musicProfile(text)
  if (curve.some(x => Math.abs(x) > 36) || right?.some(x => Math.abs(x) > 36)) {
    throw new Error('Choose a starting EQ that stays between −36 and +36 dB in each ear.')
  }
  const base = Array.from(curve)
  if (!right) return { name, base, startingTarget: 'Imported' }
  const stereo = new Array<number>(base.length)
  for (let i = 0; i < base.length; i++) {
    stereo[i] = (base[i] - right[i]) / 2
    base[i] = (base[i] + right[i]) / 2
  }
  return { name, base, stereo, startingTarget: 'Imported' }
}

function sameCurve(a?: number[], b?: number[]) {
  return a === b || !!a && !!b && a.length === b.length && a.every((v, i) => v === b[i])
}

export function sameBase(a: StartingPreset, b: StartingPreset) {
  return sameCurve(a.base, b.base) && sameCurve(a.stereo, b.stereo)
    && (a.startingTarget === 'Imported') === (b.startingTarget === 'Imported')
}

export function startingLabel({ base, startingTarget }: StartingPreset) {
  if (!base.length) return 'No starting EQ'
  if (startingTarget === 'Diamond') return 'PEQdB Diamond'
  if (startingTarget === 'Imported') return 'Imported EQ'
  if (startingTarget === 'Shared') return 'From Try EQs'
  return startingTarget === 'AutoEq' ? 'Saved AutoEq' : 'Saved EQ'
}

// A name identifies the headphones. Only an explicit Diamond choice loads a correction.
export function modelPreset(name: string): StartingPreset {
  return { name, base: [], startingTarget: undefined }
}

export async function diamondPreset(name: string): Promise<StartingPreset | null> {
  const curve = await diamond(name)
  return curve && { name, base: Array.from(curve), startingTarget: 'Diamond' }
}

// Older sessions could also have a filename here. Never infer a model from the name alone.
export async function matchesAutoEq(name: string, base: number[]) {
  if (!(await models()).includes(name)) return false
  const curve = await baseline(name)
  return curve.length === base.length && curve.every((v, i) => v === base[i])
}

// Undo removing a saved file, but never offer it as a correction for a selected model.
export function restorablePreset({ originalEQ, base, startingTarget }: Session, model: string | null) {
  if (!originalEQ?.base.length) return
  if (model === '' && (!base.length || startingTarget === 'Imported')) return originalEQ
  if (model && originalEQ.name === model && originalEQ.startingTarget) return originalEQ
}

// Retain the first saved correction through repeated switches and reloads.
export function replaceStartingEQ(session: Session, preset: StartingPreset, current = session.startingTarget) {
  const { name, base, startingTarget, stereo } = preset
  const original = session.originalEQ ?? (session.base.length
    ? { name: session.name, base: session.base, stereo: session.stereo, startingTarget: current } : undefined)
  const restored = original && original.name === name && original.startingTarget === startingTarget && sameBase(original, preset)
  return { name, base, startingTarget, stereo, originalEQ: restored ? undefined : original }
}
