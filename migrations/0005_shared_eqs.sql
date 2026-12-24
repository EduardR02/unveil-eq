-- Published EQs. owner and browser are SHA-256 hashes of a random cookie value.
CREATE TABLE shared_eqs (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  model TEXT NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT NOT NULL,
  author TEXT NOT NULL,
  published INTEGER NOT NULL, -- ms
  data TEXT NOT NULL,
  graph TEXT NOT NULL,
  bands TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  UNIQUE (owner, model),
  UNIQUE (model, name_key)
) WITHOUT ROWID;

CREATE TABLE shared_listeners (
  eq_id TEXT NOT NULL,
  browser TEXT NOT NULL,
  liked INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (eq_id, browser)
) WITHOUT ROWID;

CREATE TABLE shared_reports (
  eq_id TEXT NOT NULL,
  browser TEXT NOT NULL,
  PRIMARY KEY (eq_id, browser)
) WITHOUT ROWID;
