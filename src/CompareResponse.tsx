import { memo, useId, useMemo, useState } from 'react'
import { ResponsePlot } from './EQPlot'
import { diamondTarget } from './diamond'
import { N, type Curve } from './grid'
import { alignedResponse, overlapOffset } from './measurement'
import { useModelName } from './ModelPicker'
import type { StartingPreset } from './startingEQ'
import { useMeasurement } from './useMeasurement'
import './compareResponse.css'

type Props = { session: StartingPreset; a: Curve; b: Curve; rightA?: Curve; rightB?: Curve }

const isFlat = (eq: Curve) => eq.every(gain => gain === eq[0])
function project(eq: Curve, measured?: Curve) {
  if (!measured) return eq
  return isFlat(eq) ? measured : alignedResponse(measured, eq)
}
// No EQ stays where it is, and the other curve moves to it. Otherwise B moves to A.
function overlap(eqA: Curve, eqB: Curve, measured?: Curve): [Curve, Curve] {
  const a = project(eqA, measured), b = project(eqB, measured), offset = overlapOffset(a, b)
  return !offset ? [a, b] : isFlat(eqB) ? [a.map(db => db - offset), b] : [a, b.map(db => db + offset)]
}

export const CompareResponse = memo(function CompareResponse({ session, a, b, rightA, rightB }: Props) {
  const [right, setRight] = useState(false)
  const name = useModelName(session)
  const { source, enabled, setEnabled, data, error } = useMeasurement(name)
  const [showTarget, setShowTarget] = useState(false)
  const targetSelected = enabled && showTarget
  const target = useMemo(() => diamondTarget(source), [source])
  const note = useId()
  const curveA = right ? rightA ?? a : a
  const curveB = right ? rightB ?? b : b
  const measurement = enabled ? data : null
  const measured = useMemo(() => measurement && alignedResponse(measurement.curve), [measurement]) ?? undefined
  const diamond = useMemo(() => measured && targetSelected && target
    ? alignedResponse(Float64Array.from({ length: N }, (_, i) => target(i))) : null, [measured, targetSelected, target])
  const [projectedA, projectedB] = useMemo(() => overlap(curveA, curveB, measured), [curveA, curveB, measured])
  const traces = useMemo(() => {
    const lines = [
      { label: 'A', tone: 'compare-a', curve: projectedA },
      { label: 'B', tone: 'compare-b', curve: projectedB },
    ]
    if (measured && measured !== projectedA && measured !== projectedB) {
      lines.push({ label: 'No EQ', tone: 'compare-reference', curve: measured })
    }
    if (diamond) lines.push({ label: 'PEQdB Diamond', tone: 'compare-diamond', curve: diamond })
    return lines
  }, [projectedA, projectedB, measured, diamond])

  return <section className="cr-response" aria-label="A/B frequency response">
    <div className="row wrap cr-toolbar">
      <div className="cr-key" aria-hidden>{traces.map(t => t.tone !== 'compare-diamond' &&
        <span className={`eq-${t.tone}`} key={t.tone}>{t.label}</span>)}</div>
      {(rightA || rightB) && <div className="seg cr-channel" role="group" aria-label="Graph channel">
        <button aria-pressed={!right} onClick={() => setRight(false)}>Left</button>
        <button aria-pressed={right} onClick={() => setRight(true)}>Right</button>
      </div>}
      {source && <div className="cr-view">
        <div className="seg" role="group" aria-label="Graph view" aria-describedby={enabled ? note : undefined}>
          <button aria-pressed={!enabled} onClick={() => {
            setShowTarget(false)
            setEnabled(false)
          }}>EQ only</button>
          <button aria-pressed={enabled} onClick={() => {
            if (!enabled) setShowTarget(false)
            setEnabled(true)
          }} title="Estimate A and B using your headphone measurement">With headphone response</button>
        </div>
        {target && <button className="cr-target" aria-pressed={targetSelected}
          aria-label="PEQdB Diamond target" title="Show the PEQdB Diamond target with the headphone response"
          onClick={() => {
            setShowTarget(!targetSelected)
            setEnabled(true)
          }}>PEQdB Diamond<span> target</span></button>}
      </div>}
    </div>
    <ResponsePlot traces={traces} label={measured ? 'Inspect estimated headphone response by frequency' : 'Inspect A/B EQ gain by frequency'} />
    {enabled && <p className="cr-note" id={note} role="status">{measurement
      ? <>{name && `${name} · `}<a href={measurement.url} target="_blank" rel="noreferrer">{measurement.source}</a> measurement</>
      : error ?? 'Loading headphone measurement…'}</p>}
  </section>
})
