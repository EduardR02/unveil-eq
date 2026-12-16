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

const generic = <>
  <defs>
    <g id="start-ear">
      <path d="M37 173v54h9v-54" fill="var(--panel)" />
      <path d="M38 184h4m-4 8h4m-4 8h4" strokeWidth="1.4" />
      <rect x="31" y="137" width="21" height="40" rx="5" fill="#303638" />
      <path d="M32 146h19" stroke="currentColor" strokeWidth="4" />
      <circle cx="41.5" cy="164" r="3" />
      <g transform="rotate(-16 80 265)">
        <path d="M83 202H71C47 202 32 229 32 265s15 63 39 63h12Z" fill="var(--panel)" />
        <path d="M71 202c-15 9-21 35-21 63s6 54 21 63" stroke="#738180" />
        <rect x="26" y="255" width="15" height="20" rx="7" fill="#303638" />
        <circle cx="33.5" cy="265" r="2" stroke="currentColor" />
        <rect x="75" y="196" width="17" height="138" rx="7" fill="#303638" />
        <path d="M83 210v110" stroke="#738180" />
        <rect x="92" y="191" width="44" height="148" rx="20" stroke="currentColor" fill="currentColor" fillOpacity=".16" />
        <path d="M111 199q-11 2-11 15v102q0 13 11 15" stroke="currentColor" strokeWidth="1.5" />
      </g>
    </g>
  </defs>
  <path d="M36 138C39 60 102 11 200 11s161 49 164 127h-11C349 66 288 22 200 22S51 66 47 138Z" fill="#303638" />
  <path d="M70 73C99 40 140 27 200 27s101 13 130 46l-14 14c-29-24-63-36-116-36S113 63 84 87Z" fill="var(--panel)" />
  <path d="M84 76c30-24 64-35 116-35s86 11 116 35" stroke="#738180" strokeDasharray="3 5" />
  <use href="#start-ear" color="var(--mint)" />
  <use href="#start-ear" color="var(--pink)" transform="translate(400 0) scale(-1 1)" />
</>

const artwork = {
  generic: illustration(generic),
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
      <h1>{hasProgress ? heading : <>Hear what your headphones can really do <span>in 15 minutes</span></>}</h1>
      {hasProgress ? <p className="start-progress">
        {!!marks.length && <span data-step="Sweep"><strong>{marks.length}</strong> Sweep {marks.length === 1 ? 'mark' : 'marks'}</span>}
        {!!rounds && <span data-step="Balance"><strong>{rounds}</strong> Balance {rounds === 1 ? 'round' : 'rounds'}</span>}
        {!!adjustments && <span data-step="Fine tune"><strong>{adjustments}</strong> fine {adjustments === 1 ? 'adjustment' : 'adjustments'}</span>}
      </p> : <div className="start-intro">
        <p>Stock tuning and generic presets are based on average test rigs, which diverge from your own ears—especially in the treble. Tune yours directly by ear, no graphs or EQ experience needed.</p>
        <ol className="start-steps">
          <li data-step="Sweep"><strong>Sweep</strong> — Mark notes that jump out or drop off in a rising tone.</li>
          <li data-step="Balance"><strong>Balance</strong> — Slide between two versions of a song until it sounds right.</li>
          <li data-step="Fine tune"><strong>Fine tune</strong> — Adjust anything that still sounds off.</li>
          <li data-step="Compare"><strong>Compare &amp; export</strong> — Hear the difference against stock or another EQ, and export your preset.</li>
        </ol>
      </div>}
      <button className="start-model" onClick={choose} aria-haspopup="dialog"
        aria-labelledby="start-model-name" aria-describedby="start-model-detail">
        <Icon name="headphones" size={20} />
        <span>
          <span id="start-model-name">{selected ? name || 'Saved EQ' : <>Choose headphone model <small>(optional)</small></>}</span>
          <small id="start-model-detail">{selected
            ? base.length ? `Starting EQ: ${startingLabel(session)}` : 'No starting EQ'
            : 'For a measured starting EQ and graph preview'}</small>
        </span>
        <Icon name="chevron" size={17} />
      </button>
      <div className="start-prep">
        <p>Find a quiet spot, put on your headphones and turn off any other EQ. Set a comfortable volume where details are easy to hear without blasting your ears.</p>
      </div>
      <div className="start-action">
        <button className="primary" onClick={() => go(resume ?? 'Sweep')}>
          {resume ? `Resume ${resume}` : 'Start tuning'}<Icon name="next" />
        </button>
        {(resume || selected) && <button className="ghost" onClick={startOver} title="Keep this tuning in Sessions and start a new one">
          <Icon name="rewind" size={17} />Start over
        </button>}
      </div>
    </div>
    {selected ? artwork[headphoneFamily(name)] : artwork.hifiMan}
  </section>
}
