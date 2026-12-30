-- Side chats: they belong to a chat and can change nothing. `choice` is who answers and how
-- (`SideChoice` as JSON, docs/side-chat.md).
CREATE TABLE side_chats (
  chat_id       TEXT PRIMARY KEY REFERENCES chats(id),
  about_chat_id TEXT NOT NULL REFERENCES chats(id),
  created_at    INTEGER NOT NULL,
  choice        TEXT NOT NULL DEFAULT ''
);
CREATE INDEX side_chats_about ON side_chats(about_chat_id, created_at);
