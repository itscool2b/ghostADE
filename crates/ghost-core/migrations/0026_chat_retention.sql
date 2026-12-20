-- NULL includes every pre-existing archive and every manually archived chat.
ALTER TABLE chats ADD COLUMN auto_archived_at INTEGER;
CREATE INDEX chats_retention ON chats(archived,updated_at,id) WHERE deleted=0 AND pinned=0;
CREATE INDEX composer_by_hash ON composer_attachments(sha256,chat_id);
-- NULL is a legacy file. Only these require scanning old tool output before removal.
ALTER TABLE attachments ADD COLUMN tool_blob INTEGER;
-- File removal takes place only after commit, on the same serial writer as imports.
CREATE TABLE pending_attachment_cleanup (sha256 TEXT PRIMARY KEY);
