import { useId, useState } from 'react'
import type { Session, Update } from './session'
import { Icon } from './ui'

export function SweepStrength({ session, update, compact }: { session: Session; update: Update; compact: boolean }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const { sweepMode, marks, reviews, upperHz } = session
  if (!marks.some(m => !m.excluded && m.db && m.lo < (upperHz ?? Infinity))) return null
  const partial = sweepMode === 'partial'
  const edited = reviews?.some(r => r.strength !== null)
  return <section className="mu-strength" aria-label="Sweep strength for music" data-compact={compact || undefined}>
    <div className="mu-strength-row">
      <div>
        <button className="ghost" aria-controls={id} aria-expanded={open} onClick={() => setOpen(!open)}>
          <Icon name="wave" size={18} />Sweep strength for music <Icon name="chevron" size={15} />
        </button>
        {!compact && <p>{partial ? <><strong>Balance starts with reduced sweep corrections, not 100%.</strong> A sweep can’t tell which peaks and dips come from your headphones and which you’d hear naturally. We estimate how much to keep for music.</>
          : <><strong>Balance starts with your sweep corrections at 100%.</strong> Choose Estimated to start with smaller changes on music.</>}</p>}
        {!!edited && <small>Changes here only affect marks you haven’t adjusted on music.</small>}
      </div>
      <div className="seg" role="group" aria-label="Starting strength for sweep marks">
        <button aria-pressed={partial} onClick={() => !partial && update({ sweepMode: 'partial' })}>Estimated</button>
        <button aria-pressed={!partial} onClick={() => partial && update({ sweepMode: 'full' })}>Full · 100%</button>
      </div>
    </div>
    <div hidden={!open} id={id}>
      <p>Sound reaches your eardrum differently from a speaker (HRTF) and through headphones (HpTF). A sweep through headphones alone can’t tell us the difference. These percentages are a rule of thumb, not a measurement of your ears.</p>
      <p>We usually keep 60–75% of cuts and 25–50% of boosts, with less for narrow changes in the treble. We leave large, narrow boosts near 8 kHz off because a dip there may come from sound waves cancelling out. Protected marks stay off in both modes.</p>
      <p>Sweep itself plays your full adjustments. Music and export use the same strengths until you change them. You can adjust each one in <strong>Fine tune → Review sweep marks</strong>.</p>
    </div>
  </section>
}
