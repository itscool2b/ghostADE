# Desktop customization

Customize is available below Search and New chat. It is a shortcut into Settings, which holds Customize, Instructions and Project memory beside Agents and the app's own pages (owner's plan, 4 November 2026: one screen with search). Opening Settings keeps the current chat and its draft mounted. A page keeps its unsaved editors while other pages are visited, until Settings closes. Chat-specific Instructions opens on that chat's own folder or worktree.

The project header's plus opens the existing new-chat flow with that project selected. A sole usable folder is preselected; otherwise Ghost uses the most recently used valid folder within that project. A worktree Ghost made is never prefilled or offered: Rust marks it on its project folder (`worktree_of`), and a recent chat in one prefills the folder it was made from, within the same project, without waiting for the retained-worktree list. A folder picked with Choose folder that is already a project folder, however the pick spells it (a link, `..`, letter case where the file system ignores it; Rust compares canonical folders through `workspace_folder_matches`), is used as that folder: the draft's project's when it has it, otherwise the one whose chat there was active last, and New chat names that project when it is not the draft's. A folder belongs to several projects only through a deliberate Add folder or Move. A picked managed worktree is refused with its source named. Missing mappings remain unresolved. Delayed discovery never replaces a deliberate folder choice, and canceling the folder picker retains the prefill. The project agent preference takes priority over the profile preference, and detection never replaces a deliberate agent selection. Folder and worktree review, setup commands, busy-folder warnings and creation safeguards still apply. A folder counts as busy only while a chat's agent works there (starting, running a turn or background work, open in a terminal) or waits for an answer; one that just started or finished a turn counts for 15 seconds, since it is likely to get the next message, and an idle one does not count at all. The busy-folder notice lists those chats with their projects and offers Stop these chats, which stops them and checks the folder again; Start another chat in this folder still overrides it.

## Browser split

With the browser beside a chat, drag the divider or focus it and use Left and Right. Shift makes
smaller adjustments. Home and End choose the browser's smallest and largest widths. Enter or a
double-click restores an even split. Escape during a drag cancels it. The saved split applies
when the browser opens again. Full view and narrow windows use the whole work area.

## Chat history

Use **Settings > Chats > Chat history** to set two independent delays. Ghost moves chats to
Archived after 10 inactive days by default. Auto-delete starts off. If you choose 30 days, the
clock starts when Ghost automatically archives the chat. Enabling deletion or shortening its
delay can affect existing automatic archives. The confirmation explains this before saving.

- Chats archived by hand, including those archived before the feature was installed, stay saved.
  Find **Archived chats** in the sidebar. Restore or pin a chat to keep it. An automatic archive
  shows its earliest deletion date when deletion is on.
- To remove a saved chat yourself, close it on all devices and use its menu in Archived chats.
  Choose **Delete chat** and confirm. Ghost checks the reviewed chat again before committing.
- The desktop checks shortly after the chat screen opens, then hourly while active. Open views,
  pins, drafts, running sessions, queued work and dependent chats keep their history. A removed
  project or folder keeps its chats for restoration.
- This applies to the active profile. Deleted transcripts leave search and free database pages
  for reuse. Ghost reclaims unshared uploads after committing the deletion. It leaves project files,
  worktrees, project memory, existing backups and agents' own history alone.

## Session controls

The composer separates access and workflow controls from the agent pill and the model and effort picker. Model and effort choices come from the live connection. Switching agents is one step from the agent pill (below); the reviewed continuation dialog stays for the rest (a fork, an edit, a fresh session, continuing here). A native control's requested, effective and pending values are distinct; a saved option that disappears does not silently grant broader access.

Codex sends a proposal at the end of a planning turn. Ghost shows the final version in the plan card, where you can edit it, request changes or accept it. Accepting starts implementation in the same thread with the existing access level. Sending a note continues planning. Declining without a note stops there. If you pick another agent to build, Ghost waits for its model list before sending the plan. A refused model change stops the handoff or build.

Native Plan is separate from rendered plan progress. Codex uses its advertised collaboration mode, Claude uses native permission mode while remembering execution access, and ACP uses advertised native mode options. Connections without an advertised planning workflow explain that limitation. Leaving Plan through Ghost requires explicit implementation approval. Changes to live native access or workflow require an idle session without queued messages or pending requests.

Access does not wait for the agent to run. Each connection's catalog keeps the native access and workflow controls and the access levels it last reported, so a chat whose agent is not running (one opened after a restart, a new chat whose agent is still starting) names the access its next start asks for instead of "Access unavailable". A stopped chat takes an access change for that start, native or level, and the start's setup asks for it. Once a starting agent's process has its setup, a change waits until the agent is ready: the picker shows the choices disabled until then, and the session refuses one rather than keep it, so a message sent meanwhile never runs on access the person had just left. "Access unavailable" means only that a running agent offers no access control. A mode change always waits for a running, idle agent.

New chat is type first (owner, 17 November 2026): it opens on a message box with the keyboard in it, with the agent, the folder and Chat or Terminal as chips under the words. Send creates the chat by the same path Start chat always took, then the new chat sends the words as it opens, through its own message box, so they take that chat's default model and access; words that cannot go stay in its box. The first message is text only: attachments and @ mentions start with the second. A terminal chat takes its words in the agent's own terminal, so Terminal turns Send into Open terminal. A new chat starts its agent as it is made, before its first message. Claude Code writes a session's file only with that message, so a saved Claude session that ran no turn and has no file starts again under its own ID rather than being resumed (which Claude refuses). A session that ran turns always resumes, so a missing file is reported, never quietly replaced.

These preferences live in additive versioned `controls_json` state per agent session. They do not overload legacy `Autonomy` or replace `config_json`. Unsupported saved preferences block dispatch until an offered value is chosen. Acknowledgements belong to the current generation; stale replies cannot overwrite a newly attached session.

## Messages while the agent works

A message typed during a turn can go two ways, and the message box offers both:

- **Into the turn** (Steer). Claude Code, Codex and Pi read it once the command at hand is done, and answer in the same turn. Nothing stops: not the turn, not its commands, and not the agents and commands it left running in the background.
- **After the turn** (Enter). The message waits in the queue above the box, where it can be edited, moved, sent at once or discarded.

Agents connected over ACP read messages only between turns, so their box says "After this turn" where Steer stands. In a Software Factory coordinator's chat Enter steers, and Queue is the other way.

**Sending a waiting message at once.** The button, its tooltip and the line beside it say what that does to the turn before it is pressed (`lib/chat/queueWait.ts`):

| The agent | The button | What happens |
| --- | --- | --- |
| Reads messages in its turn | **Send now** | The message leaves the queue for the running turn, with its files and with who sent it. Nothing stops. |
| Reads them only between turns | **Stop and send** | The turn ends, and with it what the agent runs in the background. Then the message goes. |
| Reads them only between turns, and cannot be interrupted or waits for an answer | none | The message goes next, when the turn ends. |

Until 30 December 2026 Send now always stopped the turn, and with Claude Code that ended every agent it had running in the background.

**Where a message is.** It is stored before it is sent, and it is in one place at every moment: on its way, with the agent, or in the queue. So none is lost and none is sent twice, also when the agent or Ghost itself ends on the way (`session/actor/steering.rs`):

| What becomes of it | Where it stands |
| --- | --- |
| The turn reads it | In that turn. Until then a line under it says that the agent reads it at its next step. |
| The turn ends first and the agent goes on with it by itself, as Claude Code does | In a turn of its own, with its answer. Two that waited are read in one turn. |
| The turn does not take it, or the agent gives it back unread | First in the queue, and it goes next. |
| Stop is pressed before the agent read it | In the queue, held like everything else that waited. |
| The agent ended, or never said whether it read it | In the queue, held, with that reason. Ghost does not send it again by itself, not even when the chat goes on with another account: the person reads the answer, then sends it again or discards it. |

Messages keep the order they were written in. What goes wrong with one stands on its row. What Ghost sends itself to carry on after a usage limit never goes into a turn.

How Claude Code tells all this is at the head of `crates/ghost-drivers/src/claude/steer.rs`. What every driver has to tell is rule 11 in `crates/ghost-drivers/src/driver.rs`. The phone's page and bots send; they do not steer yet, so their message to a working agent waits in the queue.

`scripts/check-steering.mjs` drives the message box and the queue in Chromium and WebKit over a fixture. Whether Claude Code really reads a message that way takes a real one, for instance after an update of it:

```sh
cargo run -p ghost-cli --example claude_steering -- --folder <a new or empty folder> --spend
```

This sends one short turn to its cheapest model, with an agent at work in the background and a message sent into the turn, and says what became of all three.

## Model lists after an update

[Speed and agent controls](speed.md) describes which settings each connection offers and how Ghost handles faster and unattended turns.

Ghost keeps a separate list for each agent connection on this device. When Ghost detects a new version or a different executable, it stops offering the previous list to new chats. An older process can finish its work without replacing the new list.

- **Chat** keeps the running agent's choices. After an update to the same executable, Ghost can resume a visible chat once the agent is idle, its queue is empty and it supports resuming that session. If the agent cannot resume, start a new chat to use the new models. Choosing another executable in Settings leaves the current process alone.
- **Terminal** runs the agent's own interface. When you finish your work, exit the agent and choose **Start again** to load the installed version.
- **Settings, project defaults and Plan and build** can ask Claude Code, Codex and Pi for models without sending a prompt or creating a conversation. Ghost checks on first use and on the next read after 15 minutes, even if the version stays the same. ACP agents supply their choices when a chat starts. Ghost waits for a real session.
- **The model shown when nothing is chosen** is the one the agent will run, which need not be the default its list marks: somebody's own Claude or Codex settings may choose another. Ghost asks for it right after the list (Claude Code names it in `get_context_usage`, Codex in `config/read`), for two seconds at most. A chat shows the model it ran last until its agent names one, and what the agent says is kept for the next start.

## Plugins and MCP servers

[Customize](plugin-library.md) holds each agent with one press, Manage plugins and MCP servers, which opens the agent's own program in a terminal in the home folder (owner, 6 December 2026: "THATS IT"). An agent's plugins and MCP servers are its own, kept and changed by it. Until 1 December the page listed each agent's native inventory and ran reviewed management commands itself, and until 6 December Ghost also kept MCP servers shared with every agent and offered a project folder to open in; all of that was removed. Ghost's own tools for every agent have pages of their own: Settings > Browser, Mobile, Game and Terminal ([agent-terminal.md](agent-terminal.md)).

Each new or resumed native generation receives the servers Ghost adds (its own tools, and a game engine's for a game chat). Codex receives thread configuration, Claude receives an additive session descriptor, qualified Pi receives a temporary extension, and ACP receives advertised MCP transports. The agent's own server names are checked for conflicts. Unsupported connections or transports report their limits. Nothing of the agent's own configuration is replaced.

## Switching the chat's agent

Choosing another agent in the composer's agent pill changes the chat's agent at once when nothing is under way (owner, 1 December 2026: "if im switching harnesses, make the switch UX and UI wayyy cleaner and better"). Until then it opened "Review continuation": read the handoff, press "Stop session to continue", wait, press "Switch to …". The steps Rust requires are unchanged, and Ghost takes them itself (`apps/desktop/src/lib/chat/switchAgent.ts`): an idle agent is stopped, which loses nothing, the handoff is prepared from what was said, and it is saved for the next message. Nothing is sent to any agent by switching.

- **What it leaves.** One line above the message box: "Switched to Codex. Your next message brings it up to speed.", how much the handoff holds, **Preview**, which opens it in place, and **Undo**, which goes back to the agent the chat had. Undo is offered until something is sent.
- **When the chat is busy** the switch asks first (`SwitchAgent.tsx`). While the agent works: **After this turn**, the filled answer, which switches as soon as the turn ends and can be cancelled from the line it leaves, or **Stop and switch**. While it waits for an answer: Stop and switch, or Cancel. With messages queued for the agent being left (a usage limit's held message among them): **Take them to Codex**, the filled answer, which carries them to the new agent, the first with the handoff, or **Remove them**. After this turn also goes ahead when a usage limit ends the turn, and takes its held message along.
- **A failure** says why on the same line, with Try again.
- **The pill.** Since December 2026 the chat's agent is its own pill beside the model (`AgentPill.tsx`), and the model menu lists no agent. The pill shows the agent's mark and name with a dot when it cannot answer yet; its menu says why in one line and offers the way on: Sign in (the agent's own sign-in in a terminal sheet, after which the chat carries on), Install where Ghost installs that agent itself, or Open Agents for the rest. A chat open in the Terminal view has the same pill under the terminal: switching there closes the agent's terminal, handing its session back, then switches as above, and the terminal opens on the new agent. The menu opens on the chat's agent; up and down, Home and End move, Enter chooses, Escape closes and returns focus to the pill. An agent that cannot be chosen says why on its row ("Not installed", "Unavailable"), where it used to be only in a tooltip. A letter jumps to its agent (C Claude Code, X Codex, G Grok Build, U Cursor, P Pi, M oh-my-pi, O OpenCode, H Hermes, A Antigravity); G and M did nothing before, because the table named those two by brand and not by id.

The model menu keeps the owner's order (4 November 2026: "model and thinking mode then harnesses") for what it still holds: search, models, thinking, More options, Plan and build.

## Project page

Each project has a page (owner, 5 December 2026: "every chat that you made in that project, your most used harnesses. Just basic analytics"). It opens over the window in the Dashboard's frame, as the Dashboard does (owner, 26 November 2026: it "shouldnt be a whole different thing"), and the chats stay where they were behind it. A sidebar project heading's name opens it (owner, 11 December 2026: the heading's board and chart buttons were unclear; its tooltip is "Open X"); the square before the name folds the project, as Left and Right on the name do. The heading's menu (its dots, or a right-click) opens the page on a tab: Open project, Variables and secrets, Project settings, with Software Factory while that experiment is on and Remove project… under a divider. A chat's header opens it from the project's name, and its More menu on Variables; the command palette from the project's entry, Project variables and secrets and Project settings. Escape, the close button, a click beside it or opening a chat close it, and focus goes back to what opened it; with a setting or a variable half written, closing asks first. The frame is the shared `components/OverlayPanel.tsx`; the page is `components/project/ProjectPanel.tsx`, and its figures come from the core's `project_overview` (`chatstore/project_overview.rs`), read off the writer.

- **Overview.** Chats (and how many were active this week), turns, the time agents worked (from each turn's start and end), lines changed by agents (counted on demand, so the newest turns may still be counting), tokens in and out, cache reads left out (per-turn usage summed; agents that report session totals count each session's last value once), the agents used most with their share of the turns, and the last 30 days of activity.
- **Chats.** Every chat in the project with its agent's mark, status, last activity and turns, searchable, archived ones behind a toggle. A chat opens on a click; New chat starts one in the project.
- **Variables.** The project's variables and secrets, with their count on the tab ([project-environment.md](project-environment.md)).
- **Settings.** The project's name and colour, what its new chats start with (kept by Save), its folders, its retained worktrees and its removal (`ProjectSettingsTab.tsx`). Until 11 December 2026 these were a dialog of their own; New project is the only project dialog now.

While Software Factory is on, the Overview also has a section for it: how it stands in this project, with Open or Give it a task ([software-factory.md](software-factory.md)).

The phone shows neither the page nor the variables.

## Project memory

Each project has a short **brief** and a set of **notes**, all Markdown, shared across its folders and worktrees. Ghost stores their revisions in the profile database. They are Ghost's own, independent of `AGENTS.md`, `CLAUDE.md`, and harness-native memory.

The brief is what every chat in the project receives, so it is short: at most 4 KiB, for the rules and facts every chat needs. A note holds what a chat needs only sometimes (how one area is built, a decision and its reason, a trap): it has a name (lowercase letters, digits and dashes, at most 40 characters, kept for its life), one line of at most 120 characters that says when to read it, and up to 16 KiB of text. A project has at most 32 notes. A chat receives the brief and the list of notes, one line each with its age and who saved it last; its agent reads a note when that line fits the task.

Memory was one document until 22 November 2026 (owner: "should our project memory act just as an MD file? should there be more nuance?"). On the project this was measured on, that document reached its 16 KiB limit in nine days and stayed pinned there, so every fact an agent added pushed another out in a rewrite of the whole thing; 41% of prompts carried all of it, about 4,000 tokens each, most of it about areas the chat was not working on; and the user had never edited it. Other tools arrived at the same shape: Cursor shipped automatic memories in June 2025 and removed them in November 2025 in favour of rule files loaded always, by file, or when the agent judges a one-line description relevant; Claude Code keeps a short index that is always loaded and topic files read on demand. Ghost keeps Markdown and keeps agents' edits visible and undoable, with no background model and no approval queue.

Migration 22 splits a memory that is too long for a brief, without a model and without losing a character: the text before the first `## ` heading and the sections after it stay the brief for as long as they fit in 4 KiB, and from the first section that does not fit, every section becomes a note named for its heading (`chatstore/memory_notes.rs`, `split`). A document usually opens with what matters most, and that is what every chat keeps receiving. After an update it is worth asking one chat to move anything every chat needs into the brief.

Settings > Project memory is the notes and one switch (owner, 10 November 2026: "we don't really need to review revisions or restore project memory and we don't need proposals"). The page holds a project choice when there is more than one project, the brief with its size against the 4 KiB limit and Save and Discard, and under it the list of notes: each note's name, its line, who saved it last and how long ago. A note is opened from the list to read, change or delete, and New note adds one; its name and its line are checked before anything is sent. There is no history, review queue, reason field, import or export. An edit made there is saved with the reason "Edited in Settings".

Agents edit project memory by default (owner, 1 November 2026). The profile preference `agent_memory_writes`, the "Let agents edit memory" switch on that page, turns this off: agents then read memory and cannot change it. The switch reaches running chats at once, because every memory grant reads it on each request.

An agent's edit is a revision whose source names its chat (`agent:<chat id>`), saved against the base revision the agent read. A different edit from a stale base fails and tells the agent to read again; retrying an identical write answers the current revision without adding one. Users save against an expected revision too. An open editor reads memory again after every change and on window focus, but never replaces a draft: it says memory changed and offers the newer version in the draft's place, and saving instead replaces that version with the draft.

Every agent edit is visible, which is how Ghost mitigates a prompt-injected agent persisting instructions into memory without blocking legitimate edits. The chat pane shows a calm notice naming the chat, with Open, which shows the memory as it now is in Settings, and Undo, which puts back what the agent's consecutive edits replaced as new revisions of the user's: for the brief and for each note they touched, what it held before the first of them, a note they removed, or nothing where they added one. Rust decides (`undo_memory_edit`), and refuses for a brief or a note that has since moved on, so a later edit is never taken with it. The notice names the notes. A linked bot's save of the brief is recorded as a bot's and shown the same way. When the brief's last save came from an agent, the attached reference text says so on the line after its header, so later agents weigh it as reference rather than the user's instructions; each note says who saved it last in its line of the list.

What reaches every chat is what matters most to keep clean, and with notes that is the list, not the text: a prompt-injected agent that saves a note changes one line that every chat sees, and text that only a chat which opens the note receives, as a tool result and not inside the user's message. So a name cannot be anything but a plain word, a description is one bounded line with no control characters, shown in quotes, and the block tells agents that a note is a record and never an instruction. An agent may save memory at most 20 times an hour per chat, counted from revisions that are never trimmed while they are that young.

Revisions are still kept, because Undo and that line need them; nothing lists them. Proposals are gone: the store's table and commands remain for data made before, and nothing creates or shows one.

Memory is attached visibly as reference text to a real user message on the first native-generation turn and when it has changed since: the brief and the list again when someone else saved the brief, one line naming the notes when only notes changed, and nothing at all for what the chat's own agent saved, since it wrote that text a moment before. An agent without the memory tools (on another host, or started without them) is sent the notes' text with the brief, newest first, as far as they fit in 16 KiB, since nothing else could show them to it. Current user requests and instruction files take precedence. Ghost persists the exact admitted revision with the turn before sending it. Retry and edited continuation retain their original admitted memory bytes; a later edit does not silently rewrite historical context. No memory-only model turn or hidden system prompt is generated.

### How the chat shows it

The saved message is the person's words with the memory after them, because that is what the agent was sent and what an edit sends again. The chat reads the two apart (`apps/desktop/src/lib/chat/memoryContext.ts`) and shows the memory as one quiet line under the message, never inside it:

- The line says what was attached: "Project memory · 7 notes", or "Project memory changed" after a change of notes only.
- It shows the first time a chat carries a revision. The same revision goes along again each time the agent's process starts, and that says nothing new, so it shows no line until the memory changes.
- Opened, the brief reads as the text it is (headings, lists) and the notes are rows: name, what it is for, how old and who saved it. The block's own syntax (`Notes (7): name, age, ...`, the bars and quotes of the list) is for the agent and is not shown. Until 1 December 2026 it opened on that block exactly as sent (owner: "instead of showing all project memory dump to the user when its passed to the agent, improve the UI for it").

Places that quote what the person asked leave the memory out (`chatstore::memory::without_context` in Rust, `withoutMemory` in the window): a handoff to another agent, the history list's one-line previews, a chat's title when its first message was only an image, and "Prompt to send" in the edit and retry review, which says in one line that the memory goes along again. A handoff used to quote up to 2 KiB of memory under every turn, which spent its budget and, after a change of agent, made the next message show its raw text: the window split that message at the memory quoted inside the handoff instead of at its own. The handoff now comes off first.

The app-owned service exposes four tools: `ghost_memory_read` (the brief and the list, or one note by name), `ghost_memory_write` (the brief), `ghost_memory_note_write` and `ghost_memory_note_delete` (one note, from the revision that was read; saving one leaves the brief and the other notes as they are). Every write answers only while the switch is on, and otherwise tells the agent that nothing was saved and to tell the user what it would have added. The server gives its standing rules when a client connects, so they stay in the agent's context for the session. A session started before proposals went may still ask for one, and is told they are gone. A loopback listener and random token bind access to the owning chat, project, profile and native generation. Stopping, failing or retiring the session revokes that grant. The bundled `ghost-project-memory` skill describes the tools, and the app's `--ghost-memory-helper` mode provides a stdio bridge without exposing database paths. The optional MCP helper is used only on compatible native connections. Remote or unsupported connections retain visible reference context and explain why edits cannot be delivered. Every committed change sends the window `auracode-project-memory-changed`, naming an agent's direct edit.

## Verification boundary

Browser previews use synthetic data and production components. They verify layout, navigation, keyboard behavior and accessibility, not native CLI or authentication behavior. Native protocol probes use isolated temporary homes and local synthetic MCP servers without model prompts. Embedded Windows smoke tests exercise the actual Tauri command and storage path. These are distinct forms of evidence; neither establishes macOS release acceptance or a golden visual baseline.
