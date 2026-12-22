import type { Session } from './session'

// The browser remembers only the last UTC date of each milestone. The server
// gets increments, never the dates, an identifier, or the browser's history.
const events = [
  'open', 'see_sweep', 'see_balance', 'see_fine_tune', 'see_compare', 'see_export',
  'sweep_play', 'sweep_manual', 'sweep_mark', 'sweep_end', 'play_file', 'play_tab',
  'balance_choice', 'balance_finish', 'fine_adjust', 'review_start', 'review_save', 'compare_heard',
  'full_copy', 'full_download', 'layer_copy', 'layer_download',
  'sweep_noise', 'manual_filter', 'manual_loudness', 'tab_loop', 'compare_blind', 'compare_match',
  'export_balanced', 'export_compact', 'export_super_compact', 'export_precision', 'export_custom', 'export_editable', 'export_split',
  'err_tab_capture', 'err_file_decode', 'err_measurement_fetch', 'err_export_blocked', 'err_audio_context',
] as const
export type Action = typeof events[number]
const sources = ['start_none', 'start_diamond', 'start_autoeq', 'start_imported', 'start_saved'] as const
type Source = typeof sources[number]
export type Metric = Action | Source | 'start_any' | 'start_preset' | 'sweep_listen' | 'export_any' | 'export_full' | 'funnel_balance' | 'funnel_finish' | 'funnel_export'
export type ActivityHistory = Partial<Record<Metric, string>>
export type Increment = [Metric, 0 | 1 | 2] // repeat today, first today, first ever
export type BatchedActivity = [Metric, number, number, number] // metric, actions, browsers, firsts
const metrics = new Set<string>([...events, ...sources, 'start_any', 'start_preset', 'sweep_listen', 'export_any', 'export_full', 'funnel_balance', 'funnel_finish', 'funnel_export'])
const listening = {
  sweep_play: true, sweep_manual: true, sweep_mark: true, play_file: true, play_tab: true,
  balance_choice: true, fine_adjust: true, review_save: true, compare_heard: true,
} satisfies Partial<Record<Action, true>>

// The immutable base (even the empty one) survives edits and session switches.
// Count first use on this page, not opening a step, loading a file or exporting.
export function startSource(started: WeakSet<number[]>, { base, startingTarget }: Session, action: Action): Source | undefined {
  if (!Object.hasOwn(listening, action) || started.has(base)) return
  started.add(base)
  if (!base.length) return 'start_none'
  if (startingTarget === 'Imported') return 'start_imported'
  if (startingTarget === 'Diamond') return 'start_diamond'
  return startingTarget === 'AutoEq' ? 'start_autoeq' : 'start_saved'
}

export function activityDelta(seen: ActivityHistory, day: string, action: Action, source?: Source) {
  const delta: Increment[] = []
  function record(metric: Metric) {
    const last = seen[metric]
    delta.push([metric, last === day ? 0 : last ? 1 : 2])
    seen[metric] = day
  }
  // A tab may stay open past midnight. Count it on the next real interaction.
  if (action !== 'open' && seen.open !== day) record('open')
  record(action)
  if (source) {
    record(source)
    record('start_any')
    if (source !== 'start_none') record('start_preset')
  }
  // Ordered milestones are across visits in this browser, not necessarily
  // the same preset. Keep direct entries (e.g. skipping Sweep) separate.
  switch (action) {
    case 'sweep_play': case 'sweep_manual': record('sweep_listen'); break
    case 'balance_choice': if (seen.sweep_listen) record('funnel_balance'); break
    case 'balance_finish': if (seen.funnel_balance) record('funnel_finish'); break
    case 'full_copy': case 'full_download':
      record('export_any')
      record('export_full')
      if (seen.funnel_finish) record('funnel_export')
      break
    case 'layer_copy': case 'layer_download': record('export_any'); break
  }
  return delta
}

export function validActivity(value: unknown): value is Increment[] {
  // At most: midnight open, action, its rollup, source and two start totals.
  if (!Array.isArray(value) || !value.length || value.length > 6) return false
  const used = new Set<string>()
  let source: Source | undefined
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== 2 || !metrics.has(row[0]) || used.has(row[0])
      || !Number.isInteger(row[1]) || row[1] < 0 || row[1] > 2) return false
    if (sources.includes(row[0])) {
      if (source) return false
      source = row[0]
    }
    used.add(row[0])
  }
  if (!source) return !used.has('start_any') && !used.has('start_preset')
  return used.has('start_any') && used.has('start_preset') === (source !== 'start_none')
    && value.some(([event]) => Object.hasOwn(listening, event))
}

export function validBatchedActivity(value: unknown): value is BatchedActivity[] {
  if (!Array.isArray(value) || !value.length || value.length > metrics.size) return false
  const used = new Set<string>()
  let sourceActions = 0, presetActions = 0, startAnyActions = 0, startPresetActions = 0
  let hasListening = false
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== 4 || typeof row[0] !== 'string' || !metrics.has(row[0]) || used.has(row[0])) return false
    const [event, actions, browsers, firsts] = row
    if (!Number.isInteger(actions) || actions < 1 || actions > 1000
      || !Number.isInteger(browsers) || browsers < 0 || browsers > 2 || browsers > actions
      || !Number.isInteger(firsts) || firsts < 0 || firsts > 1 || firsts > browsers) return false
    used.add(event)
    if (Object.hasOwn(listening, event)) hasListening = true
    if ((sources as readonly string[]).includes(event)) {
      sourceActions += actions
      if (event !== 'start_none') presetActions += actions
    } else if (event === 'start_any') {
      startAnyActions = actions
    } else if (event === 'start_preset') {
      startPresetActions = actions
    }
  }
  if (sourceActions !== startAnyActions || presetActions !== startPresetActions) return false
  if (sourceActions > 0 && !hasListening) return false
  return true
}
