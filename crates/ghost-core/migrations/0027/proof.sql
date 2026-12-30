-- A project's own checks, their results, and work that goes on by itself.
-- Chats a usage limit stopped that go on by themselves: when, whether the person or the setting said
-- so, and how often in a row that got nowhere.
CREATE TABLE chat_goes_on (
  chat_id TEXT PRIMARY KEY REFERENCES chats(id),
  at      INTEGER NOT NULL,
  set_at  INTEGER NOT NULL,
  set_by  TEXT NOT NULL,
  tries   INTEGER NOT NULL
);
-- Chats that keep working on their pull request until it is green: which one, the only branch Ghost
-- may push to for it, and how far it got.
CREATE TABLE chat_until_green (
  chat_id         TEXT PRIMARY KEY REFERENCES chats(id),
  repository      TEXT NOT NULL,
  number          INTEGER NOT NULL,
  head_repository TEXT NOT NULL,
  branch          TEXT NOT NULL,
  local_branch    TEXT NOT NULL,
  base            TEXT NOT NULL,
  head            TEXT NOT NULL,
  state           TEXT NOT NULL,
  tries           INTEGER NOT NULL,
  failure         TEXT,
  answered        TEXT NOT NULL,
  handed          TEXT NOT NULL,
  handed_at       INTEGER NOT NULL,
  clean           INTEGER NOT NULL,
  finished        INTEGER NOT NULL,
  says            TEXT,
  set_at          INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);
