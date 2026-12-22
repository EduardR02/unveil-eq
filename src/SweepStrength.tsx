import { useState } from 'react'
import type { Session, Update } from './session'
import { Icon, Modal } from './ui'

export function SweepStrength({ session, update, compact, onReset }: {
  session: Session; update: Update; compact?: boolean; onReset?: () => void
}) {
  const [open, setOpen] = useState(false)
  // At full strength music plays what Sweep did, so Balance has nothing to
  // explain. Stay in place if the listener has just switched to it here.
  const [switched, setSwitched] = useState(false)
  const partial = session.sweepMode === 'partial'
  const edited = session.reviews?.some(r => r.strength !== null)
  if (!compact && !partial && !session.base.length && !switched) return null
  function choose(sweepMode: Session['sweepMode']) {
    setSwitched(true)
    update({ sweepMode })
  }
  const modes = <div className="seg" role="group" aria-label="Default strength for sweep marks">
    <button aria-pressed={partial} onClick={() => !partial && choose('partial')}>Estimated</button>
    <button aria-pressed={!partial} onClick={() => partial && choose('full')}>Full · 100%</button>
  </div>
  return <div className="mu-strength" data-compact={compact || undefined}>
    <button className="ghost" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {compact ? <>Default: {partial ? 'Estimated' : 'Full'} <Icon name="settings" size={16} /></>
        : <>Sweep corrections <Icon name="info" size={16} /></>}
    </button>
    {!compact && <>
      <p>{edited ? 'This setting only affects marks you haven’t adjusted on music.'
        : partial ? <>Some peaks and dips are natural, so we apply <strong>less than 100%</strong> of each correction.</>
        : 'Your sweep corrections play at full strength.'}</p>
      {modes}
    </>}
    {open && <Modal title="Sweep corrections on music" close={() => setOpen(false)}>
      {compact && modes}
      {edited && <p>Marks you’ve adjusted on music keep their saved strengths when you switch the default.</p>}
      <p>Some peaks and dips come from your own ears, and a sweep can’t tell which ones to leave alone.</p>
      <p><strong>Full</strong> uses the amounts you set in Sweep. It’s the default without a starting EQ.</p>
      <p><strong>Estimated</strong> usually keeps 60–75% of cuts and 25–50% of boosts. It’s the default with a starting EQ, which already corrects part of the same response.</p>
      <details>
        <summary>How the estimate works <Icon name="chevron" size={15} /></summary>
        <p>The percentages are a rule of thumb, not a measurement of your ears. Narrow changes in the treble are reduced the most.</p>
        <p>Boosts of 4 dB or more stay off if they’re at most a third of an octave wide and centered between 6.5 and 10.5 kHz, where a deep dip can come from sound waves cancelling out. Opposing marks at the same spot share the lower estimate.</p>
      </details>
      <p>Music and export use the same strengths. Sweep still plays your original adjustments. Protected marks stay off.{!compact && <> Adjust individual marks in <strong>Fine tune → Review sweep marks</strong>.</>}</p>
      {onReset && <div className="mu-strength-reset">
        <p>To replace individual settings too, set every mark in the graph to full strength. You can undo this in Fine tune.</p>
        <button onClick={() => { onReset(); setOpen(false) }}>Set all visible marks to 100%</button>
      </div>}
    </Modal>}
  </div>
}
