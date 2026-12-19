-- Each row is a global counter, never a visit, a preset, or a person.
-- 'browsers' counts first occurrences per UTC day. Only 'firsts' is
-- additive across days for estimating distinct browsers since rollout.
CREATE TABLE activity (
  day TEXT NOT NULL DEFAULT (date('now')),
  event TEXT NOT NULL,
  actions INTEGER NOT NULL,
  browsers INTEGER NOT NULL,
  firsts INTEGER NOT NULL,
  PRIMARY KEY (day, event)
) WITHOUT ROWID;

CREATE VIEW activity_totals AS
  SELECT event, sum(actions) AS actions, sum(browsers) AS browser_days,
         sum(firsts) AS distinct_browsers
  FROM activity GROUP BY event;

-- Reach metrics are independent; only funnel_* requires the preceding
-- milestones in order. Daily reach columns must not be summed as uniques.
CREATE VIEW daily_activity AS
  SELECT day,
    sum(iif(event='open', browsers, 0)) AS active_browsers,
    sum(iif(event='open', firsts, 0)) AS first_seen,
    sum(iif(event='open', browsers-firsts, 0)) AS returning_browsers,
    sum(iif(event='see_sweep', browsers, 0)) AS opened_sweep,
    sum(iif(event='sweep_listen', browsers, 0)) AS listened_sweep,
    sum(iif(event='sweep_mark', browsers, 0)) AS saved_mark,
    sum(iif(event='sweep_end', browsers, 0)) AS reached_sweep_end,
    sum(iif(event='balance_choice', browsers, 0)) AS made_choice,
    sum(iif(event='balance_finish', browsers, 0)) AS finished_balance,
    sum(iif(event='fine_adjust', browsers, 0)) AS fine_adjusted,
    sum(iif(event='review_save', browsers, 0)) AS saved_review,
    sum(iif(event='compare_heard', browsers, 0)) AS heard_comparison,
    sum(iif(event='see_export', browsers, 0)) AS opened_export,
    sum(iif(event='export_any', browsers, 0)) AS exported_any,
    sum(iif(event='export_full', browsers, 0)) AS exported_full,
    sum(iif(event='full_copy', actions, 0)) AS full_copies,
    sum(iif(event='full_download', actions, 0)) AS full_downloads
  FROM activity GROUP BY day;
