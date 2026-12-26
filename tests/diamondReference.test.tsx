import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { flat, type Curve } from '../src/grid'
import type { Session } from '../src/session'
import { limitEQ } from '../src/upperEQ'
import { useDiamondReference } from '../src/useDiamondReference'

test('Compare immediately reuses only a saved Diamond correction, without fading it twice', () => {
  const base = flat().fill(3)
  const baseline = limitEQ(base, 10000)
  function reference(startingTarget: Session['startingTarget']): Curve | null {
    const session = { name: 'HIFIMAN Ananda Nano', base: Array.from(base), startingTarget }
    let result: Curve | null = null
    function Probe() {
      result = useDiamondReference(session, baseline, true, 10000)
      return null
    }
    renderToStaticMarkup(<Probe />)
    return result
  }
  expect(reference('Diamond')).toBe(baseline)
  expect(reference('AutoEq')).toBeNull()
  expect(reference('Imported')).toBeNull()
  expect(reference(undefined)).toBeNull()
})
