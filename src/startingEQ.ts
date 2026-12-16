import { baseline, models } from './baseline'
import { diamond } from './diamond'
import type { Session } from './session'

export type StartingPreset = Pick<Session, 'name' | 'base' | 'startingTarget'>

export function startingLabel({ base, startingTarget }: StartingPreset) {
  if (!base.length) return 'No starting EQ'
  if (startingTarget === 'Diamond') return 'PEQdB Diamond'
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
export function restorablePreset({ originalEQ, base }: Session, model: string | null) {
  if (!originalEQ?.base.length) return
  if (!model && !base.length) return originalEQ
  if (model && originalEQ.name === model && originalEQ.startingTarget) return originalEQ
}

// Retain the first saved correction through repeated switches and reloads.
export function replaceStartingEQ(session: Session, { name, base, startingTarget }: StartingPreset, current = session.startingTarget) {
  const original = session.originalEQ ?? (session.base.length ? { name: session.name, base: session.base, startingTarget: current } : undefined)
  const restored = original && original.name === name && original.startingTarget === startingTarget
    && original.base.length === base.length && (original.base === base || base.every((v, i) => original.base[i] === v))
  return { name, base, startingTarget, originalEQ: restored ? undefined : original }
}
