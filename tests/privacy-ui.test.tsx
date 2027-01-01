import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ResearchSetting } from '../src/Research'
import { Start } from '../src/start/Start'
import { fresh } from '../src/session'

function noop() {}
const rest = { pick: noop, introOver: noop, intro: false, covered: false }

test('ResearchSetting starts collapsed by default and opens its explanation when defaultOpen is set', () => {
  const collapsed = renderToStaticMarkup(<ResearchSetting checked />)
  expect(collapsed).toContain('Share my tunings for research')
  expect(collapsed).toContain('aria-expanded="false"')
  expect(collapsed).toContain('hidden=""')
  expect(collapsed).not.toContain('research-hint')

  const expanded = renderToStaticMarkup(<ResearchSetting checked defaultOpen />)
  expect(expanded).toContain('aria-expanded="true"')
  expect(expanded).not.toContain('hidden=""')
  expect(expanded).toContain('We study how people tune the same headphones.')
  expect(expanded).toContain('group later edits of the same preset')
})

test('Start shows all four steps on a fresh start and omits the cloud-only Privacy link in non-cloud builds', () => {
  const start = renderToStaticMarkup(<Start {...rest} session={fresh()} title="Session 1" go={noop} choose={noop} startOver={noop} privacy={noop} />)
  for (const step of ['Sweep', 'Balance', 'Fine tune', 'Compare']) expect(start).toContain(`<li data-step="${step}">`)
  expect(start).not.toContain('>Privacy<')

  const marks = [{ lo: 3000, hi: 3200, db: -2, excluded: false, pass: 1 }]
  const resuming = renderToStaticMarkup(<Start {...rest} session={{ ...fresh(), marks, resume: 'Sweep' }} title="Session 1" go={noop} choose={noop} startOver={noop} privacy={noop} />)
  expect(resuming).toContain('Resume Sweep')
  expect(resuming).toContain('Start a new session')
  expect(resuming).toContain('Your headphone EQ')
  expect(resuming).toContain('>1 Sweep mark</span>')
  expect(resuming).toContain('<li data-step="Balance" data-open="true">')
  expect(resuming).toContain('Turn off any other equalizer (EQ) first.')
  expect(resuming).not.toContain('>Privacy<')
})

test('Start offers to start, not resume, after only visiting a later step', () => {
  const props = { title: 'Session 1', go: noop, choose: noop, startOver: noop, privacy: noop }
  for (const resume of ['Compare', 'Export'] as const) {
    const visited = renderToStaticMarkup(<Start {...rest} session={{ ...fresh(), resume }} {...props} />)
    expect(visited).toContain('Start tuning')
    expect(visited).not.toContain('Resume')
    expect(visited).not.toContain('Start a new session')
    // With only a model there is no work to put aside, and Change is on the same page.
    const chosen = renderToStaticMarkup(<Start {...rest} session={{ ...fresh(), name: 'HD 600', resume }} {...props} />)
    expect(chosen).toContain('Change')
    expect(chosen).not.toContain('Start a new session')
  }
})
