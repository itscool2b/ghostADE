-- Several agents on one task. A closed group is kept only for Undo.
CREATE TABLE chat_groups (
  chat_id    TEXT PRIMARY KEY REFERENCES chats(id),
  group_id   TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  closed INTEGER NOT NULL DEFAULT 0 CHECK(closed IN (0,1))
);
CREATE INDEX chat_groups_group ON chat_groups(group_id);

-- Archiving an ordinary member leaves the others together only while there are at least two.
CREATE TRIGGER chat_groups_departure AFTER UPDATE OF deleted, archived ON chats
WHEN NEW.deleted=1 OR NEW.archived=1
BEGIN
  DELETE FROM chat_groups WHERE group_id IN (
    SELECT group_id FROM chat_groups AS leaving WHERE leaving.chat_id=NEW.id
      AND (leaving.closed=0 OR NEW.deleted=1)
      AND (SELECT COUNT(*) FROM chat_groups WHERE group_id=leaving.group_id)<=2
  );
  DELETE FROM chat_groups WHERE chat_id=NEW.id AND (closed=0 OR NEW.deleted=1);
END;
