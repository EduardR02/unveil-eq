import { useLayoutEffect, useRef, useState } from 'react'
import type { Session } from '../session'
import { tryEQs } from '../sharedSession'
import { startingLabel } from '../startingEQ'
import { cloud } from '../traffic'
import { Icon } from '../ui'
import { EarStory } from './EarStory'
import { YourHeadphones } from './YourHeadphones'
import './start.css'

export type StartProps = {
  session: Session; begin: () => void; choose: () => void; pick: (name: string) => void; startOver: () => void; privacy?: () => void; openEQs?: () => void
  intro: boolean; introOver: () => void // the first visit, until its animation has ended
}

const steps = [
  ['Sweep', 'Mark sudden jumps or dips in volume.'],
  ['Balance', 'Move the slider until the music sounds right.'],
  ['Fine tune', 'Adjust one range of notes at a time.'],
]

/** The start page, and the choice of headphones that opens in its place. */
export function Start(props: StartProps) {
  const { session, begin, startOver, privacy, openEQs, intro, introOver } = props
  const [choosing, setChoosing] = useState(false)
  const model = useRef<HTMLButtonElement>(null), returning = useRef(false)
  useLayoutEffect(() => {
    if (!choosing && returning.current) model.current?.focus({ preventScroll: true })
    returning.current = choosing
  }, [choosing])
  // Whoever goes on before the end doesn't see it again.
  useLayoutEffect(() => introOver, [introOver])

  if (choosing) return <YourHeadphones {...props} back={() => setChoosing(false)} />
  const chosen = session.name || (session.base.length ? startingLabel(session) : '')
  return <section className="st st-a">
    <EarStory play={intro} over={introOver} />
    <p className="st-how">Unveil EQ evens out the loud and quiet spots you mark. Then tune with your own music.</p>
    <ol className="st-steps">{steps.map(([step, what]) => <li key={step} data-step={step}>{step}<span className="sr-only">: {what}</span></li>)}</ol>
    <p className="st-off">Turn off any other equalizer (EQ) first.</p>
    <div className="st-actions">
      <button type="button" className="st-model" ref={model} onClick={() => { introOver(); setChoosing(true) }}>
        <Icon name="headphones" size={21} />{chosen ? <><span>{chosen}</span><small>Change</small></> : <span>Choose your headphones <small>(optional)</small></span>}
      </button>
      <button type="button" className="st-next" onClick={begin}>Start tuning<Icon name="next" size={22} /></button>
    </div>
    <div className="st-more">
      {openEQs && <button type="button" className="st-try" data-step={tryEQs} onClick={openEQs}><Icon name="people" size={18} />{tryEQs}</button>}
      {chosen ? <button type="button" onClick={startOver} title="Keep this tuning in Sessions and start a new one">Start over</button> : <small>~15 min</small>}
      {cloud && privacy && <button type="button" aria-haspopup="dialog" onClick={privacy}>Privacy</button>}
    </div>
  </section>
}
