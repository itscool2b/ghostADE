-- Chats brought in from the agents' own records (docs/chat-import.md), each with the session it was
-- read from. A row goes with its chat.
CREATE TABLE chat_imports (
    agent TEXT NOT NULL,
    session TEXT NOT NULL,
    chat_id TEXT NOT NULL REFERENCES chats (id),
    -- One press of "Bring in": what is taken back together.
    visit TEXT NOT NULL,
    -- When it came in. Automatic archiving counts from here, not from the chat's own old dates.
    brought_at INTEGER NOT NULL,
    -- The turns it came with: a chat that has more was gone on with.
    turns INTEGER NOT NULL,
    -- Its session's row in agent_sessions. While that is the chat's newest, Chat never went on.
    agent_session_id TEXT NOT NULL,
    PRIMARY KEY (agent, session)
);
CREATE UNIQUE INDEX chat_imports_chat_id ON chat_imports (chat_id);
CREATE INDEX chat_imports_visit ON chat_imports (visit);

-- The agents' sessions of chats the person deleted in Ghost. The agents still have their files, so
-- without this they would be offered again.
CREATE TABLE deleted_sessions (session TEXT PRIMARY KEY) WITHOUT ROWID;
