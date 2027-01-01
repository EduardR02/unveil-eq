import { useLayoutEffect, useRef, useState } from 'react'
import { progressOf } from '../Progress'
import type { Session, Stage } from '../session'
import { tryEQs } from '../sharedSession'
import { startingLabel } from '../startingEQ'
import { cloud } from '../traffic'
import { Icon } from '../ui'
import { EarStory } from './EarStory'
import { storyDue } from './firstVisit'
import { YourHeadphones } from './YourHeadphones'
import './start.css'

const steps = [
  ['Sweep', 'Mark sudden jumps or dips in volume.'],
  ['Balance', 'Move the slider until the music sounds right.'],
  ['Fine tune', 'Adjust one range of notes at a time.'],
  ['Compare', 'Listen to the result before you export it.'],
]

/** The steps, each with what it's for. Once there is work in progress, what has been done takes the place of the names. */
function Steps({ done }: { done: ReturnType<typeof progressOf> }) {
  return <ol className="st-steps" data-done={!!done.length || undefined}>{steps.map(([step, what]) => {
    const parts = done.filter(part => part.step === step)
    if (!parts.length) return <li key={step} data-step={step} data-open={!!done.length || undefined}>{step}<span className="sr-only">: {what}</span></li>
    return <li key={step} data-step={step}>
      <span className="st-done">{parts.map(({ count, one, many }) => `${count} ${count === 1 ? one : many}`).join(', ')}</span>
      <span className="st-count" aria-hidden>{step} {parts.reduce((sum, { count }) => sum + count, 0)}</span>
    </li>
  })}</ol>
}

/** The start page, and the choice of headphones that opens in its place. With work in progress it is where you go on. */
export function Start({ id, session, title, go, choose, pick, startOver, privacy, openEQs, introOver, covered }: {
  id: number; session: Session; title: string; go: (stage: Stage) => void; choose: () => void; pick: (name: string) => void; startOver: () => void; privacy?: () => void; openEQs?: () => void
  introOver: () => void // the story has ended, or someone went on
  covered: boolean // a dialog is open on top
}) {
  const [choosing, setChoosing] = useState(false), [row, setRow] = useState<HTMLElement | null>(null)
  const model = useRef<HTMLButtonElement>(null), returning = useRef(false)
  useLayoutEffect(() => {
    if (!choosing && returning.current) model.current?.focus({ preventScroll: true })
    returning.current = choosing
  }, [choosing])
  // Whoever goes on before the end doesn't see it again.
  useLayoutEffect(() => introOver, [introOver])

  const { name, base, stereo, startingTarget } = session
  const done = progressOf(session), resume = done.length ? session.resume : undefined
  const next = <button type="button" className="st-next" onClick={() => go(resume ?? 'Sweep')}>{resume ? `Resume ${resume}` : 'Start tuning'}<Icon name="next" size={22} /></button>
  if (choosing) return <YourHeadphones {...{ id, session, pick, covered, next }} startingEQ={choose} back={() => setChoosing(false)} />
  const imported = startingTarget === 'Imported', label = base.length ? startingLabel(session) : ''
  const details = [label && (name ? `Starting EQ: ${label}` : imported && 'No model selected'), imported && stereo && 'L/R locked'].filter(Boolean).join(' · ')
  return <section className="st st-a">
    <EarStory key={resume && 'resume'} play={storyDue()} over={introOver} row={row} title={resume && (/^Session \d+$/.test(title) ? 'Your headphone EQ' : title)} />
    <p className="st-how">Unveil EQ evens out the loud and quiet spots you mark. Then tune with your own music.</p>
    <Steps done={resume ? done : []} />
    <p className="st-off">Turn off any other equalizer (EQ) first.</p>
    <div className="st-actions">
      <button type="button" className="st-model" ref={model} onClick={() => { introOver(); setChoosing(true) }}>
        <Icon name="headphones" size={21} />{name || label ? <><span>{name || label}{details && <small>{details}</small>}</span><small>Change</small></>
          : <span>Choose your headphones <small>(optional)</small></span>}
      </button>
      {next}
    </div>
    <div className="st-more" data-full={!!resume || undefined}>
      {openEQs && <button type="button" className="st-try" data-step={tryEQs} onClick={openEQs}><Icon name="people" size={18} />{tryEQs}</button>}
      {resume && <button type="button" onClick={startOver} title="Open an empty session. Your current tuning stays in Sessions."><Icon name="plus" size={16} />Start a new session</button>}
      <span className="st-again" ref={setRow} />
      {cloud && privacy && <button type="button" aria-haspopup="dialog" onClick={privacy}>Privacy</button>}
    </div>
  </section>
}
