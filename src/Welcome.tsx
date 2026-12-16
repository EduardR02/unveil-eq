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

export function Welcome({ session, title, go, choose, startOver }: {
  session: Session; title: string; go: (stage: Stage) => void; choose: () => void; startOver: () => void
}) {
  const { name, base, resume, marks, choices } = session
  const rounds = guidedCount(choices)
  const adjustments = choices.length - rounds
  const selected = !!name || !!base.length
  const hasProgress = !!resume && (marks.length > 0 || choices.length > 0)
  const heading = /^Session \d+$/.test(title) ? 'Your headphone EQ' : title
  return <section className="start">
    <div className="start-setup">
      <h1>{hasProgress ? heading : <>Find your EQ <span>by ear</span></>}</h1>
      {hasProgress ? <p className="start-progress">
        {!!marks.length && <span data-step="Sweep"><strong>{marks.length}</strong> Sweep {marks.length === 1 ? 'mark' : 'marks'}</span>}
        {!!rounds && <span data-step="Balance"><strong>{rounds}</strong> Balance {rounds === 1 ? 'round' : 'rounds'}</span>}
        {!!adjustments && <span data-step="Fine tune"><strong>{adjustments}</strong> fine {adjustments === 1 ? 'adjustment' : 'adjustments'}</span>}
      </p> : <div className="start-intro">
        <p>How your headphones fit affects which notes stand out.</p>
        <p>Mark any jumps or dips in volume as a tone rises. Then slide between two versions of a song until it sounds right. You can save your EQ as a preset.</p>
      </div>}
      <button className="start-model" onClick={choose} aria-haspopup="dialog"
        aria-labelledby="start-model-name" aria-describedby="start-model-detail">
        <Icon name="headphones" size={20} />
        <span>
          <span id="start-model-name">{selected ? name || 'Saved EQ' : <>Choose headphone model <small>(optional)</small></>}</span>
          <small id="start-model-detail">{selected
            ? base.length ? `Starting EQ: ${startingLabel(session)}` : 'No starting EQ'
            : 'Check for measurements and a starting EQ'}</small>
        </span>
        <Icon name="chevron" size={17} />
      </button>
      <p>Find a quiet spot and put on your headphones. Turn off any other EQ and set a comfortable volume.</p>
      <div className="start-action">
        <button className="primary" onClick={() => go(resume ?? 'Sweep')}>
          {resume ? `Resume ${resume}` : 'Start tuning'}<Icon name="next" />
        </button>
        {resume || selected ? <button className="ghost" onClick={startOver} title="Keep this tuning in Sessions and start a new one">
          <Icon name="rewind" size={17} />Start over
        </button> : <small>About 15 minutes</small>}
      </div>
    </div>
    {artwork[headphoneFamily(name)]}
  </section>
}
