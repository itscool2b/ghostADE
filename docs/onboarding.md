# Setup and agent management

Setup is the first minute with Ghost: a welcome with the look to choose, the agents found on this
computer, a first project and two optional tools. How it looks is in
[design/visual-language.md](design/visual-language.md), "Desktop composition". The code is
`apps/desktop/src/components/setup`.

Opening setup or Agents never signs in, installs, updates or prompts a model. Smoke and stress
launches never enter setup, and a setup that was finished opens straight on the chats.

## What is saved

Progress is the profile's own state in `onboarding.json`, written by Rust: the current step, the
appearance (Light, Dark or the computer's), motion, settings, the tour's stops, completion, whether
the first launch has been, and the selected project's ID. A file from before Ghost 0.31 may name one of
the themes there were: it opens in Light or Dark, whichever it had, and is never set aside for it. Commands are serialized, revision checked and acknowledged
after an atomic write. Invalid data is kept separately, and a format from a newer version is left
unchanged. A failed save stays visible and can be retried or passed over without claiming success.
Running setup again, from Settings, keeps the person's motion and project.

Saved steps from older versions remain valid. The retired motion and sign-in steps resume at
Project. Extras belongs to Project, so leaving there resumes at Project. Motion is a setting.

## The opening

On the first launch the ghost draws itself in the middle of the window (about 1.2 seconds, never
more than 2.6), then flies to its place in the heading. Escape, Enter or Skip intro ends the
drawing. On a later launch it pops up where it stands. Once it is there, its name comes out from
behind it. Under reduced motion both are simply there. Nothing else waits for it: every page works
from its first frame.

There is one ghost in all of setup (`SetupGhost.tsx`). A page only keeps an empty place for it, and
it flies from one to the next. When setup ends, the picture folds into the ghost, and the window
comes in round it. The tour's offer picks it up where it stands; where there is none to make, it
flies home to the sidebar's foot, and only then does the start screen draw its own
(`lib/tour/handover.ts`). `?preview=first-run` is this first minute whole, from setup into the
window.

## The steps

One row at the top holds the four steps, Welcome, Agents, Project and Extras, and Skip setup at its
right. Each step opens on a press. The button that goes on keeps its place, whatever the list above
it holds. Moving to a step focuses its heading. Enter goes on, outside controls, menus and dialogs;
where a folder is chosen it adds the project. Going on accepts the Terms and Privacy Policy, which
the first page says. A step is saved before the page changes. No other press is taken meanwhile, and
nothing looks different for 300 ms. A save that takes longer greys the buttons and says so.

- **Welcome** says whose sign-in runs an agent, and offers System, Light and Dark as three pictures
  of the window. A choice shows at once and is saved behind it. If the save fails, the look goes
  back and the page says why.
- **Agents** lists this computer's installations first and the rest under them. An agent whose
  sign-in ran out says so there.
- **Project** offers a folder, chosen or dropped, a clone, or a project Ghost already has. Skip
  project goes on without adding the chosen folder.
- **Extras** has two optional tools.

From the second step a picture stands beside the words (`SetupMap.tsx`; under them in a window
narrower than 860px): the ghost in the middle of a ring, the agents under it, the assistants over
it, a phone at its left and the project at its right. A whole line joins what is there: a found
agent, a linked assistant, a phone that is ready, a saved project. A dotted one leads to what could
be added, and a place whose step has not come is a small ring. A row under the pointer or the
keyboard brings its tile forward. Under reduced motion it is the finished picture.

With no agent found, Explore the local demo finishes setup and opens New chat with the scripted Demo
agent chosen.

## Extras

Link an assistant lists Grok Bot, Muse, Hermes and OpenClaw with their marks. Choosing one opens the
same dialog as Settings ([remote-sessions.md](remote-sessions.md)). Making the link turns on remote
access. Opening the dialog changes nothing.

Test mobile apps offers Android's setup through the Device pane's own `FetchView`, with Google's
offer and the Android SDK licence in full. Only Accept and download starts a download, and it goes on
after setup ends. On a Mac, the iPhone row shows Xcode's status ([mobile.md](mobile.md)).

## A first project

Rust validates the folder as it does everywhere else. Dropping a folder only selects its path; Add
project does the write. A project made before a save of setup failed is used again on the retry.

Clone a repository replaces the step's content in place: the address, where it goes (the parent
folder and the new folder's name, joined like a path), the exact `git clone` command, then Clone
(Enter) and Back (Escape). While Git runs, the heading says what is being cloned and that Cancel
leaves nothing behind, over Git's stage, the whole clone's percentage, what has arrived and Cancel
clone (Escape). A finished clone becomes the first project at once. A failure says why in one
sentence and keeps Git's own last lines, with Try again (Enter) and Edit (Escape). New project offers
the same clone in a dialog beside Choose folder. The rules (addresses accepted and refused, the
person's own Git and credential helpers, the one folder Ghost owns and removes) are in
[setup-actions.md](setup-actions.md).

Opened again after a restart, the clone form lists its saved earlier attempts: each kept destination
with Open folder, Retry in another folder and Dismiss notice. A validated, completed clone is added
like any project. Dismissing a notice removes only its record; recovery never deletes the cloned
folder or changes the person's files.

## Agents

Settings, Agents is a list of the harnesses, those installed first, each with one line on how it
stands, and beside it the one that is open: its status, version, account and verified date, at most
one action (Install for the one-click installers, Update when a newer release is known, Sign in when
its check found it needed) and a menu for the rest. In setup a row keeps that action in reach and
opens under itself. Opening Agents looks up maintenance metadata for installed agents and checks
each one's sign-in with its own status command (owner, 17 November 2026: an agent that needed a
sign-in did not say so until "Check sign-in" was found in a menu). It never updates or installs by
itself. Sign in opens the terminal sheet and starts the vendor's own login in it, and the sign-in is
checked again when the sheet closes.

One-click installs are reviewed, version-pinned npm commands for Claude Code, Codex, Pi, OpenCode 1
and Grok Build. Sign in runs the vendor's own login for Claude Code, Codex, Cursor, Grok Build,
OpenCode and Hermes. Claude Code's details also list the accounts its chats can run on and Add
account ([Agent accounts](agent-accounts.md)). The other agents keep their official guides, each for
a stated reason in [setup-actions.md](setup-actions.md):

- [Claude Code](https://code.claude.com/docs/en/setup), [Codex](https://developers.openai.com/codex/cli),
  [Cursor](https://cursor.com/docs/cli/installation), [Pi](https://pi.dev/docs/latest/quickstart).
- [Grok Build](https://docs.x.ai/build/overview), [oh-my-pi](https://github.com/can1357/oh-my-pi),
  [OpenCode](https://opencode.ai/docs), [OpenCode 2](https://opencode.ai/v2/docs),
  [Antigravity](https://antigravity.google/download),
  [Hermes](https://hermes-agent.nousresearch.com/docs/getting-started/installation).

## Checks

Still open for acceptance: native macOS and Windows folder drops and terminal walks through the built
app, and a real clone and a real agent sign-in through the built app. No real agent account was used
in development checks.

`node apps/desktop/scripts/check-setup.mjs` runs the production components in Chromium and WebKit
(`--engines` for one of them, `--only` for some of its parts) against synthetic command responses.
It walks the four steps by pointer and by keyboard, at the size Ghost opens in and at its smallest,
and audits each in light and in dark: the look chosen, saved behind the hand and taken back when it
cannot be; a step that is slow to save; passive detection and the roster; a project whose save fails
and one cloned by keyboard; an assistant linked and a phone offered; resuming, also at the retired
motion step; Skip, completion and setup run again. With motion it holds the agents flying in over
what they pass, the drawing of the first launch over a page that already works, the name coming out
from behind the ghost and never from the air, one ghost on every page's place for it, and one in
every frame after setup closes, until the tour has taken it over or it is home.
`check-setup-actions.mjs` covers installs and the clone dialog (the command before start, a refused
address, cancel, finish, failure and retry, a taken name). Core unit tests verify the actual storage
and real clones against a local bare repository. Screenshots are written to `target/setup-browser/`
and `target/setup-actions-browser/`. `?preview=clone`, `clone-running`,
`clone-error`, `new-project` and `agents-installing` show each state for `check-layout.mjs`.
