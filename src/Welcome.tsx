import type { ReactNode } from 'react'
import type { Session, Stage } from './session'
import { guidedCount } from './inference'
import { startingLabel } from './startingEQ'
import { headphoneFamily } from './headphoneFamily'
import { hifiMan } from './HiFiMan'
import { hd600 } from './HD600'
import { dt770 } from './DT770'
import { airPodsMax } from './AirPodsMax'
import { hd800 } from './HD800'
import { Icon } from './ui'
import { cloud } from './traffic'
import './Welcome.css'

function illustration(headphones: ReactNode) {
  return <svg className="start-art" viewBox="0 0 400 352" fill="none" stroke="#a9b5b4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <defs>
      <linearGradient id="start-wave">
        <stop stopColor="var(--mint)" />
        <stop offset=".52" stopColor="var(--fg)" />
        <stop offset="1" stopColor="var(--pink)" />
      </linearGradient>
    </defs>
    {headphones}
    <path stroke="url(#start-wave)" strokeWidth="3.5" d="M91 166c23 0 24-19 39-19s20 49 34 49 14-73 26-73 10 92 20 92 9-88 17-88 7 70 14 70 6-54 12-54 6 41 11 41 5-31 10-31 4 22 9 22 4-14 8-14 3 5 18 5" />
  </svg>
}

const artwork = {
  hifiMan: illustration(hifiMan),
  hd600: illustration(hd600),
  dt770: illustration(dt770),
  airPodsMax: illustration(airPodsMax),
  hd800: illustration(hd800),
}

export function Welcome({ session, title, go, choose, startOver, privacy }: {
  session: Session; title: string; go: (stage: Stage) => void; choose: () => void; startOver: () => void; privacy?: () => void
}) {
  const { name, base, resume, marks, choices } = session
  const rounds = guidedCount(choices)
  const adjustments = choices.length - rounds
  const selected = !!name || !!base.length
  const imported = session.startingTarget === 'Imported'
  const filters = session.manual?.length ?? 0
  const hasProgress = !!resume && (marks.length > 0 || choices.length > 0 || filters > 0)
  const heading = /^Session \d+$/.test(title) ? 'Your headphone EQ' : title
  return <section className="start">
    <div className="start-setup">
      <h1>{hasProgress ? heading : <>Find your EQ <span>by ear</span></>}</h1>
      {hasProgress ? <p className="start-progress">
        {!!marks.length && <span data-step="Sweep"><strong>{marks.length}</strong> Sweep {marks.length === 1 ? 'mark' : 'marks'}</span>}
        {!!rounds && <span data-step="Balance"><strong>{rounds}</strong> Balance {rounds === 1 ? 'round' : 'rounds'}</span>}
        {!!adjustments && <span data-step="Fine tune"><strong>{adjustments}</strong> fine {adjustments === 1 ? 'adjustment' : 'adjustments'}</span>}
        {!!filters && <span data-step="Fine tune"><strong>{filters}</strong> manual {filters === 1 ? 'filter' : 'filters'}</span>}
      </p> : <>
        <p className="start-intro">Even a preset for your exact model can miss peaks and dips in the treble. The shape of your ears and how your headphones fit both matter. We’ll help you correct those differences and find the tuning you enjoy most.</p>
        <dl className="start-steps">
          <dt data-step="Sweep">Sweep</dt>
          <dd>Mark any sudden jumps or dips that bother you. Unveil EQ works out the adjustments.</dd>
          <dt data-step="Balance">Balance</dt>
          <dd>Play a song you know and move the slider until it sounds right. Each comparison helps Unveil EQ learn your preferences.</dd>
          <dt data-step="Fine tune">Fine tune</dt>
          <dd>Listen as you adjust specific ranges, review Sweep marks or edit the EQ by hand. Compare the results before you export.</dd>
        </dl>
      </>}
      <button className="start-model" onClick={choose} aria-haspopup="dialog">
        <Icon name="headphones" size={19} />
        <span>
          <span>{selected ? name || startingLabel(session) : <>Starting sound <small>(optional)</small></>}</span>
          <small id="start-model-detail">
            {!selected ? 'Headphone model and starting EQ' : !name && imported ? 'No model selected'
              : base.length ? `Starting EQ: ${startingLabel(session)}` : 'No starting EQ'}
            {imported && session.stereo && ' · L/R locked'}
          </small>
        </span>
        <span>{selected ? 'Change' : 'Choose'}<Icon name="chevron" size={16} /></span>
      </button>
      <p>Put on your headphones in a quiet room and turn off any other EQ. Set the volume so you can hear details comfortably.</p>
      <div className="start-action">
        <button className="start-next" onClick={() => go(resume ?? 'Sweep')}>
          {resume ? `Resume ${resume}` : 'Start tuning'}<Icon name="next" size={22} />
        </button>
        {resume || selected ? <div className="start-secondary">
          <button className="ghost" onClick={startOver} title="Keep this tuning in Sessions and start a new one">
            <Icon name="rewind" size={17} />Start over
          </button>
          {cloud && privacy && <button type="button" className="start-privacy" aria-haspopup="dialog" onClick={privacy}>Privacy</button>}
        </div> : <small className="start-meta">
          ~15 min
          {cloud && privacy && <><span aria-hidden="true">·</span><button type="button" className="start-privacy" aria-haspopup="dialog" onClick={privacy}>Privacy</button></>}
        </small>}
      </div>
    </div>
    {artwork[headphoneFamily(name)]}
  </section>
}
