import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { readClipboardEQ, StartingSound } from '../src/StartingSound'
import { fresh, type Session } from '../src/session'
import { importedPreset } from '../src/startingEQ'

function render(session: Session) {
  function unexpected(): never { throw Error('Rendering must not change the session') }
  return renderToStaticMarkup(<StartingSound session={session} update={unexpected}
    dialog={{ changeDevice: unexpected, switchStartingEQ: unexpected, close: unexpected }} />)
}

test('starting EQ import is available before picking a model or loading the model list', () => {
  const dialog = render(fresh())
  expect(dialog).toContain('From file')
  expect(dialog).toContain('From clipboard')
  expect(dialog).toContain('aria-expanded="false"')
  expect(dialog).not.toContain('aria-haspopup="dialog"')
})

test('an unnamed stereo import shows the locked difference and still offers model selection', () => {
  const preset = importedPreset('Channel: L\nPreamp: -1 dB', '')
  const dialog = render({ ...fresh(), ...preset })
  expect(dialog).toContain('Imported EQ')
  expect(dialog).toContain('Left and right differences are locked')
  expect(dialog).toContain('Choose model')
})

test('a mono import with a model is not mistaken for AutoEq or a stereo import', () => {
  const preset = importedPreset('Filter: ON PK Fc 100 Hz Gain 2 dB Q 1', 'HIFIMAN Ananda Nano')
  const dialog = render({ ...fresh(), ...preset })
  expect(dialog).toContain('Imported EQ')
  expect(dialog).not.toContain('Saved AutoEq')
  expect(dialog).not.toContain('Left and right differences are locked')
})

test('empty or unreadable clipboard opens the manual paste box cleanly', async () => {
  for (const text of ['', '   \r\n\t ']) {
    expect(await readClipboardEQ(async () => text)).toEqual({
      manual: true,
      notice: { role: 'status', text: 'Clipboard is empty. Paste your EQ below.' },
    })
  }
  expect(await readClipboardEQ(async () => { throw new Error('denied') })).toEqual({ manual: true })
  expect(await readClipboardEQ(() => { throw new TypeError('unavailable') })).toEqual({ manual: true })
  expect(await readClipboardEQ(async () => 'Filter: ON PK Fc 100 Hz Gain 2 dB Q 1')).toEqual({
    text: 'Filter: ON PK Fc 100 Hz Gain 2 dB Q 1',
  })
})
