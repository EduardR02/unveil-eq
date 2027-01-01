import type { ReactNode } from 'react'
import type { Session, Stage } from './session'
import { Progress, progressOf } from './Progress'
import { startingLabel } from './startingEQ'
import { tryEQs } from './sharedSession'
import { headphoneFamily } from './headphoneFamily'
import { hifiMan } from './HiFiMan'
import { hd600 } from './HD600'
import { dt770 } from './DT770'
import { airPodsMax } from './AirPodsMax'
import { hd800 } from './HD800'
import { wh1000xm } from './WH1000XM'
import { Ribbon } from './Ribbon'
import { Icon } from './ui'
import { cloud } from './traffic'
import { Start } from './start/Start'
import './Welcome.css'

function illustration(headphones: ReactNode) {
  return <svg className="start-art" viewBox="0 0 400 352" fill="none" stroke="#a9b5b4" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {headphones}
  </svg>
}

const artwork = {
  hifiMan: illustration(hifiMan),
  hd600: illustration(hd600),
  dt770: illustration(dt770),
  airPodsMax: illustration(airPodsMax),
  hd800: illustration(hd800),
  wh1000xm: illustration(wh1000xm),
}

export function Welcome({ session, title, go, choose, pick, startOver, privacy, openEQs, intro, introOver, covered }: {
  session: Session; title: string; go: (stage: Stage) => void; choose: () => void; pick: (name: string) => void; startOver: () => void; privacy?: () => void; openEQs?: () => void
  intro: boolean; introOver: () => void; covered: boolean
}) {
  const { name, base, resume } = session
  const selected = !!name || !!base.length
  const imported = session.startingTarget === 'Imported'
  if (!resume || !progressOf(session).length) return <Start {...{ session, choose, pick, privacy, openEQs, intro, introOver, covered }} begin={() => go('Sweep')} />
  const heading = /^Session \d+$/.test(title) ? 'Your headphone EQ' : title
  return <section className="start">
    <div className="start-setup">
      <h1>{heading}</h1>
      <p className="start-progress">
        <Progress session={session} />
      </p>
      <div className="start-choices">
        <button className="start-model" onClick={choose} aria-haspopup="dialog">
          <Icon name="headphones" size={19} />
          <span>
            <span>{selected ? name || startingLabel(session) : <>Starting sound <small>(optional)</small></>}</span>
            <small>
              {!selected ? 'Headphone model and starting EQ' : !name && imported ? 'No model selected'
                : base.length ? `Starting EQ: ${startingLabel(session)}` : 'No starting EQ'}
              {imported && session.stereo && ' · L/R locked'}
            </small>
          </span>
          <span>{selected ? 'Change' : 'Choose'}<Icon name="chevron" size={16} /></span>
        </button>
        {openEQs && <button className="start-model" data-step={tryEQs} onClick={openEQs}>
          <Icon name="people" size={19} />
          <span>
            <span>EQs from other people</span>
            <small>Listen with your own music</small>
          </span>
          <span>{tryEQs}<Icon name="next" size={16} /></span>
        </button>}
      </div>
      <p>Put on your headphones in a quiet room and turn off any other EQ. Set the volume so you can hear details comfortably.</p>
      <div className="start-action">
        <button className="start-next" onClick={() => go(resume)}>
          Resume {resume}<Icon name="next" size={22} />
        </button>
        <div className="start-secondary">
          <button className="ghost" onClick={startOver} title="Open an empty session. Your current tuning stays in Sessions.">
            <Icon name="plus" size={17} />Start a new session
          </button>
          {cloud && privacy && <button type="button" className="start-privacy" aria-haspopup="dialog" onClick={privacy}>Privacy</button>}
        </div>
      </div>
    </div>
    <Ribbon className="start-ribbon" />
    {artwork[headphoneFamily(name)]}
  </section>
}
