import { useEffect, useState } from 'react'
import { loadMeasurement, measurementSource, type Measurement } from './measurement'

type Selection = { data: Measurement | null; error: string | null }

export function useMeasurement(name: string | null | undefined) {
  const [availableName, setAvailableName] = useState<string | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const available = !!name && name === availableName
  const enabled = available && selection !== null

  useEffect(() => {
    setAvailableName(null)
    setSelection(null)
    if (!name) return
    let live = true
    measurementSource(name).then(source => {
      if (live && source) setAvailableName(name)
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
      if (!signal.aborted) setSelection({ data: null, error: 'Couldn’t load the measurement. Switch off and on to retry.' })
    })
    return () => controller.abort()
  }, [enabled, name])

  function setEnabled(on: boolean) {
    if (on !== enabled) setSelection(on && available ? { data: null, error: null } : null)
  }
  return { available, enabled, setEnabled, data: enabled ? selection.data : null, error: enabled ? selection.error : null }
}
