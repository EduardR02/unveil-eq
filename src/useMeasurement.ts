import { useEffect, useState } from 'react'
import { loadMeasurement, measurementSource, type Measurement } from './measurement'
import { countAction } from './traffic'

type Selection = { data: Measurement | null; error: string | null }

export function useMeasurement(name: string | null | undefined) {
  const [model, setModel] = useState<{ name: string; source: string } | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const source = model && model.name === name ? model.source : null
  const enabled = !!source && selection !== null

  useEffect(() => {
    setModel(null)
    setSelection(null)
    if (!name) return
    let live = true
    measurementSource(name).then(source => {
      if (live && source) setModel({ name, source })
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
