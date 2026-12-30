-- Bots: what each link did, kept on this computer only.
-- What a link should hear of, written before anything is sent and kept until its bot has it
-- (docs/remote-sessions.md, "What a bot hears by itself"). mark: which event it is, so one event is
-- one signal however many places see it. seq: the row of the chat's history that settled it.
-- counts: for one that stands for many. next_at: when it is sent; none: it waits to be read. The
-- numbers never come back, because whoever reads what is new says the last one they had.
CREATE TABLE bot_signals (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  bot      TEXT NOT NULL,
  mark     TEXT NOT NULL,
  event    TEXT NOT NULL,
  at       INTEGER NOT NULL,
  chat_id  TEXT,
  seq      INTEGER,
  title    TEXT NOT NULL,
  words    TEXT NOT NULL,
  line     TEXT NOT NULL,
  counts   TEXT,
  tries    INTEGER NOT NULL DEFAULT 0,
  next_at  INTEGER,
  taken_at INTEGER,
  taken_by TEXT,
  UNIQUE (bot, mark)
);
CREATE INDEX bot_signals_waiting ON bot_signals(bot, id) WHERE taken_at IS NULL;
CREATE INDEX bot_signals_chat ON bot_signals(chat_id);
-- Up to which row of a chat's history a link knows how the chat stands. seen_at: the chat's own
-- last change when it was looked at.
CREATE TABLE bot_knows (
  bot     TEXT NOT NULL,
  chat_id TEXT NOT NULL REFERENCES chats(id),
  seq     INTEGER NOT NULL,
  seen_at INTEGER NOT NULL,
  PRIMARY KEY (bot, chat_id)
);
CREATE INDEX bot_knows_chat ON bot_knows(chat_id);
