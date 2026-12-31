-- Chats without a folder: each has a project of its own, made by Ghost, that no list shows.
ALTER TABLE projects ADD COLUMN loose INTEGER NOT NULL DEFAULT 0;
