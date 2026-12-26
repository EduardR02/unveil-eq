import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { useComparison, type Comparison, type SharedProfile } from '../src/CompareEQ'
import { flat, hz, type Curve } from '../src/grid'
import { preference } from '../src/inference'
import { fresh, idCurve, type Session } from '../src/session'
import { toSharedEQ, triedCurve } from '../src/sharedSession'

function compared(session: Session, eq = toSharedEQ(session)) {
  const swept = triedCurve(session, { detail: { id: 'x', name: 'Mine', by: '', model: 'A', published: 0, tries: 0, likes: 0, graph: [], eq }, model: 'A', from: null, to: null })
  const shared: SharedProfile = { key: {}, name: 'Mine', description: '', curve: swept, swept }
  let result: Comparison | undefined
  function Probe() {
    result = useComparison(idCurve, preference(session.choices), null, null, null, null, 'both', false, true, undefined, shared,
      session, idCurve, swept)
    return null
  }
  renderToStaticMarkup(<Probe />)
  expect(result!.profiles.some(p => p.curve && p.name === 'PEQdB Diamond')).toBe(false)
  return result!.pair.map(i => result!.profiles[i].name)
}

test('your own published EQ is compared with the original, not with the same tuning', () => {
  const shape = (f: number): Curve => flat().map((_, i) => Math.exp(-(Math.log2(hz(i) / f) ** 2)))
  const session: Session = { ...fresh(), name: 'A', choices: [{ direction: Array.from(shape(3000)), value: 0.7 }] }
  expect(compared(session)).toEqual(['Original', 'Mine'])
  const other = { ...session, choices: [{ direction: Array.from(shape(200)), value: 0.7 }] }
  expect(compared(session, toSharedEQ(other))).toEqual(['Your tuning', 'Mine'])
})
