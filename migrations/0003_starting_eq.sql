-- One start per starting sound used for listening or tuning in a page load.
-- For unique browser estimates use the same event names in activity_totals.
CREATE VIEW daily_starts AS
  SELECT day,
    sum(iif(event='start_any', actions, 0)) AS starts,
    sum(iif(event='start_preset', actions, 0)) AS with_preset,
    sum(iif(event='start_none', actions, 0)) AS no_eq,
    sum(iif(event='start_diamond', actions, 0)) AS diamond,
    sum(iif(event='start_imported', actions, 0)) AS imported,
    sum(iif(event='start_autoeq', actions, 0)) AS autoeq,
    sum(iif(event='start_saved', actions, 0)) AS saved
  FROM activity WHERE event GLOB 'start_*' GROUP BY day;
