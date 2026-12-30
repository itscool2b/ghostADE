-- Chats set aside until later. Without a time: until the agent is done or needs the person.
CREATE TABLE chat_snoozes (
  chat_id TEXT PRIMARY KEY REFERENCES chats(id),
  set_at  INTEGER NOT NULL,
  until   INTEGER
);
CREATE INDEX chat_snoozes_due ON chat_snoozes(until);
