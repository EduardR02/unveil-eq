import { useState } from 'react'
import type { Session, Update } from './session'
import { Icon, Modal } from './ui'

export function SweepStrength({ session, update, compact, onReset }: {
  session: Session; update: Update; compact?: boolean; onReset?: () => void
}) {
  const [open, setOpen] = useState(false)
  const partial = session.sweepMode === 'partial'
  const edited = session.reviews?.some(r => r.strength !== null)
  const modes = <div className="seg" role="group" aria-label="Default strength for sweep marks">
    <button aria-pressed={partial} onClick={() => !partial && update({ sweepMode: 'partial' })}>Estimated</button>
    <button aria-pressed={!partial} onClick={() => partial && update({ sweepMode: 'full' })}>Full · 100%</button>
  </div>
  return <div className="mu-strength" data-compact={compact || undefined}>
    <button className="ghost" aria-haspopup="dialog" onClick={() => setOpen(true)}>
      {compact ? <>Default: {partial ? 'Estimated' : 'Full'} <Icon name="settings" size={16} /></>
        : <>Sweep corrections <Icon name="info" size={16} /></>}
    </button>
    {!compact && <>
      <p>{edited ? 'This setting only affects marks you haven’t adjusted on music.'
        : partial ? <>Some peaks and dips are natural, so we apply <strong>less than 100%</strong> of each correction.</>
        : 'You’re hearing the full amounts you set in Sweep. Estimated uses smaller corrections.'}</p>
      {modes}
    </>}
    {open && <Modal title="Sweep corrections on music" close={() => setOpen(false)}>
      {compact && modes}
      {edited && <p>Marks you’ve adjusted on music keep their saved strengths when you switch the default.</p>}
      <p>Some peaks and dips are part of how you hear everyday sounds. A headphone sweep alone can’t tell us which ones to leave alone.</p>
      <p><strong>Estimated</strong> usually keeps 60–75% of cuts and 25–50% of boosts, with less for narrow changes in the treble. <strong>Full</strong> uses your original sweep amounts.</p>
      <details>
        <summary>How the estimate works</summary>
        <p>We can’t measure the difference between how sound reaches your eardrum from a loudspeaker (HRTF) and through headphones (HpTF). The percentages are a rule of thumb.</p>
        <p>A deep dip can come from sound waves cancelling out. We leave boosts of 4 dB or more off by default if they’re at most a third of an octave wide and centered between 6.5 and 10.5 kHz. Opposing marks at the same spot share the lower estimate.</p>
      </details>
      <p>Music and export use the same strengths. Sweep still plays your original adjustments. Protected marks stay off.{!compact && <> Adjust individual marks in <strong>Fine tune → Review sweep marks</strong>.</>}</p>
      {onReset && <div className="mu-strength-reset">
        <p>To replace individual settings too, set every mark in the graph to full strength. You can undo this in Fine tune.</p>
        <button onClick={() => { onReset(); setOpen(false) }}>Set all visible marks to 100%</button>
      </div>}
    </Modal>}
  </div>
}
