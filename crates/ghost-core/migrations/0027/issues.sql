-- Issues (and pull requests) a chat was started from. The words in here are other people's.
CREATE TABLE chat_issues (
  chat_id    TEXT PRIMARY KEY REFERENCES chats(id),
  source     TEXT NOT NULL,
  key        TEXT NOT NULL,
  title      TEXT NOT NULL,
  url        TEXT NOT NULL,
  -- GitHub numbers a repository's pull requests and issues together: 1 when it is a pull request.
  pull       INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);
CREATE INDEX chat_issues_key ON chat_issues(source, key);
