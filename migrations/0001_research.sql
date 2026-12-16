-- Traffic and contributions deliberately have no join key. No per-visit rows.
CREATE TABLE traffic (
  day TEXT NOT NULL DEFAULT (date('now')),
  country TEXT NOT NULL,
  browsers INTEGER NOT NULL,
  visits INTEGER NOT NULL,
  views INTEGER NOT NULL,
  seconds INTEGER NOT NULL,
  sweep INTEGER NOT NULL,
  balance INTEGER NOT NULL,
  fine_tune INTEGER NOT NULL,
  compare INTEGER NOT NULL,
  export INTEGER NOT NULL,
  PRIMARY KEY (day, country)
) WITHOUT ROWID;

CREATE VIEW daily AS
  SELECT day, sum(browsers) AS browsers, sum(visits) AS visits, sum(views) AS views,
    round(sum(seconds) / 60.0 / nullif(sum(visits), 0), 1) AS minutes_per_visit,
    sum(sweep) AS sweep, sum(balance) AS balance, sum(fine_tune) AS fine_tune,
    sum(compare) AS compare, sum(export) AS export
  FROM traffic GROUP BY day;

CREATE TABLE tunings (
  day TEXT NOT NULL DEFAULT (date('now')),
  data TEXT NOT NULL CHECK (json_valid(data)),
  model INTEGER AS (json_extract(data, '$.model')),
  target TEXT AS (json_extract(data, '$.target')),
  passes INTEGER AS (json_extract(data, '$.pass')),
  marks INTEGER AS (json_array_length(data, '$.marks')),
  completed INTEGER AS (json_extract(data, '$.balanceComplete')),
  fine_tunes INTEGER NOT NULL,
  ties INTEGER NOT NULL
);

CREATE UNIQUE INDEX tunings_ref ON tunings (json_extract(data, '$.tuningRef'));

-- Site-wide counts only. No listener, visit, tuning or country key.
CREATE TABLE music_usage (
  day TEXT NOT NULL DEFAULT (date('now')),
  event TEXT NOT NULL,
  total INTEGER NOT NULL,
  PRIMARY KEY (day, event)
) WITHOUT ROWID;

-- The optional reference identifies one tuning, never a listener or visit.
CREATE TABLE feedback (
  day TEXT NOT NULL DEFAULT (date('now')),
  tuning_ref TEXT UNIQUE,
  stock TEXT,
  previous_eq TEXT,
  comment TEXT NOT NULL
);
