-- Published EQs. owner and browser are SHA-256 hashes of a random cookie value.
CREATE TABLE shared_eqs (
  id TEXT NOT NULL PRIMARY KEY,
  owner TEXT NOT NULL,
  model TEXT NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT, -- NULL while hidden, so someone else can use the name
  author TEXT NOT NULL,
  published INTEGER NOT NULL, -- ms, when the curve last changed
  -- Kept by the triggers below, so lists never count listeners.
  heard INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  score REAL AS (likes / (heard + 8.0)) STORED,
  -- 0 visible, 1 hidden by reports, 2 approved. Reports never hide an approved one.
  -- To bring one back: UPDATE shared_eqs SET hidden = 2 WHERE id = '...'
  hidden INTEGER NOT NULL DEFAULT 0,
  graph TEXT NOT NULL,
  data TEXT NOT NULL, -- Several kB, so it comes last and the table keeps its rowid.
  UNIQUE (owner, model),
  UNIQUE (model, name_key)
);

-- The best and the least heard, for one model and for all of them.
CREATE INDEX shared_eqs_model_best ON shared_eqs (model, score DESC, published DESC, id) WHERE hidden <> 1;
CREATE INDEX shared_eqs_best ON shared_eqs (score DESC, published DESC, id) WHERE hidden <> 1;
CREATE INDEX shared_eqs_model_new ON shared_eqs (model, id) WHERE hidden <> 1 AND heard < 10;
CREATE INDEX shared_eqs_new ON shared_eqs (id) WHERE hidden <> 1 AND heard < 10;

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

-- Visible EQs per model. The empty model is the total.
CREATE TABLE shared_counts (
  model TEXT PRIMARY KEY,
  eqs INTEGER NOT NULL
) WITHOUT ROWID;

-- Signs the cookies, so a script can't make up browsers.
CREATE TABLE shared_key (key TEXT NOT NULL);
INSERT INTO shared_key VALUES (lower(hex(randomblob(32))));

CREATE TRIGGER shared_heard AFTER INSERT ON shared_listeners BEGIN
  UPDATE shared_eqs SET heard = heard + 1, likes = likes + NEW.liked WHERE id = NEW.eq_id;
END;

CREATE TRIGGER shared_liked AFTER UPDATE OF liked ON shared_listeners WHEN NEW.liked <> OLD.liked BEGIN
  UPDATE shared_eqs SET likes = likes + NEW.liked - OLD.liked WHERE id = NEW.eq_id;
END;

CREATE TRIGGER shared_added AFTER INSERT ON shared_eqs WHEN NEW.hidden <> 1 BEGIN
  INSERT INTO shared_counts VALUES ('', 1), (NEW.model, 1) ON CONFLICT (model) DO UPDATE SET eqs = eqs + 1;
END;

CREATE TRIGGER shared_removed AFTER DELETE ON shared_eqs WHEN OLD.hidden <> 1 BEGIN
  UPDATE shared_counts SET eqs = eqs - 1 WHERE model IN ('', OLD.model);
END;

CREATE TRIGGER shared_shown AFTER UPDATE OF hidden ON shared_eqs WHEN (NEW.hidden = 1) <> (OLD.hidden = 1) BEGIN
  UPDATE shared_counts SET eqs = eqs + iif(NEW.hidden = 1, -1, 1) WHERE model IN ('', NEW.model);
END;
