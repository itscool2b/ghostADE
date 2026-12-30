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
  picture     TEXT,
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
