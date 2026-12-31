-- Rules proposed from what a person keeps repeating.
--
-- Each time they had Ghost look, and up to when: the next look reads what came after. Ghost never
-- looks by itself, so there is a row only for what somebody pressed.
CREATE TABLE rule_looks (
  id         TEXT PRIMARY KEY,
  -- The project whose chats were read. NULL: every project's.
  project_id TEXT REFERENCES projects(id),
  read_to    INTEGER NOT NULL,
  -- How many of the person's messages there were, and how many of them went to an agent.
  messages   INTEGER NOT NULL,
  sent       INTEGER NOT NULL,
  chats      INTEGER NOT NULL,
  found      INTEGER NOT NULL,
  -- Whom Ghost asked, by name. NULL: too little was new to ask anybody.
  agent      TEXT,
  model      TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX rule_looks_project ON rule_looks(project_id, created_at);
-- What was proposed. One the person added stands in their instruction files and is not kept here;
-- one they said No to is, so that the same is not proposed again.
CREATE TABLE rule_proposals (
  id         TEXT PRIMARY KEY,
  rule       TEXT NOT NULL,
  -- As it was proposed: the person may change its words, and the same is still the same.
  proposed   TEXT NOT NULL,
  state      TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'refused')),
  chosen     INTEGER NOT NULL DEFAULT 0,
  -- The folder whose instruction files it goes into. NULL: the person's own, for every project.
  folder_id  TEXT REFERENCES project_folders(id),
  -- Why it wants a second look (ghost_protocol::rules::RuleWidens), and the line of the person's
  -- instructions that says the opposite.
  widens     TEXT,
  against    TEXT,
  position   INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX rule_proposals_folder ON rule_proposals(folder_id);
CREATE INDEX rule_proposals_state ON rule_proposals(state, created_at);
-- The messages a proposal comes from: where they are, never a copy of them, so that nothing of a
-- chat outlives it. message_id is a turn's id, or that of a message sent into a running turn.
CREATE TABLE rule_sources (
  proposal_id TEXT NOT NULL REFERENCES rule_proposals(id),
  message_id  TEXT NOT NULL,
  chat_id     TEXT NOT NULL REFERENCES chats(id),
  at          INTEGER NOT NULL,
  PRIMARY KEY (proposal_id, message_id)
);
CREATE INDEX rule_sources_chat ON rule_sources(chat_id);
-- Proposals that say the opposite of each other, each pair in both directions.
CREATE TABLE rule_opposites (
  proposal_id TEXT NOT NULL REFERENCES rule_proposals(id),
  other_id    TEXT NOT NULL REFERENCES rule_proposals(id),
  PRIMARY KEY (proposal_id, other_id)
);
CREATE INDEX rule_opposites_other ON rule_opposites(other_id);
