-- A project's own checks, their results, and work that goes on by itself.
-- A check is a command the person added for one folder, on one computer (docs/checks.md). It is
-- its folder's, so it goes with the folder to another project. Only the person's window writes here.
CREATE TABLE project_checks (
  id            TEXT PRIMARY KEY,
  folder_id     TEXT NOT NULL REFERENCES project_folders(id) ON DELETE CASCADE,
  device_id     TEXT NOT NULL,
  name          TEXT NOT NULL,
  command       TEXT NOT NULL,
  limit_minutes INTEGER NOT NULL,
  automatic     INTEGER NOT NULL,
  position      INTEGER NOT NULL,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL
);
CREATE INDEX project_checks_folder ON project_checks(folder_id, position);
-- How the files that can decide what a check runs stood where a turn began, or where the person last
-- allowed a change of them: the commit, and the hashes of those that were changed by then. None:
-- nobody can say. since: the turn that found them so. turn_id: the last turn that began in the
-- folder, until what it left was looked at and none of them was another. Only the folder's path
-- names it: a chat's worktree is a folder of its own.
CREATE TABLE check_files (
  folder  TEXT PRIMARY KEY,
  known   TEXT,
  since   TEXT,
  turn_id TEXT
);
-- How often a project's failures go back to the agent by themselves. None: the person is told.
CREATE TABLE project_check_rules (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  send_back  INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- One run of a project's checks: after a turn of a chat, or from the project's page (no chat).
-- changed: the files that can decide what they run and were others than the person knows, so the
-- checks did not start; sum: the hash of what these files were then, which is what a press allows.
CREATE TABLE check_runs (
  id          TEXT PRIMARY KEY,
  project_id  TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  chat_id     TEXT REFERENCES chats(id) ON DELETE CASCADE,
  turn_id     TEXT,
  folder      TEXT NOT NULL,
  cause       TEXT NOT NULL,
  state       TEXT NOT NULL,
  reason      TEXT,
  note        TEXT,
  tries       INTEGER NOT NULL DEFAULT 0,
  most        INTEGER NOT NULL DEFAULT 0,
  alone       INTEGER NOT NULL DEFAULT 0,
  sent_prompt TEXT,
  needs       INTEGER NOT NULL DEFAULT 0,
  sum         TEXT,
  changed     TEXT,
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER
);
CREATE INDEX check_runs_chat ON check_runs(chat_id, started_at);
CREATE INDEX check_runs_project ON check_runs(project_id, started_at);
-- What each check of a run said, with its words as they were then.
CREATE TABLE check_results (
  run_id        TEXT NOT NULL REFERENCES check_runs(id) ON DELETE CASCADE,
  position      INTEGER NOT NULL,
  check_id      TEXT NOT NULL,
  name          TEXT NOT NULL,
  command       TEXT NOT NULL,
  limit_minutes INTEGER NOT NULL,
  state         TEXT NOT NULL,
  exit_code     INTEGER,
  terminal_id   TEXT,
  output        TEXT NOT NULL DEFAULT '',
  started_at    INTEGER,
  ended_at      INTEGER,
  PRIMARY KEY (run_id, position)
);
CREATE INDEX check_results_check ON check_results(check_id, started_at);
-- What the project's page looked like after a run, as a small JPEG. A chat keeps its newest few.
-- The picture is the last column: a list reads its size and never the picture.
CREATE TABLE check_pictures (
  run_id TEXT PRIMARY KEY REFERENCES check_runs(id) ON DELETE CASCADE,
  width  INTEGER NOT NULL,
  height INTEGER NOT NULL,
  jpeg   BLOB NOT NULL
);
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
