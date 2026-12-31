-- Position zero gives a chat an explicit primary-only scope even with no additions.
CREATE TABLE chat_repos (
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  folder_id TEXT NOT NULL REFERENCES project_folders(id),
  position INTEGER NOT NULL CHECK(position BETWEEN 0 AND 32),
  PRIMARY KEY(chat_id, folder_id),
  UNIQUE(chat_id, position)
);
CREATE TRIGGER chat_repos_deleted AFTER UPDATE OF deleted ON chats WHEN NEW.deleted=1
BEGIN
  DELETE FROM chat_repos WHERE chat_id=NEW.id;
END;
