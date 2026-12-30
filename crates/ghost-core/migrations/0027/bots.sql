-- Bots: what each link did, kept on this computer only.
-- A line per thing a link did or tried to, in Ghost's own words: never what a message said, a key
-- or an address. The same thing again soon after adds to its line.
CREATE TABLE bot_acts (
  id      INTEGER PRIMARY KEY,
  bot     TEXT NOT NULL,
  at      INTEGER NOT NULL,
  tool    TEXT NOT NULL,
  what    TEXT NOT NULL,
  chat_id TEXT,
  ok      INTEGER NOT NULL,
  detail  TEXT,
  times   INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX bot_acts_bot ON bot_acts(bot, id);
CREATE INDEX bot_acts_at ON bot_acts(at);
-- The numbers a link's calls carried, each with its first answer: asked twice is done once.
CREATE TABLE bot_once (
  bot     TEXT NOT NULL,
  number  TEXT NOT NULL,
  asks    TEXT NOT NULL,
  at      INTEGER NOT NULL,
  answer  TEXT,
  error   INTEGER NOT NULL DEFAULT 0,
  chat_id TEXT,
  PRIMARY KEY (bot, number)
);
CREATE INDEX bot_once_at ON bot_once(at);
-- The chats a link is answerable for: it made them, or let them do more without asking.
CREATE TABLE bot_chats (
  bot     TEXT NOT NULL,
  chat_id TEXT NOT NULL REFERENCES chats(id),
  at      INTEGER NOT NULL,
  PRIMARY KEY (bot, chat_id)
);
CREATE INDEX bot_chats_chat ON bot_chats(chat_id);
-- The link a waiting message came from, as JSON. A message without one is not a bot's.
ALTER TABLE queued_prompts ADD COLUMN sender TEXT;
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
