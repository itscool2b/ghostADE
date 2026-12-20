# Setup and agent management

Setup progress is profile-local Rust state in `onboarding.json`. It includes the current step,
appearance and motion preferences, settings, tour stops, completion, boot marker and selected project ID. Commands are serialized,
revision checked and acknowledged after an atomic write. Invalid data is preserved separately;
future formats are left unchanged. A failed save remains visible and can be retried or bypassed
without claiming success. Re-running setup preserves the user's motion and project selection.

The desktop loads cached detection while presenting the intro: the Ghost logo and wordmark,
1.48 seconds on first launch, then a 640 ms flight to the current step. A warm boot holds the mark
for 240 ms. Escape, Enter or Skip intro ends it early. Reduced motion bypasses the flight and
notification chat navigation bypasses the intro.
Smoke/stress launches do not enter setup. No vendor login, install, update or model prompt is
triggered by opening setup or Agents; each installed agent's sign-in is checked with its own status
command (owner, 17 November 2026: an agent that needed a sign-in did not say so until "Check
sign-in" was found in a menu). Sign in opens the existing terminal sheet whose Start action is
separately explicit, and the sign-in is checked again when the sheet closes.

Setup has four named steps in a centred card. Welcome explains whose sign-in runs an agent.
Agents shows this computer's installations first. Project offers a folder or a repository.
Extras contains two optional tools. The progress buttons open any step. Back and the next
action stay in place when the list scrolls. Skip setup is always in the top right.
Moving to a step focuses its heading. Enter advances outside controls, menus and dialogs.
For a chosen folder it adds the project. Skip project continues without adding it.

The illustration stays beside the steps down to 960 by 640. At higher zoom it moves below
them. A solid link and check show a detected agent, a linked assistant, a phone that's ready
or a saved project. A short trace follows the current step. Reduced motion keeps the finished
picture and the current step visible.

The existing saved steps remain valid. Extras belongs to Project, so leaving there resumes at
Project. The retired motion and sign-in steps resume there too. Settings still controls motion.

In Extras, Link an assistant lists Grok Bot, Muse, Hermes and OpenClaw with their marks.
Choosing one opens the same link dialog as Settings (docs/remote-sessions.md).
Creating the link enables remote access. Opening the dialog changes nothing.

Test mobile apps offers Android setup through the Device pane's own `FetchView`.
It shows Google's offer and Android SDK licence in full. Only Accept and download starts
a download. It continues after setup ends. On a Mac, the iPhone row shows Xcode's status.
See docs/mobile.md.

First project offers a folder (chosen or dropped), an existing project, or Clone a repository,
which replaces the step's content in place, X Money style: "Clone a repository." / "Git copies it
into a new folder.", the address, where it goes (the parent folder and the new folder's name,
joined like a path), the exact `git clone` command in a well, then Clone (Enter) and Back
(Escape). While Git runs the heading says "Cloning owner/repository." / "Cancel leaves nothing
behind.", with Git's stage, the whole clone's percentage on a 2px bar, what has arrived and Cancel
clone (Escape). A finished clone becomes the first project at once. A failure says why in one
sentence and keeps Git's own last lines, with Try again (Enter) and Edit (Escape). New project
offers the same clone in a dialog beside Choose folder. The rules (addresses accepted and refused,
the person's own Git and credential helpers, the one folder Ghost owns and removes) are in
docs/setup-actions.md.

Reopening the clone form after a restart lists its saved prior attempts. It shows each retained
destination and offers Open folder, Retry in another folder, and Dismiss notice. A validated
completed clone can be added through the normal project flow. Dismissing a notice removes
only its journal record; recovery never deletes the cloned folder or changes the person's files.

Project selection reuses Rust workspace validation. Folder drops only select a path; Add project
performs the write. A project created before a setup-save failure is reused on retry. Existing
projects are available after reload. With no agent found, "Explore the local demo" finishes setup
and opens New chat with the scripted Demo agent chosen.

Agents (6.17a) is one list: a row per harness with its status, version and verified date, at most
one action (Install for the one-click installers, Update when a newer release is known, Sign in
when its check found it needed) and a menu for the rest; setup's compact rows show that action
too. Opening Agents looks up maintenance metadata for installed agents and checks their sign-in;
it never updates or installs by itself.
One-click installs are reviewed, version-pinned npm commands for Claude Code, Codex, Pi, OpenCode 1
and Grok Build. Sign in runs the vendor's own login for Claude Code, Codex, Cursor, Grok Build,
OpenCode and Hermes. Claude Code's details also list the accounts its chats can run on and Add
account ([Agent accounts](agent-accounts.md)). The other agents keep their official guides, each for a stated reason in
docs/setup-actions.md:

- [Claude Code](https://code.claude.com/docs/en/setup), [Codex](https://developers.openai.com/codex/cli),
  [Cursor](https://cursor.com/docs/cli/installation), [Pi](https://pi.dev/docs/latest/quickstart).
- [Grok Build](https://docs.x.ai/build/overview), [oh-my-pi](https://github.com/can1357/oh-my-pi),
  [OpenCode](https://opencode.ai/docs), [OpenCode 2](https://opencode.ai/v2/docs),
  [Antigravity](https://antigravity.google/download),
  [Hermes](https://hermes-agent.nousresearch.com/docs/getting-started/installation).

Still open for acceptance: native macOS/Windows folder-drop and terminal walks through the built
app, and a real clone and a real agent sign-in through the built app. No real agent account was
used in development checks.

`node apps/desktop/scripts/check-setup.mjs` runs the production React components in Chromium and
WebKit against synthetic command responses. It covers the centred layout at two window sizes,
passive detection and the roster, keyboard progression, resume (including the retired motion step),
completion/restart/skip, a failed setup save after project creation, a keyboard clone that becomes
the first project, minimum viewport, reduced-motion intro bypass, warm startup, and accessibility.
`check-setup-actions.mjs` covers installs and the clone dialog (the command before start, a
refused address, cancel, finish, failure and retry, a taken name). Core unit tests independently
verify the actual storage behavior and real clones against a local bare repository. Screenshots
are written to `target/setup-browser/` and `target/setup-actions-browser/`. `?preview=clone`,
`clone-running`, `clone-error`, `new-project` and `agents-installing` show each state for
`check-layout.mjs`.
