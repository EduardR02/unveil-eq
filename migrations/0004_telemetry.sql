-- Deduplicate re-exports per session while tracking edited revisions.
-- Legacy rows keep NULL session_id and remain deduplicated by tunings_ref.
ALTER TABLE tunings ADD COLUMN session_id TEXT;
ALTER TABLE tunings ADD COLUMN state_hash TEXT;

CREATE UNIQUE INDEX tunings_session_state
  ON tunings (session_id, state_hash)
  WHERE session_id IS NOT NULL;

-- Link feedback to a session even when an identical tuning was already stored.
ALTER TABLE feedback ADD COLUMN session_id TEXT;

CREATE INDEX feedback_session
  ON feedback (session_id)
  WHERE session_id IS NOT NULL;

-- Coarse daily device and referrer counters. No per-visit rows or paths.
CREATE TABLE device_daily (
  day TEXT NOT NULL DEFAULT (date('now')),
  device TEXT NOT NULL,
  tab_audio INTEGER NOT NULL,
  visits INTEGER NOT NULL,
  browsers INTEGER NOT NULL,
  PRIMARY KEY (day, device, tab_audio)
) WITHOUT ROWID;

CREATE TABLE referrer_daily (
  day TEXT NOT NULL DEFAULT (date('now')),
  host TEXT NOT NULL,
  visits INTEGER NOT NULL,
  browsers INTEGER NOT NULL,
  PRIMARY KEY (day, host)
) WITHOUT ROWID;

CREATE VIEW daily_tunings AS
  SELECT day,
    count(*) AS submissions,
    count(DISTINCT coalesce(session_id, json_extract(data, '$.tuningRef'))) AS unique_presets,
    count(DISTINCT CASE WHEN completed = 1 THEN coalesce(session_id, json_extract(data, '$.tuningRef')) END) AS completed,
    count(DISTINCT CASE WHEN json_extract(data, '$.finishedEarly') = 1 THEN coalesce(session_id, json_extract(data, '$.tuningRef')) END) AS finished_early
  FROM tunings GROUP BY day;

CREATE VIEW daily_devices AS
  SELECT day,
    sum(iif(device='desktop', visits, 0)) AS desktop_visits,
    sum(iif(device='mobile', visits, 0)) AS mobile_visits,
    sum(iif(tab_audio=1, visits, 0)) AS tab_audio_visits,
    sum(iif(device='desktop', browsers, 0)) AS desktop_browsers,
    sum(iif(device='mobile', browsers, 0)) AS mobile_browsers,
    sum(iif(tab_audio=1, browsers, 0)) AS tab_audio_browsers
  FROM device_daily GROUP BY day;

CREATE VIEW daily_referrers AS
  SELECT day, host, visits, browsers
  FROM referrer_daily;

CREATE VIEW daily_errors AS
  SELECT day,
    sum(iif(event='err_tab_capture', actions, 0)) AS tab_capture,
    sum(iif(event='err_file_decode', actions, 0)) AS file_decode,
    sum(iif(event='err_measurement_fetch', actions, 0)) AS measurement_fetch,
    sum(iif(event='err_export_blocked', actions, 0)) AS export_blocked,
    sum(iif(event='err_audio_context', actions, 0)) AS audio_context
  FROM activity WHERE event GLOB 'err_*' GROUP BY day;

CREATE VIEW daily_features AS
  SELECT day,
    sum(iif(event='sweep_noise', browsers, 0)) AS sweep_noise,
    sum(iif(event='manual_filter', browsers, 0)) AS manual_filter,
    sum(iif(event='manual_loudness', browsers, 0)) AS manual_loudness,
    sum(iif(event='tab_loop', browsers, 0)) AS tab_loop,
    sum(iif(event='compare_blind', browsers, 0)) AS compare_blind,
    sum(iif(event='compare_match', browsers, 0)) AS compare_match,
    sum(iif(event='export_balanced', actions, 0)) AS export_balanced,
    sum(iif(event='export_compact', actions, 0)) AS export_compact,
    sum(iif(event='export_super_compact', actions, 0)) AS export_super_compact,
    sum(iif(event='export_precision', actions, 0)) AS export_precision,
    sum(iif(event='export_custom', actions, 0)) AS export_custom,
    sum(iif(event='export_editable', actions, 0)) AS export_editable,
    sum(iif(event='export_split', actions, 0)) AS export_split
  FROM activity WHERE event IN (
    'sweep_noise', 'manual_filter', 'manual_loudness', 'tab_loop',
    'compare_blind', 'compare_match',
    'export_balanced', 'export_compact', 'export_super_compact',
    'export_precision', 'export_custom', 'export_editable', 'export_split'
  ) GROUP BY day;
