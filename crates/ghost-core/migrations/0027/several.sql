-- Several agents on one task, and several repositories in one chat.
CREATE TABLE chat_groups (
  chat_id    TEXT PRIMARY KEY REFERENCES chats(id),
  group_id   TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX chat_groups_group ON chat_groups(group_id);
