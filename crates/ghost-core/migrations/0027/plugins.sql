-- Extensions: small programs a person added (docs/extensions.md). What a stranger's file says was
-- checked before it came here and is kept as JSON of Ghost's own types.
CREATE TABLE extensions (
  id           TEXT PRIMARY KEY,
  -- Where its files came from: a folder, or a repository with the commit they were taken at.
  source       TEXT NOT NULL,
  -- Names exactly the files the person said yes to, and the folder Ghost keeps them in.
  digest       TEXT NOT NULL,
  manifest     TEXT NOT NULL,
  -- Every file with its hash, compared before each start.
  files        TEXT NOT NULL,
  -- What the person gave it: never more than the manifest asks for.
  given        TEXT NOT NULL,
  enabled      INTEGER NOT NULL DEFAULT 0,
  -- Why Ghost switched it off by itself.
  stopped      TEXT,
  added_at     INTEGER NOT NULL,
  updated_at   INTEGER NOT NULL,
  last_used_at INTEGER,
  -- When its schedule last started it.
  scheduled_at INTEGER
);
-- What its programs did: the newest hundred starts of each.
CREATE TABLE extension_runs (
  id           TEXT PRIMARY KEY,
  extension_id TEXT NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
  -- The title of the command the person pressed, or the word of the event that started it.
  command      TEXT,
  event        TEXT,
  chat_id      TEXT REFERENCES chats(id),
  started_at   INTEGER NOT NULL,
  took         INTEGER,
  outcome      TEXT NOT NULL,
  exit_code    INTEGER,
  output       TEXT NOT NULL DEFAULT '',
  errors       TEXT NOT NULL DEFAULT ''
);
CREATE INDEX extension_runs_newest ON extension_runs(extension_id, started_at);
CREATE INDEX extension_runs_chat ON extension_runs(chat_id);
-- What it printed for a chat, until the person takes it away or it prints again.
CREATE TABLE extension_cards (
  chat_id      TEXT NOT NULL REFERENCES chats(id),
  extension_id TEXT NOT NULL REFERENCES extensions(id) ON DELETE CASCADE,
  markdown     TEXT NOT NULL,
  cut          INTEGER NOT NULL DEFAULT 0,
  created_at   INTEGER NOT NULL,
  PRIMARY KEY (chat_id, extension_id)
);
CREATE INDEX extension_cards_extension ON extension_cards(extension_id);
