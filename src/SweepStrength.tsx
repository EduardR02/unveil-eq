import { useLayoutEffect, useRef, useState } from 'react'
import type { Session, Update } from './session'
import { Icon, Modal } from './ui'

type Strength = { session: Session; update: Update; compact?: boolean; inHeader?: boolean; onReset?: () => void }
const isEdited = (session: Session) => session.reviews?.some(r => r.strength !== null)

function Modes({ session, update }: Pick<Strength, 'session' | 'update'>) {
  const partial = session.sweepMode === 'partial'
  return <div className="seg" role="group" aria-label="Default strength for sweep marks">
    <button aria-pressed={partial} onClick={() => !partial && update({ sweepMode: 'partial' })}>Estimated</button>
    <button aria-pressed={!partial} onClick={() => partial && update({ sweepMode: 'full' })}>Full · 100%</button>
  </div>
}

/** A page that moves this setting around passes `dialog`, whether the dialog is open, and draws the dialog itself in a place that stays. */
export function SweepStrength({ dialog, ...props }: Strength & { dialog?: readonly [open: boolean, setOpen: (open: boolean) => void] }) {
  const { session, update, compact, inHeader } = props, own = useState(false)
  const [open, setOpen] = dialog ?? own
  const partial = session.sweepMode === 'partial'
  // The button that opened the dialog may have been replaced by the time it closes.
  const button = useRef<HTMLButtonElement>(null), wasOpen = useRef(open)
  useLayoutEffect(() => {
    if (wasOpen.current && !open && document.activeElement === document.body) button.current!.focus()
    wasOpen.current = open
  }, [open])
  return <div className="mu-strength" data-compact={compact || inHeader || undefined}>
    <button ref={button} className={inHeader ? 'ghost mu-exit' : 'ghost'} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {inHeader ? `Sweep corrections: ${partial ? 'Estimated' : 'Full'}`
        : compact ? <>Default: {partial ? 'Estimated' : 'Full'} <Icon name="settings" size={16} /></>
        : <>Sweep corrections <Icon name="info" size={16} /></>}
    </button>
    {!compact && !inHeader && <>
      <p>{isEdited(session) ? 'This setting only affects marks you haven’t adjusted on music.'
        : partial ? <>Some peaks and dips are natural, so we apply <strong>less than 100%</strong> of each correction.</>
        : 'Your sweep corrections play at full strength.'}</p>
      <Modes session={session} update={update} />
    </>}
    {!dialog && open && <SweepStrengthDialog {...props} close={() => setOpen(false)} />}
  </div>
}

export function SweepStrengthDialog({ session, update, compact, inHeader, onReset, close }: Strength & { close: () => void }) {
  // They stay here until it closes, even if the page gets room for them.
  const inside = !!(compact || inHeader), [kept, keep] = useState(inside)
  if (inside && !kept) keep(true)
  return <Modal title="Sweep corrections on music" close={close}>
    {kept && <Modes session={session} update={update} />}
    {isEdited(session) && <p>Marks you’ve adjusted on music keep their saved strengths when you switch the default.</p>}
    <p>Some peaks and dips come from your own ears, and a sweep can’t tell which ones to leave alone.</p>
    <p><strong>Full</strong> uses the amounts you set in Sweep. It’s the default without a starting EQ.</p>
    <p><strong>Estimated</strong> usually keeps 60–75% of cuts and 25–50% of boosts. It’s the default with a starting EQ, which already corrects part of the same response.</p>
    <details className="mu-estimate">
      <summary>How the estimate works <Icon name="chevron" size={15} /></summary>
      <p>The percentages are a rule of thumb, not a measurement of your ears. Narrow changes in the treble are reduced the most.</p>
      <p>Boosts of 4 dB or more stay off if they’re at most a third of an octave wide and centered between 6.5 and 10.5 kHz, where a deep dip can come from sound waves cancelling out. Opposing marks at the same spot share the lower estimate.</p>
    </details>
    <p>Music and export use the same strengths. Sweep still plays your original adjustments. Protected marks stay off.{!compact && <> Adjust individual marks in <strong>Fine tune → Review sweep marks</strong>.</>}</p>
    {onReset && <div className="mu-strength-reset">
      <p>To replace individual settings too, set every mark in the graph to full strength. You can undo this in Fine tune.</p>
      <button onClick={() => { onReset(); close() }}>Set all visible marks to 100%</button>
    </div>}
  </Modal>
}
