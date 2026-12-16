import { expect, test } from 'bun:test'
import { flat } from '../src/grid'
import { musicContrast } from '../src/musicContrast'

test('loudness matching removes shared gain but preserves a change in stereo balance', () => {
  const left = flat(), right = flat().fill(-2)
  right[200] = 4
  const boosted = right.map(v => v + 3)
  expect(musicContrast(left, flat().fill(3), right, boosted).same).toBe(true)
  expect(musicContrast(left, left, right, boosted).same).toBe(false)
})

test('opposing EQ moves in the two ears reinforce rather than cancel when choosing a clip', () => {
  const original = flat(), left = flat(), right = flat()
  left[300] = 5
  right[300] = -5
  const contrast = musicContrast(left, original, right)
  expect(contrast.same).toBe(false)
  expect(contrast.focus[300]).toBe(5)
  expect(contrast.focus[100]).toBe(0)
  expect(musicContrast(original, original, undefined, right).focus[300]).toBeGreaterThan(3)
})
