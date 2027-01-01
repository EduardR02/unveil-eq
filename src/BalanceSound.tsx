import { useEffect, useId, useMemo } from 'react'
import { add, N, type Curve } from './grid'
import { alignedResponse } from './measurement'
import { useModelName } from './ModelPicker'
import { idCurve, type Session } from './session'
import { SoundGraph } from './SoundGraph'
import { reviewedLayers } from './sweepReview'
import { limitEQ } from './upperEQ'
import { useMeasurement } from './useMeasurement'

const stops = 40, spread = 30 // grid bins
/** Blue where Balance and Fine tune changed more, mint where the sweep did. */
function colors(correction: Curve, total: Curve, strength: number) {
  return Array.from({ length: stops + 1 }, (_, n) => {
    const at = Math.round(n * (N - 1) / stops)
    let swept = 0, tuned = 0
    for (let i = Math.max(0, at - spread); i <= Math.min(N - 1, at + spread); i++) {
      swept += Math.abs(correction[i])
      tuned += Math.abs(total[i] - correction[i])
    }
    return <stop key={n} offset={n / stops} stopColor={`color-mix(in srgb, color-mix(in srgb, var(--mint-line) ${Math.round(100 * (swept + tuned ? swept / (swept + tuned) : 0))}%, var(--balance-line)) ${strength}%, var(--bg))`} />
  })
}

/** What Balance came to, as the headphones play it. Without a measurement it is the EQ alone. */
export function BalanceSound({ session, correction, total, preferences, manual }: {
  session: Session; correction: Curve; total: Curve; preferences: Curve[]; manual: Curve | null // `total` is one of these preferences with everything else
}) {
  const id = useId(), { source, setEnabled, data } = useMeasurement(useModelName(session))
  useEffect(() => { if (source) setEnabled(true) }, [source])
  const measured = useMemo(() => data ? alignedResponse(data.curve) : undefined, [data])
  const gradients = useMemo(() => [100, 20].map(strength =>
    <linearGradient key={strength} id={id + strength} gradientUnits="userSpaceOnUse" x2={N - 1}>{colors(correction, total, strength)}</linearGradient>), [correction, total, id])
  // Another sweep strength, or A and B after the extra comparisons, change the line but not the scale.
  const reach = useMemo(() => (['full', 'partial'] as const).flatMap(sweepMode => {
    const { correction, compensation } = reviewedLayers({ ...session, sweepMode }, undefined, session.upperHz), rest = manual ? add(correction, manual) : correction
    return preferences.map(own => add(rest, limitEQ(add(own, compensation), session.upperHz)))
  }), [session, preferences, manual])
  const traces = useMemo(() => [{ label: 'With your EQ', tone: 'fit', curve: total, from: idCurve, ink: `url(#${id}100)`, fill: `url(#${id}20)`, lead: true }], [total, id])
  return <div className="mu-sound">
    <svg width="0" height="0" aria-hidden>{gradients}</svg>
    <div className="mu-sound-key"><span>Without EQ</span><span>With your EQ</span></div>
    <SoundGraph reach={reach} name={session.name} traces={traces} measured={measured} plain="Without EQ" />
  </div>
}
