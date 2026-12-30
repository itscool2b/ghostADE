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
-- What a check's command runs, as the person knows it: the text of the script it names, the lines
-- of its Makefile target, the script file it starts. From when they added the check, and each
-- change of it they allowed since. Ghost starts a check whose text is not among these for nobody.
CREATE TABLE check_known (
  check_id TEXT NOT NULL REFERENCES project_checks(id) ON DELETE CASCADE,
  sum      TEXT NOT NULL,
  parts    TEXT NOT NULL,
  known_at INTEGER NOT NULL,
  PRIMARY KEY (check_id, sum)
);
-- How often a project's failures go back to the agent by themselves. None: the person is told.
CREATE TABLE project_check_rules (
  project_id TEXT PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  send_back  INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
-- One run of a project's checks: after a turn of a chat, or from the project's page (no chat).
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
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER
);
CREATE INDEX check_runs_chat ON check_runs(chat_id, started_at);
CREATE INDEX check_runs_project ON check_runs(project_id, started_at);
-- What each check of a run said, with its words as they were then. sum: of the texts its command ran
-- (check_known); changed: how they differ from the ones the person knows, when it was not started.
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
  sum           TEXT,
  changed       TEXT,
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
