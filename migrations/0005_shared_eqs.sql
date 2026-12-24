-- Published EQs. owner and browser are SHA-256 hashes of a random cookie value.
CREATE TABLE shared_eqs (
  id TEXT NOT NULL PRIMARY KEY,
  owner TEXT NOT NULL,
  model TEXT NOT NULL,
  name TEXT NOT NULL,
  name_key TEXT, -- NULL while hidden, so someone else can use the name
  author TEXT NOT NULL,
  published INTEGER NOT NULL, -- ms, when the curve last changed
  measured INTEGER NOT NULL, -- 1 if we have a measurement to adjust it to other headphones
  -- Kept by the triggers below, so lists never count listeners.
  heard INTEGER NOT NULL DEFAULT 0,
  likes INTEGER NOT NULL DEFAULT 0,
  score REAL NOT NULL DEFAULT 0, -- likes / (heard + 8)
  fresh INTEGER NOT NULL DEFAULT 1, -- 1 until 10 browsers have heard it
  -- 0 visible, 1 hidden by reports, 2 approved. Reports never hide an approved one.
  -- To bring one back: UPDATE shared_eqs SET hidden = 2 WHERE id = '...'
  hidden INTEGER NOT NULL DEFAULT 0,
  graph TEXT NOT NULL,
  data TEXT NOT NULL, -- Several kB, so it comes last and the table keeps its rowid.
  UNIQUE (owner, model),
  UNIQUE (model, name_key)
);

-- The best and the least heard, for one model and for everyone else's, and the newest for one model.
CREATE INDEX shared_eqs_model_best ON shared_eqs (model, score DESC, published DESC, id DESC) WHERE hidden <> 1;
CREATE INDEX shared_eqs_best ON shared_eqs (score DESC, published DESC, id DESC) WHERE hidden <> 1 AND measured;
CREATE INDEX shared_eqs_model_fresh ON shared_eqs (model, id) WHERE hidden <> 1 AND fresh;
CREATE INDEX shared_eqs_fresh ON shared_eqs (id) WHERE hidden <> 1 AND measured AND fresh;
CREATE INDEX shared_eqs_model_new ON shared_eqs (model, published DESC, id DESC) WHERE hidden <> 1;

-- Each name from each of its words on, without spaces, so a search doesn't read every EQ.
CREATE TABLE shared_words (
  eq_id TEXT NOT NULL,
  start TEXT NOT NULL,
  PRIMARY KEY (eq_id, start)
) WITHOUT ROWID;
CREATE INDEX shared_words_start ON shared_words (start, eq_id);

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

-- Every index with a changed column costs another written row, so only touch them when something moves.
CREATE TRIGGER shared_ranked AFTER UPDATE OF heard, likes ON shared_eqs
WHEN NEW.score <> round(NEW.likes / (NEW.heard + 8.0), 2) OR NEW.fresh <> (NEW.heard < 10) BEGIN
  UPDATE shared_eqs SET score = round(NEW.likes / (NEW.heard + 8.0), 2), fresh = NEW.heard < 10 WHERE id = NEW.id;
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
