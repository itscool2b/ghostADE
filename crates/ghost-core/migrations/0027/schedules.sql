-- Work that starts by itself at a time (docs/automations.md). It stays on this computer.
--
-- A schedule is due every `every_minutes`, or at `at_minute` of the day by this computer's own
-- clock on `at_days` (one bit a day, Monday the lowest). It is next due after `counted_from`, on a
-- day after `done_day` (counted in days since 1970). Without a project: chats without a folder.
-- `chat_id` is the chat that goes on when `same_chat`, and `chat_set` what was last set on it.
-- `failures` counts runs in a row that failed.
CREATE TABLE schedules (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  message       TEXT NOT NULL,
  project_id    TEXT REFERENCES projects(id),
  folder_id     TEXT REFERENCES project_folders(id),
  agent         TEXT NOT NULL,
  model         TEXT,
  effort        TEXT,
  access        TEXT NOT NULL CHECK (access IN ('ask', 'auto_edit', 'full_auto')),
  every_minutes INTEGER,
  at_minute     INTEGER,
  at_days       INTEGER,
  same_chat     INTEGER NOT NULL DEFAULT 0,
  worktree      INTEGER NOT NULL DEFAULT 0,
  enabled       INTEGER NOT NULL DEFAULT 1,
  counted_from  INTEGER NOT NULL,
  done_day      INTEGER,
  failures      INTEGER NOT NULL DEFAULT 0,
  chat_id       TEXT REFERENCES chats(id),
  chat_set      TEXT,
  skipped_at    INTEGER,
  skipped_why   TEXT CHECK (skipped_why IN ('missed', 'busy')),
  stopped_at    INTEGER,
  stopped_why   TEXT CHECK (stopped_why IN ('failed', 'project', 'agent')),
  stopped_text  TEXT,
  stopped_seen  INTEGER NOT NULL DEFAULT 1,
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL,
  CHECK ((every_minutes IS NULL) = (at_minute IS NOT NULL)),
  CHECK ((at_minute IS NULL) = (at_days IS NULL))
);
CREATE INDEX schedules_project ON schedules(project_id);
CREATE INDEX schedules_folder ON schedules(folder_id);
CREATE INDEX schedules_chat ON schedules(chat_id);
-- One start of a schedule. 'starting': its chat is being made; 'open': the chat has the message.
CREATE TABLE schedule_runs (
  id          TEXT PRIMARY KEY,
  schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
  due_at      INTEGER NOT NULL,
  by_hand     INTEGER NOT NULL DEFAULT 0,
  started_at  INTEGER NOT NULL,
  ended_at    INTEGER,
  chat_id     TEXT REFERENCES chats(id),
  prompt_id   TEXT,
  state       TEXT NOT NULL CHECK (state IN ('starting', 'open', 'done', 'failed', 'stopped')),
  error       TEXT,
  CHECK ((ended_at IS NULL) = (state IN ('starting', 'open')))
);
CREATE INDEX schedule_runs_schedule ON schedule_runs(schedule_id, started_at);
CREATE INDEX schedule_runs_chat ON schedule_runs(chat_id);
-- Never two runs of one schedule at a time.
CREATE UNIQUE INDEX schedule_runs_unfinished ON schedule_runs(schedule_id) WHERE ended_at IS NULL;
