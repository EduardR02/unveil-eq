import { useEffect, useState } from 'react'
import { loadMeasurement, measurementSource, type Measurement } from './measurement'
import { countAction } from './traffic'

type Model = { name: string; source: string }
let latest: Model | null = null // so that the next page knows it from its first frame
type Selection = { data: Measurement | null; error: string | null }

export function useMeasurement(name: string | null | undefined) {
  const [model, setModel] = useState<Model | null>(latest)
  const [selection, setSelection] = useState<Selection | null>(null)
  const source = model && model.name === name ? model.source : null
  const enabled = !!source && selection !== null

  useEffect(() => {
    setSelection(null)
    if (!name || latest?.name === name) return setModel(name ? latest : null)
    setModel(null)
    let live = true
    measurementSource(name).then(source => {
      if (live && source) setModel(latest = { name, source })
    }, () => { /* An offline or mismatched local catalog cannot identify a model. */ })
    return () => { live = false }
  }, [name])

  useEffect(() => {
    if (!name || !enabled) return
    const controller = new AbortController()
    const { signal } = controller
    loadMeasurement(name, signal).then(data => {
      if (!signal.aborted) setSelection({ data, error: null })
    }, () => {
      if (!signal.aborted) {
        countAction('err_measurement_fetch')
        setSelection({ data: null, error: 'Couldn’t load the measurement. Switch to EQ only and back to retry.' })
      }
    })
    return () => controller.abort()
  }, [enabled, name])

  function setEnabled(on: boolean) {
    if (on !== enabled) setSelection(on && source ? { data: null, error: null } : null)
  }
  return { source, enabled, setEnabled, data: enabled ? selection.data : null, error: enabled ? selection.error : null }
}
