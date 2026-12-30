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
