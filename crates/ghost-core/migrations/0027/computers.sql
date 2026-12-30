-- Other computers running Ghost that this one can open: what the sidebar draws before they have
-- answered. `tag` is a hash of a computer's id at the relay. No secret is kept here: a computer's
-- page keeps its own key, in storage of its own (docs/remote-sessions.md, "From another computer").
CREATE TABLE computers (
  id       TEXT PRIMARY KEY,
  tag      TEXT NOT NULL UNIQUE,
  name     TEXT NOT NULL,
  position INTEGER NOT NULL,
  added_at INTEGER NOT NULL,
  seen_at  INTEGER
);
