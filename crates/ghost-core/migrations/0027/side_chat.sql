-- A side chat id cannot address an ordinary chat session. Only its parent is a chat.
CREATE TABLE side_chats (
  chat_id       TEXT PRIMARY KEY,
  about_chat_id TEXT NOT NULL REFERENCES chats(id),
  created_at    INTEGER NOT NULL,
  updated_at    INTEGER NOT NULL DEFAULT 0,
  title         TEXT NOT NULL DEFAULT '',
  choice        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX side_chats_about ON side_chats(about_chat_id, updated_at DESC);
CREATE TABLE side_answers (
  side_chat_id TEXT NOT NULL REFERENCES side_chats(chat_id) ON DELETE CASCADE,
  prompt_id    TEXT NOT NULL PRIMARY KEY,
  agent_id     TEXT NOT NULL,
  question     TEXT NOT NULL,
  answer       TEXT NOT NULL
);
CREATE INDEX side_answers_chat ON side_answers(side_chat_id);
