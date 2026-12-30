-- Chats set aside until later. Without a time: until the agent is done or needs the person.
CREATE TABLE chat_snoozes (
  chat_id TEXT PRIMARY KEY REFERENCES chats(id),
  set_at  INTEGER NOT NULL,
  until   INTEGER,
  -- The last turn that was over when it was set aside. Once one after it is over too, the agent is
  -- done, also when Ghost was cut off in the middle of that turn.
  after_turn INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX chat_snoozes_due ON chat_snoozes(until);
