-- Chats brought in from the agents' own histories (docs/chat-import.md), each with the session it
-- was read from. A row outlives its chat, so a chat the person deleted is not offered again; taking
-- a visit back removes the row with the chat, so it is.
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
    PRIMARY KEY (agent, session)
);
CREATE UNIQUE INDEX chat_imports_chat_id ON chat_imports (chat_id);
CREATE INDEX chat_imports_visit ON chat_imports (visit);
