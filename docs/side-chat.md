# Side chat

Open **Side chat** in a chat’s header, or press Ctrl+Shift+S (Command+Shift+S on
Mac). Ask about the conversation while the main agent works. Escape in the
question box takes you back. The plus starts a separate conversation. The menu
in the header lists earlier questions by the first line of each conversation.

**Add to chat** appends the answer as a quote to your existing draft. Review
the text and send it yourself. An answer is advice from a model, and can be
wrong. **Did it do what it said?** compares the latest finished turn with
commands and changes recorded in Ghost. If a checkpoint exists, the comparison
uses the current files, including any edits since that turn. The reader sees
up to eight text file comparisons and 48 KiB of their contents. It cannot run
tests or confirm results for commands whose outcome is missing.

## What the reader sees

Choose the agent, model and thinking level in the question box. Speed is
available on models that offer it. Ghost remembers the last successful choice
on this device. The selected provider receives the question, up to 200 KiB of
the latest conversation, and up to 40 KiB of earlier exchanges from this side
chat. Changing providers sends this context to the newly chosen provider on
the next question. Each question starts a fresh process and costs whatever the
provider charges. Opening the panel by itself sends no conversation.

The reader can request files in the chat’s folder on this computer. Reading
those files may reveal sensitive information to the model. Saved project
variables are withheld and Ghost filters recognized secrets from the record.
Filtering cannot find every credential or private detail in arbitrary text.
The reader requires a local folder and a compatible agent. A chat using
another agent can still ask a supported reader.

## The lock

The desktop calls `SessionManager::ask_about`. A side conversation has its
own database rows linked to its parent. It has no ordinary chat actor, no
address for sending normal messages and no route to change access. It stays
out of chat lists, search and remote devices. History is checked against both
ids and an active parent on read and write. Removing the parent hides the
answers and purging it removes them. Unsent drafts stay in memory while the
parent chat view lives.

The driver must establish the read-only configuration before accepting an
answer. Claude Code runs in restricted mode with Read, Grep and Glob. Codex
has no shell environment and can use Ghost’s file reader. Pi receives only
the file reader. The shared runner denies permission requests, questions
and unsupported tool activity. Ghost never gives the reader an interactive
browser, terminal, device or write access to memory. Stop cancels the private
reader. Up to four readers can run at once, one desktop question per source.

An authorized bot can ask an isolated question through `ask_about_once`.
Only the conversation record goes to that reader. Its working folder is
empty, all tools are disabled, and it cannot inspect changes, set speed or
name a private side conversation. Its answer is returned to the caller and
never added to the private history.
