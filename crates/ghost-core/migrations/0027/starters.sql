-- Prompt templates stay in the profile. A project scope never writes in the working tree.
CREATE TABLE saved_prompts (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    body TEXT NOT NULL,
    agent_id TEXT,
    choices TEXT NOT NULL,
    uses INTEGER NOT NULL DEFAULT 0,
    last_used INTEGER,
    updated_at INTEGER NOT NULL
);
CREATE INDEX saved_prompts_project ON saved_prompts(project_id);
