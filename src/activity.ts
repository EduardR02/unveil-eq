// The browser remembers only the last UTC date of each milestone. The server
// gets increments, never the dates, an identifier, or the browser's history.
const events = [
  'open', 'see_sweep', 'see_balance', 'see_fine_tune', 'see_compare', 'see_export',
  'sweep_play', 'sweep_manual', 'sweep_mark', 'sweep_end', 'play_file', 'play_tab',
  'balance_choice', 'balance_finish', 'fine_adjust', 'review_start', 'review_save', 'compare_heard',
  'full_copy', 'full_download', 'layer_copy', 'layer_download',
] as const
export type Action = typeof events[number]
type Metric = Action | 'sweep_listen' | 'export_any' | 'export_full' | 'funnel_balance' | 'funnel_finish' | 'funnel_export'
export type ActivityHistory = Partial<Record<Metric, string>>
type Increment = [Metric, 0 | 1 | 2] // repeat today, first today, first ever
const metrics = new Set<string>([...events, 'sweep_listen', 'export_any', 'export_full', 'funnel_balance', 'funnel_finish', 'funnel_export'])

export function activityDelta(seen: ActivityHistory, day: string, action: Action) {
  const delta: Increment[] = []
  function record(metric: Metric) {
    const last = seen[metric]
    delta.push([metric, last === day ? 0 : last ? 1 : 2])
    seen[metric] = day
  }
  // A tab may stay open past midnight. Count it on the next real interaction.
  if (action !== 'open' && seen.open !== day) record('open')
  record(action)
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
  if (!Array.isArray(value) || !value.length || value.length > 5) return false
  const used = new Set<string>()
  for (const row of value) {
    if (!Array.isArray(row) || row.length !== 2 || !metrics.has(row[0]) || used.has(row[0])
      || !Number.isInteger(row[1]) || row[1] < 0 || row[1] > 2) return false
    used.add(row[0])
  }
  return true
}
