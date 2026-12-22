import { expect, test } from 'bun:test'
import { renderToStaticMarkup } from 'react-dom/server'
import { ResearchSetting } from '../src/Research'
import { Welcome } from '../src/Welcome'
import { fresh } from '../src/session'

function noop() {}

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

test('Welcome shows ~15 min on fresh start and omits the cloud-only Privacy link in non-cloud builds', () => {
  const start = renderToStaticMarkup(<Welcome session={fresh()} title="Session 1" go={noop} choose={noop} startOver={noop} privacy={noop} />)
  expect(start).toContain('~15 min')
  expect(start).not.toContain('About 15 minutes')
  expect(start).not.toContain('start-privacy')

  const resuming = renderToStaticMarkup(<Welcome session={{ ...fresh(), resume: 'Sweep' }} title="Session 1" go={noop} choose={noop} startOver={noop} privacy={noop} />)
  expect(resuming).toContain('Resume Sweep')
  expect(resuming).toContain('Start over')
  expect(resuming).toContain('start-secondary')
  expect(resuming).not.toContain('~15 min')
  expect(resuming).not.toContain('start-privacy')
})
