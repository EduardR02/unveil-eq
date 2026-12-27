import { useMemo, useState } from 'react'
import type { BalanceFlow } from './balanceFlow'
import { add, type Curve } from './grid'
import { preference, type Choice } from './inference'
import { idCurve } from './session'
import { Icon } from './ui'
import { limitEQ } from './upperEQ'

type Plan = NonNullable<BalanceFlow['plan']>
type Side = 0 | 1

// Only the learned preference differs. Use today's sweep and manual filters
// for both, and keep the saved mix as B and the player's gain reference.
export function useRefinementPreview(before: Choice[] | undefined, total: Curve, correction: Curve,
  compensation: Curve, manual: Curve | null, upperHz?: number) {
  const pair = useMemo(() => {
    if (!before) return
    const raw = preference(before)
    const prior = add(correction, limitEQ(compensation === idCurve ? raw : add(raw, compensation), upperHz))
    if (manual) for (let i = 0; i < prior.length; i++) prior[i] += manual[i]
    const b = { curve: total }
    return { a: { curve: prior }, b, center: b }
  }, [before, total, correction, compensation, manual, upperHz])
  // An old preview can't follow the listener into another stage, a sweep
  // check, or a new result, even on the first frame after the switch.
  const [picked, setPicked] = useState<Curve>()
  const preview = picked === pair?.a.curve ? picked : undefined
  function select(side: Side) { setPicked(side === 0 ? pair?.a.curve : undefined) }
  return { pair, preview, select }
}

function comparisons(count: number) {
  return count === 1 ? '1 comparison' : `${count} comparisons`
}

export function RefinementOffer({ plan, start }: { plan: Plan; start: () => void }) {
  return <div className="row mu-option">
    <div id="mu-refinement-offer">
      <h3>{plan.remaining === 1 ? 'Likely one more guided comparison' : `About ${plan.remaining} more guided comparisons`}</h3>
      <p className="mu-room" data-room={plan.room}>Room for refinement
        <span aria-hidden="true"><i /><i /><i /></span>{plan.room}
      </p>
    </div>
    <button className="ghost" aria-describedby="mu-refinement-offer" onClick={start}>Keep going <Icon name="next" size={16} /></button>
  </div>
}

export function RefinementResult({ completed, before, ready, listen, revert }: {
  completed: number; before: boolean; ready: boolean; listen: (side: Side) => void; revert: () => void
}) {
  return <div className="row mu-option">
    <div>
      <h3>Refinement saved</h3>
      <p role="status">{before ? 'Before is a preview only.' : `${comparisons(completed)} added`}</p>
    </div>
    <div className="row mu-audition">
      <div className="seg" role="group" aria-label="Listen to your refinement">
        <button disabled={!ready} aria-pressed={before} aria-keyshortcuts="A" onClick={() => listen(0)}>A · Before</button>
        <button disabled={!ready} aria-pressed={!before} aria-keyshortcuts="B" onClick={() => listen(1)}>B · Refined</button>
      </div>
      <button className="ghost" aria-label="Revert refinement" title="Remove only the extra comparisons" onClick={revert}>Revert</button>
    </div>
  </div>
}
