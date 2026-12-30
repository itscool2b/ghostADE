-- Side chats: they belong to a chat and can change nothing.
CREATE TABLE side_chats (
  chat_id       TEXT PRIMARY KEY REFERENCES chats(id),
  about_chat_id TEXT NOT NULL REFERENCES chats(id),
  created_at    INTEGER NOT NULL
);
CREATE INDEX side_chats_about ON side_chats(about_chat_id, created_at);
