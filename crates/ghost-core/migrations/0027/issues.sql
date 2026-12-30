-- Issues a chat was started from.
CREATE TABLE chat_issues (
  chat_id    TEXT PRIMARY KEY REFERENCES chats(id),
  source     TEXT NOT NULL,
  key        TEXT NOT NULL,
  title      TEXT NOT NULL,
  url        TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX chat_issues_key ON chat_issues(source, key);
