import { memo, useId, useMemo, useState } from 'react'
import { ResponsePlot } from './EQPlot'
import { diamondTarget } from './diamond'
import { N, type Curve } from './grid'
import { alignedResponse } from './measurement'
import { useModelName } from './ModelPicker'
import type { StartingPreset } from './startingEQ'
import { useMeasurement } from './useMeasurement'
import './compareResponse.css'

type Props = { session: StartingPreset; a: Curve; b: Curve; rightA?: Curve; rightB?: Curve }

function project(eq: Curve, measured?: Curve) {
  if (!measured) return eq
  return eq.every(gain => gain === eq[0]) ? measured : alignedResponse(measured, eq)
}

export const CompareResponse = memo(function CompareResponse({ session, a, b, rightA, rightB }: Props) {
  const [right, setRight] = useState(false)
  const name = useModelName(session)
  const { source, enabled, setEnabled, data, error } = useMeasurement(name)
  const [showTarget, setShowTarget] = useState(false)
  const target = useMemo(() => diamondTarget(source), [source])
  const note = useId()
  const curveA = right ? rightA ?? a : a
  const curveB = right ? rightB ?? b : b
  const measurement = enabled ? data : null
  const measured = useMemo(() => measurement && alignedResponse(measurement.curve), [measurement]) ?? undefined
  const diamond = useMemo(() => measured && showTarget && target
    ? alignedResponse(Float64Array.from({ length: N }, (_, i) => target(i))) : null, [measured, showTarget, target])
  const projectedA = useMemo(() => project(curveA, measured), [curveA, measured])
  const projectedB = useMemo(() => project(curveB, measured), [curveB, measured])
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

  // The graph and its controls have their own keyboard interactions, not the listening shortcuts.
  return <section className="cr-response" aria-label="A/B frequency response" onKeyDown={e => e.stopPropagation()}>
    <div className="row wrap cr-toolbar">
      <div className="cr-key" aria-hidden>{traces.map(t => <span className={`eq-${t.tone}`} key={t.tone}>{t.label}</span>)}</div>
      {(rightA || rightB) && <div className="seg cr-channel" role="group" aria-label="Graph channel">
        <button aria-pressed={!right} onClick={() => setRight(false)}>Left</button>
        <button aria-pressed={right} onClick={() => setRight(true)}>Right</button>
      </div>}
    </div>
    <ResponsePlot traces={traces} label={measured ? 'Inspect estimated headphone response by frequency' : 'Inspect A/B EQ gain by frequency'} />
    {source && <div className="cr-measurement">
      <label><input type="checkbox" checked={enabled} onChange={e => {
        setShowTarget(false)
        setEnabled(e.target.checked)
      }} aria-describedby={enabled ? note : undefined} />Headphone measurement</label>
      {target && <label className="cr-target"><input type="checkbox" checked={enabled && showTarget} onChange={e => {
        setShowTarget(e.target.checked)
        if (e.target.checked) setEnabled(true)
      }} aria-describedby={enabled ? note : undefined} />PEQdB Diamond target</label>}
      {enabled && <p id={note} role="status">{measurement
        ? <>A and B include the <a href={measurement.url} target="_blank" rel="noreferrer">{measurement.source}</a> measurement. Curves match on average from 300 Hz to 3 kHz. Treble can differ on your ears.</>
        : error ?? 'Loading…'}</p>}
    </div>}
  </section>
})
