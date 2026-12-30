# Developing Ghost inside Ghost

Chats in Ghost often change Ghost itself. The installed app runs those chats, its data folder
holds them and the worktrees being edited, and every agent process runs inside the app's Windows
job object, or on Linux and macOS is stopped with the agent's process tree when the app quits. So
anything that stops, replaces, migrates or uninstalls the installed app ends the session doing
the work. This page covers what the code guarantees, how to build and test a change
next to the running app, how to get the change into the installed app, and how to recover when
the new build is broken.

## Local testing and approval come first

Finish the whole change on one local branch. Check it locally and give the owner a working
preview or isolated development app to try hands-on. Wait for the owner to test it and explicitly
approve that version. If the owner requests changes, make them and repeat the local review.
Until approval, keep the branch local. No push, pull request, remote checks, CI, release builds,
merge, deployment or publication. One approval covers the complete release process for the
reviewed change (owner, 16 December 2026).

## Heavy work runs on GitHub

After approval, run heavy jobs on GitHub's machines. Compiling Ghost can use every core and
many gigabytes of memory.

- **Check** (`.github/workflows/check.yml`) runs what one change needs on one system. Push the
  branch, then start it with `node .github/scripts/remote-check.mjs`: it waits, prints each step,
  the failed steps' logs and the month's GitHub bill, and exits 0 only on success.
  - No options: Linux, rustfmt, Clippy, `cargo test --workspace`, then pnpm lint, typecheck and
    tests.
  - `--tests "-p ghost-core --lib chatstore" --no-frontend`: one crate's tests; `--tests none` skips
    them, `--no-clippy` skips rustfmt and Clippy.
  - `--os windows --smoke stream`: the real app built with its frontend and smoke-run on Windows
    (`--os macos` likewise; scenarios are those of `run-smoke.sh`).
  - `--browser "tour settings-1:webkit layout-*"`: browser checks by name, on the system `--os` names
    ([their list](verification.md#the-browser-checks)).
  - `--no-wait` returns once it starts; `--watch <run id>` waits for a run already going.
  - A new or changed Tauri command or type needs `apps/desktop/src/bindings.ts` regenerated, which
    takes a build. The workspace's tests write it, so after them Check compares it with what is
    committed: when they differ the run fails and keeps the generated file as the
    `generated-bindings` artifact (`gh run download <run id> -n generated-bindings`) to commit.
- **The Hermes watch** (`.github/workflows/hermes.yml`, [docs/hermes.md](hermes.md)) runs Ghost
  against the newest real Hermes on a scripted model. Start it on a branch with
  `gh workflow run hermes.yml --ref <branch> -f channel=stable -f report=false` to try a change to
  anything Hermes touches; its `hermes-evidence-<channel>` artifact holds every command's output,
  the protocol logs and ready-made replay fixtures.

  A branch's run starts from `main`'s build of the dependencies, which the Rust caches workflow keeps
  fresh by itself ([caches](verification.md#caches)).
- **CI** (`.github/workflows/ci.yml`) is everything there is to check, on every system, in one run. The
  pull request starts it; `node .github/scripts/remote-check.mjs --ci` follows it to its end. A change
  is merged on one run that is green as a whole, on the commit to be merged
  ([verification](verification.md#ci-everything-in-one-run)).
- **Publish** once for the whole approved change after testing and merge
  ([releases.md](releases.md)).
- **Each time you start a build or a CI run, tell the owner the GitHub bill so far.** The helper
  prints it. It needs `gh`'s `user` scope once: `gh auth refresh -h github.com -s user`.

Keep real profile data local. Before a local test or development build, check the process table
in plain `nvidia-smi` and wait if a game is running. WSL is capped at 8 GB and 6 cores
(`.wslconfig`).

## What a development build cannot do

A development build is one with debug assertions: `cargo run`, `cargo test`, `pnpm dev`
(`tauri dev`) and `tauri build --debug`. Release builds (`pnpm bundle`, `cargo build --release`)
behave exactly like the installed app.

- **Its data folder is its own.** Without `GHOST_DATA_DIR` it opens `dev.onghost.desktop.dev`
  next to the installed app's `dev.onghost.desktop` (`DEVELOPMENT_FOLDER` in
  `crates/ghost-core/src/paths.rs`). The installed app's chats are never migrated to a newer
  schema, which the installed app would then refuse, and never cleaned up. The CLI follows the same
  rule. `GHOST_DATA_DIR` still points a development build anywhere, the installed app's folder
  included, so using real data is a deliberate choice.
- **It is always its own instance** (`LaunchOptions::single_instance` in
  `apps/desktop/src-tauri/src/launch.rs`). It never hands over to the installed app. Its
  WebView2 profile is inside its data folder, and it does not share the
  window position.
- **Its cleanup stays in its folder.** Settings' "Delete all Ghost data" and
  `--uninstall-cleanup` clean only the development build's own data folder. They never take the
  machine scope, which would delete the installed app's folder and ask the installed app to quit.
- **It cannot update.** An update installs over the installed app and closes it first.
- **Its window is titled `Ghost dev`,** so neither a person nor automation that finds windows
  by title mistakes it for the installed app.

Every smoke run, in any build, needs `GHOST_DATA_DIR`. Without it the run reports a failure and
opens nothing, because a smoke run skips the single-instance hand-over and would otherwise open the
default folder next to a running app.

## Building on Windows with Smart App Control

When Smart App Control is on, Windows checks every new unsigned executable, including the build
scripts and procedural-macro DLLs cargo compiles. It blocks some of them ("An Application Control
policy has blocked this file", os error 4551) and remembers the verdict for that file, so retrying
the same build fails the same way. The location makes no difference, and a copied file loses its
verdict and is checked again. A cold target folder is therefore a lottery that can get stuck.

What works is building against a warm target folder whose build scripts and macros have already
run, such as the main checkout's: set `CARGO_TARGET_DIR` to it. Cargo names workspace artifacts by
their path inside the workspace, so a worktree reuses them, and only the final executable and the
test binaries are new. A workspace crate's build script can still be compiled anew (clippy
compiles its own copy), and that copy can be blocked. Delete just that unit,
`target\debug\build\<crate>-<hash>` and `target\debug\.fingerprint\<crate>-<hash>` as the error
names it, and build again: the rebuilt file is a new file and is checked again.

Sharing has one cost. Cargo decides freshness by comparing source modification times, so after a
worktree build the shared folder's workspace crates hold the worktree's code while the main
checkout's older sources look unchanged. When done, delete the workspace crates' compile
fingerprints, keeping the build scripts' own, so the next main build compiles its own sources:

```powershell
$target = "<main checkout>\target"
$names = (cargo metadata --no-deps --format-version 1 | ConvertFrom-Json).packages.name
Get-ChildItem $target -Recurse -Depth 2 -Directory -Filter .fingerprint |
  Get-ChildItem -Directory | Where-Object { $names -contains ($_.Name -replace '-[0-9a-f]{16}$', '') } |
  Get-ChildItem -File | Where-Object { $_.Name -match '^(dep-|output-)?(lib|bin|test|run-build-script)-' } |
  Remove-Item
```

`tauri build` calls bare `pnpm`. Where pnpm only runs through corepack, put a `pnpm.cmd` that runs
`corepack pnpm %*` first on `PATH`.

## Testing a change next to the running app

Start with an isolated local preview. Use the development app for behavior a fixture cannot
reproduce. Give the owner a way to try the finished change before any remote run.

- **The UI:** the browser fixtures first (`pnpm --filter @ghost/desktop checks <name>`, `?preview=`
  modes). They need no native window and touch no data. Each surface has its own check, in Chromium and WebKit, both
  appearances, with an accessibility audit: a project's heading, page, variables and settings
  `check-project.mjs` (`?preview=project`, `composer-variables`, `header-labels`); Software
  Factory `check-factory.mjs` (`?preview=factory`); accounts, usage and the limit card
  `check-accounts.mjs` (`?preview=accounts`, `agents`); Settings `check-settings.mjs --part 1|2|3|4`;
  the tour `check-tour.mjs`. A new surface gets a check of its own and a line in `CHECKS`
  (`apps/desktop/scripts/browser-checks.mjs`), which is what CI, Check and the nights run.
- **A browser check waits for what it needs, never for a time.** GitHub's Macs draw nine to
  twenty-eight frames a second, so what is true at once here comes later there. Give the page
  `patience` (`apps/desktop/scripts/patience.mjs`): on CI it waits half a minute for anything,
  however short a time the check names, and everywhere a minute for a page, since the first one from
  a new server compiles the app. An Escape that is meant for the agent goes through
  `escapeByItself` from the same file: a press straight after one that closed something is still
  about that. Judge whether a chat moved by the words on the screen, not by its
  `scrollTop`, and press into it once it rests (`rests` in `check-chat.mjs`): Playwright scrolls to
  reach a button, "Latest" comes up under its pointer and takes the release. A check that begins
  with "this comes late" measures that it did. Let a page finish loading before it is loaded
  again: WebKit reports an import that a reload cuts off as an error in the page. Click a row once
  its list is whole: a press and a release on two different rows click neither. Read what a script
  does about a changed preference after the page's next frame, and ask for the end of a transition
  itself: WebKit calls it finished before it has drawn it. The ghost never stops floating,
  so Playwright never calls it stable: dispatch the press on it instead of `.click()`. And one Chromium tab strands a load at about its 45th quick page unless
  its cache is off (`withoutCache` in `check-chat.mjs`).
- **A chat that changes while it is looked at.** The chat fixtures take what an agent says, or what
  detection finds, as an event on the window: `ghost-preview-events` with a list of `GhostEvent`, and
  `ghost-preview-agent` with `{ id, availability }` (`src/dev/preview.tsx`). `check-chat.mjs` streams
  an answer into an open chat that way.
- **A check collects what a page throws** with `uncaught` (`apps/desktop/scripts/uncaught.mjs`). Two
  lines are left out: WebKit's notice that a ResizeObserver was told of a part a frame later, as a
  chat's rows are placed in the step that measured them, and its word for a module the development
  server refused under load. Every other error counts.
- **A dialog's rows keep one line.** They stand 24px in on both sides, as its title does, and nothing
  in it goes sideways. `aside` (`apps/desktop/scripts/aside.mjs`) names what does not. `endsApart`
  (`scripts/edges.mjs`) holds the button that ends or deletes something to its place and its red.
- **A terminal is opened by `components/xterm.ts` and by nothing else.** It stands in a box of its own
  without padding: xterm counts the padding of the box it is given as room for letters, and its last
  row and column were cut. `insideWell` (`scripts/edges.mjs`) asks any terminal whether it is whole.
- **A press that hangs in WebKit on Windows**, at "visible, enabled and stable" for 15 to 30 seconds,
  can be the engine: the frames of a page stop there now and then for 8 to 24 seconds while its script
  and timers go on. A plain page with one button did it 9 times in 39,589 presses (24 December 2026).
  A page that stays empty can have had one of its hundreds of modules refused: ten browsers on one
  development server leave thousands of its connections waiting, so give them several servers. Run
  such a check once more. If it falls again, it is a fault.
- **The native app:** `tauri build --debug --no-bundle`, then `target\debug\ghost.exe`. It
  opens the development folder. For a throwaway first launch, set `GHOST_DATA_DIR` to a new
  folder. `pnpm dev` works too, but its Vite port (1420) is fixed, so only one worktree can run it
  at a time.
- **Stop what you started by its process id.** Never stop `ghost.exe` by name: the installed
  app has the same name.
- **Drive windows by process id or handle,** and check the window is in the foreground before
  sending input. Otherwise keystrokes land in the installed app's composer.
- **Launch from a clean environment.** An agent's shell carries `CLAUDECODE` and the installed
  app's `GHOST_MCP_*` values, which include the project-memory helper's address and token. The app
  gives its agents a resolved environment anyway, but nothing it starts needs those values.
- **Smoke checks:** `.github/scripts/run-smoke.sh` (bash and jq), with a data folder of its own
  per run. `chat-reopen` covers what an upgrade does to running chats: the second launch finds the
  stored history, the interrupted turn and Resume.

## Opening the app

Every first read of the app waits behind the writer's first op, startup recovery
(`crates/ghost-core/src/chatstore/recover.rs`). Nothing in it may read every event of a profile, or
of a chat: one turn can hold hundreds of megabytes. Each of its searches reads through an index
that holds only the rows it wants, and its tests name that index in the query plan.

What takes long runs after startup instead, as ordinary queued work that reads and live chats go
between (`ChatStore::leftovers`): two of those indexes are built once, outside the migrations
(a migration copies the whole database first, before any window exists), and turns above 1 MiB
are compacted. A turn too large to merge is read on a connection of its own, off the writer.
While the writer recovers or builds an index, a caller waits for its answer instead of failing
as busy.

The window's first frame shows the sidebar the last launch kept (`ghost_core::launch_cache`): two
files in the profile's own folder, read back only by the build that wrote them, and never taken
as proof that a chat exists. `node apps/desktop/scripts/check-opening.mjs` checks what the sidebar
shows while it waits for the database (`?preview=opening`).

To measure a change to any of this:

- `cargo test -p ghost-core --lib startup_on_a_large_profile -- --ignored --nocapture` builds a
  profile of `GHOST_LARGE_EVENTS` events (300,000 when unset), prints what startup took, and holds
  the first list to one second on a first start and on the next.
- Diagnostics shows what the running app's own launch took: opening the database, recovery, and
  the indexes when that launch built them. A release build keeps no log, so that card is where a
  slow start says what was slow.

Measured on 22 November 2026 in WSL, 700,000 events of about 1 KiB each with three chats left
mid-turn: the one search startup used to run over every event took 490 ms on data already in
memory (far longer from a cold disk); the first list now answers 86 ms after the writer starts
on a first launch and 8 ms on the next, and the work moved after startup takes about a second.

## The tour

The ghost flies from its place at the sidebar's foot to each control, and a card beside the control
shows a small scene of what it does, which plays once and stands at its end. A first visit is offered five stops: projects, New chat,
choosing an agent, a first prompt and Search. After them come three chapters, Agents, Tools and
Organizing, and each goes on where it was left. Take the tour, in Settings under General and in the
command palette, opens the list of chapters with the introduction in it. Take the new tour, on the
What's new card, begins the introduction itself, whatever was seen of it before. The window stays
usable under a flight. Enter and the right arrow go on, the left arrow goes back and Escape ends it,
wherever nothing else wants the key. The offer stands inside the sidebar and goes with it when that
is folded, and the chats end above it for as long as it stands there. The tour holds the keyboard from the first stop to the last,
so nothing pressed at a card reaches the chat. Under reduced motion the ghost stands beside each
control at once and the scenes are still.

**Every feature with a UI adds its stop to the tour in the same pull request** (owner,
22 November 2026).

1. Put `data-tour="<id>"` on the real control. The id is lowercase letters, digits and dashes,
   40 characters at most. Keep it stable because a profile saves the stops it has seen by id.
   For a feature behind an existing button, give the stop its own id and set `target` to the
   button's existing `data-tour` value.
2. Add its entry to `TOUR_STOPS` in `apps/desktop/src/lib/tour/stops.ts` in order within its
   `topic` (`agents`, `tools` or `organize`). Use `place` to identify a control that is always
   present (`window`), one on the New chat page (`new-chat`) or one in an open chat (`chat`).
   Set the `side` the ghost stands on and write a short title and one or two plain sentences.
3. Draw its scene in `apps/desktop/src/components/tour/scenes/`, out of the parts in `kit.tsx`:
   four to eleven seconds of the app at work, told as named moments, one of which is the still
   picture. It plays once and stands at its last moment, so that one says what was done. Nothing in it
   fades over something else: `grows` opens a part out of what was pressed.
   `?preview=scenes&only=<id>` plays it by itself. A stop without a scene fails the tests.
4. Where doing the thing is safe, ask for it: `try` holds the words, and
   `components/tour/tries.ts` what counts as done and what is put back after. The tour never
   presses anything for the person. Nothing it asks for may send a message, start an agent or
   change something somebody made, and Next always goes on without it. Where the real press would
   do more than show, it is rehearsed: Enter in the first prompt sends nothing, and Terminal opens
   on a line that says the agent's own interface was not started (`TerminalRehearsal.tsx`).

What a profile has seen is saved. A flight walked to its end counts the stops it reached and those
it had to pass. Not now, or ending a flight early, counts all of them, so nobody who said no is
asked again. A stop added later is new to everybody and is offered alone. An experiment waits for
its switch, and stops in a chat wait for a chat. Controls that a particular chat lacks, such as Run,
are passed over and left out of the count.

A control that should not have a stop gets a line in `NOT_TOURED` in the same file, saying why.
`node apps/desktop/scripts/check-tour.mjs` takes the tour against
`?preview=tour` as a person would, in both engines. Every stop is flown in both appearances: the
ring on its control, the ghost and the card off the box that is part of, the scene playing. Every
step a card asks for is done on the real control, with nothing sent and no agent started. What was
open is put back, and what a person did stays. It fails when a control of the sidebar or of the
chat's header has neither a stop nor a reason; a new surface that should be held to the same rule is
added to its list of controls. `--only tries,keys` runs some of its parts, `--engines chromium`
one engine. `?preview=tour&run` has a chat with a Run button, and `&full` one full of words. The
part `again` opens the app itself over a made-up native shell (`scripts/native-shell.mjs`), goes
to Diagnostics and through setup, and back to the chats: nothing asked for before may come back by
itself.

How it is built, in `components/tour/`: `useTour.ts` says when the tour is offered, what a flight
brings up in the window and what its end puts back. `Tour.tsx` holds the offer, the chapters and the
layer over the window, `Flight.tsx` goes from stop to stop, and `StopCard.tsx` is a stop's card.
`stage.ts` moves the light, the ghost and the card together, a frame at a time, and `sight.ts` reads
where a control is and what it has opened. `lib/tour/stand.ts` is where the ghost and the card
stand, tested without a window: off the control, the box it is part of, the words near by and the
list a step asks to have opened, whose size `sight.ts` knows beforehand, so nothing moves as it
opens. A card stays in its control's pane. How the ghost flies is the design system's (`ghostFlier`
in `packages/ui`). The stops a profile has seen are `tour_seen` in its setup preferences
(`crates/ghost-core/src/onboarding.rs`), which accepts only stop names and only ever grows. How far
each chapter was walked is kept on the computer, for each profile (`lib/tour/progress.ts`). Setup
hands the ghost to the tour where it last stood (`lib/tour/handover.ts`).

The chats make way for Diagnostics and for setup, and are built anew when they come back, while
`App.tsx` still holds what it asked of them: the tour, a notification's chat, setup's demo. Each is
done once all the same, and the tour offers itself once for each occasion (the window opened, setup
ended), because what is done is kept outside every screen (`lib/once.ts`). Whatever else the app
asks of a screen goes the same way: a new object in the app's state each time it is asked, and
`useRequest` in the screen. What has to wait there first, as a notification's chat does for the
lists, is marked once it is answered (`markDone`), and so waits on when the screen comes back.

## Looks

The rule (owner, 9 December 2026, as a hard rule: "Whenever we add new functionality or that
requires UI changes, it needs to follow this elite pattern of styling an organization"): **every
change people can see is built to the Ghost standard, styling and organisation alike, in the same
pull request, unasked.** It holds for the desktop app, the website, the remote page, the iPhone app,
and the parts that are easy to skip (dialogs, menus, empty states, loading states, errors). Nothing
ships that only works.

What the look is: [design/visual-language.md](design/visual-language.md), from "The look in short"
on. What the standard is: the same document, "The Ghost standard". Where it came from:
[design/reference-audit.md](design/reference-audit.md).

Before a change that people can see is merged:

1. **Build it from what exists.** Colours, sizes, radii, type and durations come from the tokens
   (`packages/ui/src/graphite/tokens.css`, `apps/desktop/src/ui-tokens.css`). A page is built
   from the shared parts (`graphite.css`, "parts (the Ghost standard)"; in Settings,
   `SettingsRow.tsx` and `ToolPage.tsx`): a section, a card of rows, a state, a notice, an empty
   state, a fold, tabs, a meter, a progress line, a choice card, steps, an editing sheet; in the
   desktop also a failure's red line (`.ui-error`), a tool pane (`.ui-pane`) and a row's menu
   (`RowMenu.tsx`). A part that is missing is added there,
   once; it is never drawn beside the page that needs it. `pnpm lint` refuses raw colours, a grey
   with a tint, spacing, radii, type sizes, weights and durations in the desktop's stylesheets, and
   a raw height from 24 to 68px, where every height is one of the scale's. A corner is one of five:
   6, 10, 14, 20 or round (an agent's tile alone is cut at 22%).
2. **Organise it.** A page is a title, one line, then sections. A section is a heading, at most
   one action and one card of rows. A row is one setting with at most one line and one control.
   One filled button per view. What explains folds under one line. Anything that shows a secret
   once, or asks for more than about five things, is stepped.
3. **One shape for one thing, and blue only where it says something.** A thing has a fill or a
   hairline, never both, and no frame stands in a frame. A card, a notice, an empty state and a well
   of code are the same plain fill with nothing round them. A choice among a few is words in a row
   with one grey pill, a choice shown as a card or a picture one hairline that is ink round the
   chosen one, and it stands on the page and never on a card. A form in a dialog has no frame of its
   own. Labels and chips are grey, and only their word or their dot has a colour. In a chat all has
   one edge: it starts and ends with the message box's words, and a card is as wide as the box
   (`--ui-gutter`, `--ui-lead`). Blue is for Send, a link, the focus ring, progress and the dot of
   what needs somebody. What is chosen is a soft grey (`--g-chosen`); what is on, and the button that
   acts, are ink. On white the ghost's `#90d5fd` is a fill with ink on it; words and thin lines take
   `--g-volt` and `--g-accent-line`. What draws a picture for somebody else (a screenshot with marks
   on it) takes its colours from the look with `lookColor` (`lib/lookColor.ts`).
4. **Design every state**: empty, loading, error, off, busy, done, long text. Text breaks a word that
   is longer than its line by itself; in a flex row or a grid without columns of its own it needs
   `overflow-wrap: anywhere` or `minmax(0, 1fr)`. A new place for a name (a project, a branch, a
   tag, an address) joins the list in `scripts/check-long-names.mjs`.
5. **Nothing is big** (owner, 24 December 2026: "zoom out"). In the app nothing is set over the
   large statement, 30px; on the website the opening is 64px at most and any other heading 44, on a
   phone 44 and 32, all at weight 500, and the site's tests hold that. Never set something larger to
   fill a space: take the space away.
6. **Every size.** The desktop from its smallest window (960 by 640) to a 4K screen, the website from
   320 to 3840 wide, on a phone lying down and in a low laptop window, in Chromium, WebKit and
   Firefox. Nothing is cut, covered, wider than its window or lost in the middle of a large one.
   What a press brings (a review, a refusal, a result) comes into view by itself: `bringIntoView` in
   `lib/hooks.ts` does it, and a check asks with `scripts/whole.mjs`. A `role="alert"` that comes
   into a dialog needs nothing for it: `Modal` brings each of them into view. Where a list goes under
   a head or over a foot that stands still, `markEdges` (`lib/edges.ts`) shows a hairline there for
   as long as it does. A Windows screen at 125, 150
   or 175% lays the page out in its own pixels, and so does a Chromium started with
   `--force-device-scale-factor=1.5` (and `viewport: null`). Playwright's `deviceScaleFactor` only
   enlarges the finished page: its edges on half pixels let through lines no real window shows. The
   windows of Linux and macOS are drawn by an engine no browser check here drives. It reads the 0% in `flex: 1` as no
   height in a column that is as high as what is in it, and Search showed no results there: such a
   part is `flex: 1 1 auto`, and `check-layout.mjs` asks for it. On a Mac the window's own three
   buttons lie over the page at its top left and take every press there; the same check lays them
   over each view and lets nothing stand under them. Nor does it let anything lie below the
   window's foot: the window's own page never scrolls, so a pointer cannot get there. After a large
   change, look at those two windows as well ("Looking at it from Windows" under Linux, and under
   macOS, below), and at the engines of older Macs and iPhones ("Older engines", below).
7. **Nothing moves by itself.** A view opens before its answers are here, and what an answer
   brings must not push aside what a person is already looking at. What the window knows is there
   from the first frame: the preferences it read last (`setupApi.last`), how the account stood,
   whether answers can be read aloud. What is opened again starts from what it showed and is read
   again behind that (`lib/last.ts`: a chat's repository, a project's board, a message's pictures).
   A chat's header asks nothing by itself: whether there is a browser, a device and a game is asked
   as the window opens (`ChatsScreen.tsx`), and what this chat's folder can run while the chat is on
   its way (`lib/chat/ahead.ts`). A button that comes later moves the others along (`headerIsWhole`
   in `check-chat.mjs`).
   The rest is waited for, not made room for: a page of Settings, a dialog and a surface over the
   window are laid out at once and drawn when their parts have their first answers, a frame or two
   later and never more than 150 ms after the first frame they could be drawn in, which a slow
   computer reaches late (`components/whole.tsx`). A part says `useWhole(ready)`,
   `<Awaited>` stands where one is still to come, and a dialog that asks by itself gives its
   `Modal` `waits` and asks at once (Search used to wait for a pause in the typing before anything
   was typed). Meanwhile what a page was opened at is held in view (`lib/keepInView.ts`).
   What only the network knows stands last, with nothing under it. A chat's words wait the same way
   for the pictures and files that stand over them, and a sent picture's place has its shape before
   the picture is here (`ChatImage.width` and `height`).
   In a chat a row that changes its height needs nothing for this: `VirtualRows.tsx` watches every row
   that is mounted and places the others in the same frame, and where a row glides open or shut the 8px
   under it glide too (`data-reveal`). At most 40 rows of a stretch glide, and the rest are there at
   once: rows without a height would all count as in view, and a thousand of them would be mounted.
   `check-chat.mjs` asks it of every frame (`rowsGoAlong`).
   What a press opens there comes under the line that was pressed, and that line stays. Where the
   list goes meanwhile is worked out in `lib/chat/opening.ts`, for the app and the remote page
   alike: from the place of the line in its part, from how much came after it and from whether its
   reader followed the end. `StickToBottom` lets go of the end for that (`hold`) and takes it up
   again once the log stands there. What opens something is a `summary` or carries
   `aria-expanded`; a button that shows more in its own place carries `data-more`.
   `check-chat.mjs` asks for this in every frame (`pressedLineStays`), and `remote-ui.mjs` on the
   phone's page (`keepsItsEnd`).
   What moves a long chat goes by `LogMoves` (`lib/stick.ts`). A jump draws the rows of the place it
   goes to and is there in one step, and before a page key scrolls, the rows it brings are drawn. That
   scroll is the browser's own, and nothing writes a place while it runs: Chromium goes what is left
   of the way from there, and a Mac stops there. So a jump asked for meanwhile waits until the log is
   at rest (`lib/ownScroll.ts`), and a key pressed while it waits goes on from there in the same step.
   On a Mac a page only asks the system to scroll, and macOS 26 forgets
   it when the content changes at the same time, so the chat goes on asking until the system answers
   or its reader moves it, who always goes first (`lib/askAgain.ts`). `check-chat.mjs` asks for this
   (`longChatMoves`, `readerGoesFirst`); what the window of a Mac shows meanwhile no script in the
   page can tell ("macOS", below).
   Nor does a scroll bar move anything. On Windows it takes 12px of what it scrolls, and as a chat
   grew past its pane its words went to the left, away from their message box. A scroller whose bar
   may come while it is open has `scrollbar-gutter: stable` and `--ui-bar` less padding on that side
   (`lib/scrollBar.ts` measures it). Chromium hides its bars from a check, so `check-panes.mjs`
   starts one that shows them.
   A dialog keeps its top for as long as it is open (`chat/dialogPlace.ts`), so whatever comes in
   it comes under what was there, and its foot glides to another height by itself. One that changes
   a lot takes `.g-dialog-stepped`, which opens it near the window's top, where it has the room. A
   page over the window (`OverlayPanel`) goes from tab to tab the same way, and a menu or a list that
   is open meanwhile goes along with its button (`lib/along.ts`).
   What still shows the last choice while the next one is read takes no press: `inert` on it changes
   nothing to look at, and nobody saves one project's words into another's file.
   That something is coming is said only once it is long enough to wonder about: `.g-slow` where
   the words have their room in any case, `useLasting` where they would bring it. A line that comes
   or goes while a program starts lies on its terminal, not above it: above it the terminal changes
   size, the program is told, and a shell writes its prompt again.
   What an agent asks for is shown whole, wherever it is shown: `asked()` (`src/lib/chat/asked.ts`)
   says what a request's title and input are for the desktop and the remote page, `askedContent()`
   what came along with it, `askedPrompt()` what a question's words are; an answer's label goes
   through `seen()`, and where a change's two texts read the same, `unseenChange()` in
   `src/lib/diff.ts` has the words for how they differ. A field may be missing only where the card
   says it in full elsewhere, and a title says it only by the field's name, never because the two
   read alike: beside a command the agent's own words for it (`description`, `reason`), alone what
   only names a thing (`path`, `url`, `query`). The agent writes those words: a command it calls
   "true" would otherwise hide `dangerouslyDisableSandbox: true`. A bot reads by the same rule
   (`command.rs` in `ghost-remote`), and so does the iPhone app (`Asked.swift`), held to the goldens
   `write-goldens.mts` makes of these. The cases to look at are in `src/dev/requests.ts`:
   `?preview=permission&ask=script` here, `&view=chat-asking&ask=script` on the remote page, or
   `terminal`, `windows`, `rule`, `rules`, `sandbox`, `hidden`, `cut`, `edit`, `ends`, `line`.
   Its answers are held at the card's foot for as long as 120 pixels of it are left to read
   (`RequestDock.tsx`), and what went wrong with one (`&refuse=answer`) is said in their row, over
   them.
   What an agent, a bot or a page's script wrote is read with `json_line::read` (`ghost-drivers`),
   never with `serde_json::from_str`: a program that cuts a text inside an emoji sends half of one,
   which Rust refuses with the whole line. What the window cuts and sends on it cuts with `cutAt`
   (`src/lib/format.ts`), never with `slice`, so as not to make one.
   What marks the focus with a fill or a shadow takes `outline: 2px solid transparent` too, never
   `none`: Windows' high contrast draws neither of the two, and that outline it does. So does the
   row a field points at while it keeps the keyboard (a search's, a `Select`'s, the `/` and `@`
   menus'). A text field takes `outline: 2px solid Highlight` under `@media (forced-colors: active)`
   instead: over a field an outline, a clear one too, puts the words painted after it in a layer of
   their own, which Chromium draws without ClearType. `check-styles.mjs` refuses a ring that is taken
   away while the same sheet gives none, on the part or on the box around it by
   `.box:has(.part:focus-visible)`. It lets `:focus` alone pass, which is for what only a script
   focuses, and it cannot see the rows a field points at.
   The same goes for everything else a shadow or a fill says. In high contrast the hairlines and the
   tokens that mark take the person's own colours (the end of `tokens.css`), and the rest is said
   once for each kind, at the ends of `graphite.css` and `shell.css` and in the website's own
   sheets. A part whose edge is a shadow is on a list that gives it a line. What is chosen is on the
   one list that fills it, by the attribute that tells a screen reader so, or by name. A dot, a bar
   or a sign that is an element of its own is among the marks (a pseudo-element always is), and how
   it stands is a shape, since there is no green, amber or red. A picture keeps its colours with
   `forced-color-adjust: none`. So a new part is one name more on one of these lists:
   `check-styles.mjs` says when it is on none, and `check-appearance.mjs` reads the painted dots of
   Settings, a chat, a menu, a dialog, a request and a meter. The first asks for the very state: a
   line that is always there does not tell a choice, and one for a wide window or for one place
   counts nowhere else. A red or an amber mark needs its shape, and words on a fill of the accent
   keep both inks with `forced-color-adjust: none`. What lies over something chosen without being
   in it, as an open chat's menu button does, it cannot see: name that on the list yourself. Look at it in the white scheme and the
   black one (DevTools, Rendering, `forced-colors`), with the app's look the other way round too.
   Nor does anything arrive twice. A browser plays every entrance again as soon as a hidden part has
   a box: what gives its place to something else and comes back stands in a `Kept`, or asks
   `useComeBack` (`components/Kept.tsx`), and so is there as it was. A part whose status changes keeps
   its key, or React builds a new one that arrives again: the empty chat, the working line. A list that
   grows in its middle or is corrected gives its parts the key of their place, not of their words
   (the words of a dictation). `check-calm.mjs` (`?preview=calm`) walks a chat through stopping,
   starting, working, connecting again and Settings and back, and counts every entrance that plays,
   every element that is replaced and every pixel that moves: none may.
   A fixture answers at once and shows none of this. `&late` (`src/dev/late.ts`) answers as late as
   the app does, and `&late=700` later still, in the fixtures of Settings, the tour, a chat's
   history, fork and retry, a project's page, Git, the project's tools, deleting data and removing
   a workspace. And what the app takes away, its fixture takes away too: the install sheet's kept the
   button that held the sheet, and hid that in the app the sheet was gone before it had said how the
   install went. `check-settings-navigation.mjs` and `check-opening.mjs` ask in every frame whether
   anything is laid out elsewhere than it was, the second with `--only dialogs` of the dialogs and
   the pages over the window alone. Such a check reads its frames with `scripts/painted.mjs`: a
   reader called by `requestAnimationFrame` alone also sees what the page's own observers put right
   before the frame is painted, and nobody ever saw that. The engine's own `layout-shift` entries, which the development
   build's window gives over DevTools, are a first look and no verdict: they also name what was laid
   out but not drawn yet.
8. **Both looks**, Ghost Light and Ghost Dark. Light is not dark inverted: look at each. In light
   the panes are pure white and nothing behind the window shows; in dark the sidebar stands on the
   window's glass. `check-look.mjs` (`look-1` to `look-3`) opens every surface that
   `scripts/surfaces.mjs` lists in both and reads in Chromium what is really painted: it refuses a
   grey with a tint, a corner off the five, a third shadow, a control off the heights, an edge round
   a fill and a card in a card. In both engines it refuses a round button whose glyph is more than
   0.75px off its middle: the message box's "+" stood 6px to the right of it for five weeks, because
   its button took over the padding of a pill. A button of one glyph that opens a panel is a
   `Popover` with `round`, which has none.
   **A new part gets its line in `surfaces.mjs`, one for each state it can be in**,
   and is in the pictures of `shots.mjs` from then on. A fixture that is a page of its own
   (`scripts/fixtures`) imports `src/dev/alone.ts`, or it wears light whatever it is asked for.
9. **The ghost is not a part to sprinkle.** It is the flat logo, alive, in the places
   [visual-language.md](design/visual-language.md#the-living-ghost) names: never in a row, a
   control, a transcript or as a loader. An empty page gets a drawing with the ghost in it
   (`components/art/Drawings.tsx`).
10. **Keyboard and focus.** Everything is reachable, and focus shows. A key pressed in a pane beside
    the chat, or meant for a mode (Annotate, pointing at the game), never reaches the agent: Escape
    in the chat stops its turn. A mode takes Escape with `useModeEscape` (`lib/hooks.ts`), which
    works wherever the keyboard is, and what may stop the turn is decided in one place
    (`lib/chat/turnEscape.ts`): never a press that something else took, nor the one straight after
    it, counted from when what it closed was seen to be gone. The keyboard goes to a web page only
    through what the person does in Ghost's own window, never because the page asks, and never while
    they type in the chat. A page of the browser is a
    window of its own and keeps the keyboard when it is hidden, so what opens in front of one takes
    the focus: `BrowserPanel` then asks the keyboard back for it. A list that Enter picks from never
    offers what was found for other words: what was found carries the question it answers, and until
    the answer is there only the rows that show what is typed stand (`lib/typed.ts`). Emptying the
    list in an effect comes a moment after the letter, which is too late for a quick Enter, and
    makes it blink. An Enter faster than the list is drawn is kept until its words are answered.
    What gives a view the keyboard or its place in a scroller runs as the view appears
    (`useLayoutEffect`), never a frame later: what is typed in between is lost. While a chat is on
    its way, or has no message box yet, the keyboard waits in a field nobody sees
    (`components/chat/TypingAhead.tsx`, `lib/typing.ts`), and what is written there goes into the
    draft of the chat it was written for. Never read keys one by one in its place: an accent, an
    input method's word and a paste are not keys. Where no message box can come, the button that
    asks again is a `TypingAgain`: it wears the ring, and Enter presses it from the field. What
    answers to Enter or Escape beside a text field asks `composing` (`lib/composing.ts`) first: that
    key can be an input method's, and on a Mac only its number says so. The system corrects no field
    of one line (`lib/oneLine.ts`); a box of prose keeps what the person set, and a box of paths,
    arguments or commands says `spellCheck={false}` itself. A ring runs around its control, and
    whatever cuts its children cuts the ring: a control that fills its box, or stands at the edge of
    one that scrolls, wears it inside (`outline-offset: -2px`). To see one, press a key first: until
    then Chromium shows none for a focus that code gives. A dialog that a click opened, or that came
    by itself, holds its first ring back until a key is pressed (`showDialog` in `chat/Modal.tsx`).
11. **Motion moves, fades or scales, and has a still form.** Nothing changes layout as it moves, but
    for a fold's one row and a dialog's height, and nothing dense fades over something dense. A list
    whose rows come and go stands beside a `MakeRoom` (`components/MakeRoom.tsx`), so the other rows
    glide to their places. What is moved from code goes by `send` (`lib/send.ts`), never by `animate`
    itself: Chromium can otherwise leave it dead to the pointer and the keyboard once a dialog has
    been open between two of its ways. The style gate refuses the bare call. What moves stays whole
    and readable under reduced motion. After a change to how the app moves, set
    `node apps/desktop/scripts/measure-smooth.mjs --label after --against before` against a run
    from before it, on a quiet machine: with the processor slowed to a quarter it counts the late
    frames in a dozen things a person does all day. CI does not run it, since a shared runner's
    frames say nothing. The style gate refuses what once made every small change style much of the
    window: a `:has()` whose last part names nothing (a bare tag or any element), one on the page
    itself (`:root`, `html`, `body`, `main`) that styles something else, where the part that changes
    says so in an attribute instead, a `* + *` between the children of a part, where each child is
    asked instead (`.rows > :where(:not(:first-child))`), and a `::selection` of its own on the page
    or on every element: the part that holds the words has it and hands it down, and only the engines
    that do not hand it down get it for all, under `@supports not selector(::scroll-button(*))`. A
    marked colour is a hair short of solid, for WebKit thins a solid one. It also refuses a
    `::before` or `::after` inside `:is()`, `:where()`, `:not()` or `:has()`, which a browser leaves
    out without a word. And WebKit eases a drawn part that has just come to be from fully seen: one
    with a transition stands in both states, hidden by its style in the one that does not show it.
    **Only what changed is drawn again.** A part that stands beside a chat at work is wrapped in
    `steady` (`lib/steady.tsx`), for which a new function under an `on…` name is no change, and takes
    the chat's store rather than its state. A list worked out anew each time goes through `useSame`. A
    menu draws what is in it with its first opening (`chat/Popover.tsx`), so a check asks for it once
    it is open. The chat's frames change its state at once and its view once in each refresh of the
    screen, so a check waits for what is drawn (`waitFor`) after a press. What counts time takes
    `useClock`, what moves in steps the step clock (`packages/ui/src/frameClock.ts`), and what has to
    look where something stands `keepLooking`: all of them rest in a hidden window, which a check
    imitates with `hideWindow` (`scripts/hidden.mjs`). Chromium lays a column out twice, first at the
    height of what is in it: what a part hides by its height keeps its box all the same. And no
    command that touches the disk runs on the window's own thread, which stops the window for as long
    ([native-shell.md](native-shell.md#the-windows-own-thread)).
    The chats stay mounted, hidden, behind Settings, and a hidden view measures everything at
    nothing: what measures itself asks `laidOut` (`lib/laidOut.ts`) first and keeps what it knew.
12. **Make it findable.** A new row is in Settings' search (`settingsIndex.ts`), a new action in
    the command palette where it fits, and a new thing people see has its tour stop (above). A
    page shown only while an experiment is on keeps its rows in search: while the experiment is
    off they lead to its switch (Software Factory's do), and its tour stop names the experiment
    (`experiment` in `stops.ts`) so the tour offers it only while it is on.
13. **Look at it.** Open the state in a `?preview=` fixture (or the website's dev server) in Ghost's
    own browser and compare it with the references. To see everything at once,
    `node apps/desktop/scripts/shots.mjs --label after` pictures every preview surface into
    `target/shots/after` (`--themes dark,light`, `--size 960x640` for the smallest window, `--only`
    for a few), and `node apps/desktop/scripts/diff-shots.mjs before after` sets two runs against
    each other, so a surface nobody meant to touch shows up. Take the second set twice first: live
    states and clocks differ between any two runs. The phone's remote page has its own fixture on
    the website's development server, `/remote?fixture&view=` with a state (`empty`, `away`,
    `unpaired`, `ended`, `pair`, `chat`, `chat-empty`, `chat-factory`) and `&appearance=light` or
    `dark`. The iPhone app is pictured on GitHub's Macs: `ios-app.yml` with
    `screenshots=true` ([ios-app.md](ios-app.md), "Checking it"). A change that was never seen drawn
    is not finished, whatever its tests say.
14. **On the website**, check that the page follows the device appearance as it changes. Give
    each part one viewport, use neutral stages and light app captures, and keep one filled button
    in view. Check for horizontal overflow, test without JavaScript and verify that reduced motion
    stops the animations.

The tour stop and the changelog line below are part of the same habit: a feature is introduced
and announced when it lands, and it looks finished when it lands.

## The website

**Hard rule, 28 December 2026.** Every new, changed, renamed or removed feature and every
other user-visible app change includes the corresponding website update in the same change.
Update the affected pages, descriptions, examples, tour and images. Verify the local website
against the app before calling the work done. The owner's legal text stays untouched.

Keep these parts in sync with the app.

- **The film** (`apps/web/app/home/Film.tsx`): one working day in the app, in eight chapters, from
  the window with its chats to searching for New chat and choosing an agent. It is cut from the app itself. When a
  surface it passes through looks or works differently, take it again:
  `node apps/web/scripts/product-images.mjs --only film`. The script works `?preview=film` through
  its own controls, photographs what each step changes, then lays the parts over one another as
  the page does and compares the result with the whole window, dot for dot. What is said of each
  chapter is in `home/film-story.ts`.
- **Agent handoff** at `/#agents` uses `apps/web/app/home/Agents.tsx`. Each agent continues the
  same command menu task in Ghost Light. When the chat or agent list changes,
  check the shared plan and each agent's reply in the browser.
- **The link cards** (`--only og`): the opening in miniature, for the site and for GitHub.
  `node apps/web/scripts/readme-images.mjs` takes the README's pictures, light and dark.
- **Product illustrations.** Check the handoff, Software Factory, the phone and the feature
  illustrations against the app. These use HTML, SVG and CSS. The site checks the desktop
  light tokens (`--m-*` in `styles/base.css`) against their sources in
  `packages/ui/scripts/drawn-app.mts`. Check shapes, copy and controls in the browser.
- **Its lists.** Keep the agents (`home/Agents.tsx`), the tour, the feature catalog and the FAQ
  current. When a feature changes, update `apps/web/app/feature-catalog.ts` and its related
  steps. The homepage keyboard, search and directory all read that catalog. Include a distinct
  symbol for each key in `home/FeatureMark.tsx` and preserve existing bookmarks.
- **What it claims.** The lines on games, remote access, sign-ins and approvals, the plans named
  in the FAQ (`home/Subscriptions.tsx`;
  [where each is from](design/checkpoint-2026-12-22-site.md#the-plans-it-names)), the systems on
  the download page, and the Ghost Plus pages. When what is true changes (a system, a limit, a
  price), the sentence changes.

Every picture is the app itself on public fixtures, never a private session: in light, saved
without loss, at each density a screen needs, and never enlarged. The scripts start the desktop's
preview by themselves, or take `--server <address>` of one that runs; `--out <folder>` writes to
another folder to look at first. `apps/web/scripts/studio.mjs` is what they share,
`opening.mjs` draws the opening for the cards and the README, and the
[website's README](../apps/web/README.md) says how the pages are built and checked. The Worker
carries every public file inside itself, so there is a ceiling on them
([its README](../apps/web-worker/README.md)).

Three things once cost it frames, and none of them shows in the code that has it (the style gate
refuses the first):

- **A `:has()` on `main`, `body` or `html`** that is there to style something else
  (`main:has(.btn) + footer`) makes Chromium style the whole page again at every small change below
  it. A page says such a thing itself, with an attribute on its `main`: `data-layout` for its kind,
  `data-acts` for a filled button of its own.
- **Something heavy that fades in.** A browser draws nothing ahead that cannot be seen yet, so the
  whole phone was drawn in the one frame its fade began. It rises solid now.
- **A bare `::selection`** makes Chromium style every element as one page begins to fade into the
  next and again as it ends. It hangs on the body, which hands it down, and on every element only in
  the engines that do not (`styles/base.css`).

Two things stand on the root of every page before its scripts have come, and a new page needs both.
The first script in the head writes the visitor's system there, so what names it (`ForSystem` in
`platform.tsx`) is right from the first frame. And `data-foot` says which colour the foot has
(`styles/footer.css`): Safari on an iPhone floats its bar over the page and shows the ground behind the
page under it, so in the lower half of a page that ground has the foot's colour.

The remote page is light or dark as its computer is, follows the phone until one has said so, and
brings two things of its own. `remote/lastLook.ts` keeps the look of the computer it opens with, and
the first script on the page puts it on the root, so a dark computer it knows is never white first.
And `--remote-ground` (`styles/remote.css`) is the ground of the screen in front, on the root, the
body and the page, for Safari's bars: a new screen with a ground of its own sets it there, never on
itself.

When the site should change, it changes in the same pull request or the one after, to the
standard in "Looks" above. When nothing on it is touched by the change, nothing is done.

## Version

`VERSION` (three numbers, `major.minor.patch`) is the version Ghost is published as. A pull request
that changes the app (the same paths as a changelog line: `apps/desktop`, `crates`,
`packages/ui`, the lockfiles and toolchain files) raises it in the same pull request, by how big
the change is (owner, 23 November 2026):

- **A big feature** raises the minor number and sets the patch to 0: `0.2.4` to `0.3.0`.
  Something a person would notice and that is worth telling people about: a new capability, a
  new surface, a change to how a whole flow works.
- **A small change or a fix** raises the patch: `0.2.4` to `0.2.5`.
- The major number moves only when the owner says so (`1.0.0`).

A pull request that only touches the website, the docs, the tests or the release tooling leaves
it alone; the tests include `*.test.*` files, the crates' `tests/` folders, the browser checks
(`apps/desktop/scripts/check-*.mjs`) with the helpers they share, and the previews a development
server shows (`apps/desktop/src/dev`), none of which ship. One `pnpm-lock.yaml` serves every
workspace, so a change to it that only moves what the website, its Worker, the relay or the design
lab depend on (a font for the site) is not a change to the app either: the check reads which
workspaces a lockfile change is for. A build is made when a piece of work is finished, not on
every merge, so pull requests gather into one release: once main's `VERSION` is above the last
published version, a pull request may leave it as it is, and raises it further only when it is a
bigger change than what was already raised (a big feature after only small ones). The published
version is what main holds when the build is made. `pnpm lint` runs
`.github/scripts/check-version.mjs`, which refuses a branch that changes the app without a raise
where one is due (it reads the published versions from the `v*` tags), and Publish refuses one at
build time.

## Changelog

The changelog is for the app only (owner, 21 November 2026: "change log is just for the app").
A pull request that changes the app, meaning what ships in it (`apps/desktop`, `crates`,
`packages/ui`, or what it is built with), adds its line to [CHANGELOG.md](../CHANGELOG.md) in
the same pull request. A pull request that only changes the website, the docs, the tests, the
release tooling or the repository's own setup adds no line. A change to both describes only the
app's part. The line goes under `## YYYY-MM-DD` for the day it merges in US Eastern time (the owner's
clock; 18 November 2026, after evening merges showed under the next day because the days were
UTC), newest first, and ending with its link,
`([#N](https://github.com/itscool2b/ghostADE/pull/N))`. Open the pull request first to learn its
number, then commit the line. If it merges on a later day than planned, move the line. Check the
day with `node .github/scripts/check-changelog.mjs --dates` right before and right after the
merge: it compares every line's day with the time GitHub recorded, and wants a line whose pull
request is still open under today's Eastern day, so a line written before midnight and merged
after it is caught.
`pnpm lint` runs `.github/scripts/check-changelog.mjs`, which checks the dates, the order, the
links, that each pull request appears once, and that no line runs past 600 characters before its
link.

Write the line in simple English about what changed for the person using Ghost (owner, 16
November 2026: the changelog is to "speak in English, simple English, about functionality changes
in Ghost"). The reader uses the app and may not be a programmer:

- **Headline first.** The words up to the line's first colon or full stop are the headline: a plain
  statement of the change, about twelve words at most. Then one to three short sentences of detail,
  and no more. Most lines stay well under 400 characters. The line is also what people read in the
  app: after an update, What's new opens on every line they have not seen, the headline in ink as
  its title and the detail in grey under it (`apps/desktop/scripts/whats-new.mjs`).
- **Short everyday words and short sentences.** Say what the app does differently now: "message
  box", not "composer"; "the chat shows", not "the transcript renders".
- **No internal names.** No crates, files, functions, style names, protocol names, test names or
  build tools. Names the person sees are fine: Claude Code, Codex, Settings, MCP servers, Windows,
  Mac.
- **Internal work on the app says so plainly.** A change to how the app is built or packaged
  opens with "Behind the scenes:" and says what it was for, such as "Behind the scenes: the Mac app
  builds again." Never invent an effect the person would not see.
- **Plain punctuation.** No em dashes, no emoji and no marketing words.

The website's changelog page is built from this file (`apps/web/scripts/changelog.ts`), and every
push to `main` redeploys the site, so a merged line is public within minutes (owner, 10 November
2026: the changelog "updates on the website as well"). The page groups
the days by month and shows a line's words with its pull request's number as a link to it (since
5 December 2026; the number was plain text while the page dated from the private repository). The
headline is set in ink and the rest of the line follows it as the body.

## Terms and Privacy

BASH.AI LLC publishes Ghost's Terms of Service and Privacy Policy (owner, 25 November 2026). Since
30 November 2026 the owner edits and publishes both on the site's admin page, onghost.dev/admin
([admin.md](admin.md)), without a pull request: a material change takes a new version there, which
installed copies read from `/api/legal` and ask their person to accept. The site was built with
`apps/web/app/legal/terms.md` and `privacy.md`, shown at onghost.dev/terms and /privacy until the
owner's first publish; change them only with the owner's approved wording. In the app, `apps/desktop/src/lib/legal.ts`
holds their version (`LEGAL_VERSION`: the effective date, with a number after it when a second
version takes effect the same day). Setup's Welcome page says that continuing accepts
them, and a copy that has not accepted the current version shows one notice with both links until
OK (both documents promise an in-app notice for material changes). For a material change, update
the documents' date and `LEGAL_VERSION` together in the same pull request. The owner's files
arrive with a top heading (`# Terms of Service`); the pages draw their own title, so leave that
one line out and change nothing else. Settings > About links
both and carries the copyright line, as the website's footer does. `LICENSE`, the workspace's
`authors` and the bundle's copyright name BASH.AI LLC; third-party notices keep their own.
Previews count as having accepted; `&legal=new` shows the notice.

## Getting a change into the installed app

On Windows, `apps/desktop/scripts/host-upgrade.mjs` replaces the installed app with a local build
and keeps the previous one. It runs from the repository root as
`pnpm --filter @ghost/desktop host-upgrade <command>`.

1. Build the installer with `pnpm bundle`. It lands in
   `target\<target triple>\release\bundle\nsis\` or `target\release\bundle\nsis\`.
2. Commit and push the branch, so nothing depends on the worktree surviving.
3. Arm the install from the chat: `host-upgrade install --after-exit --installer <setup.exe>`.
   It returns at once. The waiter runs outside the app's job (started through WMI), from copies of
   the script and the installer in `%LOCALAPPDATA%\ghost-upgrades` (`o7-upgrades` or
   `auracode-upgrades` on a machine set up under an earlier name). It waits up to 30 minutes
   (`--wait`) for Ghost to quit.
4. Quit Ghost. The waiter moves the installed files in `%LOCALAPPDATA%\Ghost` into a
   snapshot and leaves the folder empty for the installer. Smart App Control checks a copied
   executable again and may block it, so the snapshot keeps the very files it already allowed, and
   a restore moves them back. The waiter runs the installer in update mode (`/P /UPDATE`, as the
   updater does), which keeps the data folder (`src-tauri/windows/hooks.nsh`); the registration
   stays in the registry, so the installer treats the empty folder as an update. The exit code is
   not taken as proof: the waiter checks that `ghost.exe` was written and logs its size and
   hash next to the previous build's. Then it starts Ghost again. If the binary is missing,
   Windows refuses to start it, or it is not running 20 seconds later, the waiter restores the
   snapshot and starts that. A launch error is logged separately from a build that started and
   exited. If the restored app also cannot start, its files remain restored and that error is logged.
5. In the reopened app, chats that were running show their interrupted turn and Resume. An agent
   that keeps its own sessions, such as Claude Code, continues the same conversation, because its
   driver resumes by session id. Then check whatever only the installed app can show, such as the
   project-memory helper, worktree creation and the instruction files a new chat copies.

`host-upgrade status` shows the installed build, whether it runs, any armed install, the snapshots
and the last log lines. `host-upgrade cancel` disarms. The waiter keeps the three newest snapshots
(`--keep`). Without an agent, quit Ghost and run `host-upgrade install --installer <setup.exe>`
from a terminal.

## When the new build is broken

- **It does not start, or exits at once:** the waiter has already restored the snapshot.
- **It starts but misbehaves:** quit it and run `host-upgrade rollback` from a terminal outside
  Ghost. That restores the newest snapshot, or the one `--snapshot <name>` names.
- **The restored app says the database is from a newer Ghost:** the new build migrated it. Run
  `host-upgrade rollback --restore-database`. ghost-core backs a database up before every migration
  (`profiles\<id>\backups\aura.db.v<from>-<millis>.bak`). This puts back each database as it was
  before its first migration since the snapshot, and keeps the migrated one next to the backups as
  `<database>.rolled-back-<millis>`. Chats changed after the upgrade are only in that kept copy.
- **No working Ghost at all:** run Claude Code or Codex in a terminal in the main checkout, fix
  forward, build an installer, and run `host-upgrade install` from that terminal.

The snapshots and the log (`upgrade.log` in that upgrades folder) are outside both the
install and the data folder. Neither an upgrade nor an uninstall removes them, and a later session
can read the log to see what happened.

## Linux

The installed app is an AppImage: `~/Applications/Ghost.AppImage`, a link to a versioned file
beside it (`Ghost_0.1.0_amd64.AppImage`), which the desktop entry starts. The development
build's folder is `~/.local/share/dev.onghost.desktop.dev`, by the same rule as elsewhere.

**Toolchain.** Rust through rustup (`rust-toolchain.toml` picks stable with rustfmt and clippy),
pnpm 12 (`mise use -g pnpm@12`, or corepack), Node from the supported range, CMake (dictation's
`transcribe-cpp-sys` builds with it; `mise use -g cmake` without root) and Tauri's system
packages; on Arch: `webkit2gtk-4.1 base-devel curl wget file openssl librsvg`. An AppImage build
also needs GStreamer's base and good plugins and `patchelf` (see "Sound and video" below); on
Arch: `gst-plugins-base gst-plugins-good patchelf`.

**What an agent's shell sees.** The AppImage's launcher points `LD_LIBRARY_PATH`, `PATH`,
`PYTHONHOME`, `PERLLIB`, `XDG_DATA_DIRS`, `GIO_MODULE_DIR` and others into its mount
(`/tmp/.mount_auraco…`). Ghost strips them before it resolves the agents' environment
(`strip_launch_context` in `crates/ghost-process/src/env/mod.rs`), so an agent's `node`, `git`,
`python` and `cargo` load the system's libraries, not the image's. Ghost's own helpers that
agents start (project memory, browser, mobile) run through the image's `AppRun`, which sets the image's
library path again for them alone (`helper_program` in `crates/ghost-core/src/paths.rs`). An
installed build from before that fix leaks the launcher's variables: there, `node` fails with
"version `LIBFFI_CALL_PLAN_8.4' not found", `python3` with "No module named 'encodings'" and `git`
warns about `libpcre2-8.so.0`. Until such a build is replaced, start each command line with
`env -u LD_LIBRARY_PATH -u PYTHONHOME -u PYTHONPATH -u PERLLIB` and put the system's folders
first on `PATH`.

**Testing next to the running app.** `pnpm tauri build --debug --no-bundle` from `apps/desktop`,
then `target/debug/ghost`. It opens the development folder, is titled `Ghost dev` and runs
beside the installed app. Never stop Ghost by name (`pkill ghost`): the installed app's
process has the same name. Stop the PID you started. A plain `cargo build` or `cargo test` writes
`target/debug/ghost` again without the page built in (it loads the Vite dev server's address
and shows an empty window when none runs), so build with the Tauri command again before starting
it.

**Looking at it from Windows.** WSL opens the same build on a screen of its own:
`Xvfb :77 -screen 0 1440x900x24`, then `DISPLAY=:77 GDK_BACKEND=x11 GHOST_DATA_DIR=<a new folder>
target/debug/ghost`, and `import -window root` pictures it. Without `GDK_BACKEND=x11` it opens on the
person's own desktop. A preview surface needs no Rust: a small GTK window with a `WebKit2.WebView`
(`python3`, `gi`, WebKit2 4.1) draws a built copy of the fixtures in the engine the window has.

On NVIDIA's driver under Wayland the window used to close as soon as it opened ("Error 71
(Protocol error) dispatching to Wayland display"): the driver puts the window's surface under
explicit sync once WebKitGTK's GPU renderer draws to it, and GTK 3 then commits a frame without an
acquire point ("Missing acquire timeline"). The app runs itself again with
`__NV_DISABLE_EXPLICIT_SYNC=1` there, unless that variable or `WEBKIT_DISABLE_DMABUF_RENDERER` is
already set (`keep_gpu_rendering_on_nvidia_wayland` in `apps/desktop/src-tauri/src/main.rs`). Do
not reach for `WEBKIT_DISABLE_DMABUF_RENDERER=1` instead: it also stops the error, but WebKitGTK
then paints on the CPU and copies every frame, and a chat scrolls at 21 frames a second where the
GPU renderer holds 60.

**The browser beside the chat on Wayland.** wry's child webviews are X11 child windows, so the
browser used to be unavailable on Wayland. There its pages are now GTK widgets: at startup, while
the window is still hidden, the app's own page moves into a `gtk::Overlay`, and each live tab's
WebKitGTK view joins it as an overlay child in a holder of exactly the panel's rectangle
(`apps/desktop/src-tauri/src/browser/gtk_layer.rs`). X11 keeps the child windows. The holder is
the page's size on purpose: GDK draws the app's page with OpenGL and uploads, every frame,
whatever GTK draws over it, so one layer across the whole window cost the main process 75 to 95 %
of a core for a small animation at 60 frames a second. The empty overlay, and a page in its
holder, cost nothing over the baseline (about 47 % with and without, three quiet rounds each;
that baseline is GTK 3 presenting a 4752x2600 frame, and forcing GDK's software path,
`GDK_GL=software-draw-gl`, takes 100 % and halves the frame rate, so the fast path is in use).

**Sound and video (GStreamer).** WebKitGTK plays media through GStreamer, and a page process that
needs a GStreamer element it cannot find aborts. On 17 November 2026 every page with sound or video
took its process down in the installed AppImage ("GStreamer element autoaudiosink not found", then
SIGABRT inside `WebKitWebProcess`): the image carried GStreamer's libraries but no plugins, and its
launcher (`AppRun.wrapped`) set `GST_PLUGIN_SYSTEM_PATH_1_0=$APPDIR/usr/lib/gstreamer-1.0:`, a
folder the image did not have, which also hid the system's plugins. The window's own page was at
the same risk, since Settings' Sounds play through Web Audio.

- **At startup** (`apps/desktop/src-tauri/src/browser/media.rs`) Ghost looks for the plugin
  files WebKit's media cannot do without (`coreelements`, `app`, `audioconvert`, `audioresample`,
  `autodetect`, `playback`, `typefindfunctions`) in the folders GStreamer will search, by its own
  rules: `GST_PLUGIN_PATH_1_0` (else `GST_PLUGIN_PATH`), then `GST_PLUGIN_SYSTEM_PATH_1_0` (else
  `GST_PLUGIN_SYSTEM_PATH`), else `~/.local/share/gstreamer-1.0/plugins` and the system's folder
  (Debian's multiarch folder, `lib64`, then `lib`). It never starts GStreamer in its own process
  for this. The log says what it found: `GStreamer's plugins are here` or `GStreamer's plugins are
  not usable here ... missing=[...]`.
- **Where they are missing**, every browser tab and the window's own page start with Web Audio,
  media, Media Source, media stream, WebRTC, encrypted media and media capabilities off, set before
  their first load (tabs load only after their settings; the window's page is reached in setup,
  before its first document). Where they are there, WebKit's defaults stay. `app_info` carries
  `media: false` and a sentence naming the packages for the distribution (`os-release`); Sounds
  stay silent, Settings > Sounds says why and waits, and the browser panel says it once per device.
- **A page process that ends** (a crash, or out of memory) shows "This page stopped working." with
  Reload, on Linux (`web-process-terminated`, handled on the main loop's next turn) and on macOS
  (wry's content-process-terminate hook), as on Windows. A Linux tab whose page ends twice within
  30 seconds reloads with media off, and the panel says so. The window's own page reloads with media
  off after its process ends (Settings says sounds are off until a restart); if it ends again within
  30 seconds it is left alone rather than reloaded in a loop.
- **Packages**: Arch `gst-plugins-base gst-plugins-good`; Debian and Ubuntu
  `gstreamer1.0-plugins-base gstreamer1.0-plugins-good` (`gstreamer1.0-gl` for the GL video path,
  `gstreamer1.0-pulseaudio` for sound); Fedora `gstreamer1-plugins-base gstreamer1-plugins-good`;
  openSUSE `gstreamer-plugins-base gstreamer-plugins-good`. The deb and the rpm depend on them.

**What an AppImage build needs.** `pnpm bundle --bundles appimage` (and any bundle that includes the
AppImage) stages GStreamer's plugins from the build machine for Tauri's AppImage bundler
(`bundleMediaFramework: true`), whose linuxdeploy GStreamer plugin copies every file of
`GSTREAMER_PLUGINS_DIR` into the image with the libraries they need, copies the plugin scanner from
`GSTREAMER_HELPERS_DIR`, and adds a launch hook that points GStreamer at them
(`apps/desktop/scripts/appimage-media.mjs`). Only an allowlist is staged: GStreamer's core
elements and base and good plugins (conversion, playback, the GL video path, Ogg, Opus, Vorbis,
Theora, ALSA and PulseAudio output, MP4, WebM, VP8 and VP9, FLAC, MP3, WAV), never
gst-plugins-ugly, gst-plugins-bad or gst-libav, so there is no H.264 or AAC. The script stops
before the build, naming the packages for Arch, Debian and Ubuntu, and Fedora, when a required
plugin or `patchelf` (which the bundler's GStreamer step runs) is missing. After the build it
unpacks the image's GStreamer folder and launch hooks with the image's own runtime
(`--appimage-extract`) and checks the required plugins and the hook are there.

`--without-media` builds without plugins, on purpose and with a warning, and the check then makes
sure the image has no plugin folder. Such an image uses the system's plugins: at the very start of
`main`, when `APPDIR` is set and `$APPDIR/usr/lib/gstreamer-1.0` is missing, Ghost runs itself
again (the same single re-run as the NVIDIA switch below) with `GST_PLUGIN_SYSTEM_PATH_1_0` on the
system's folders in place of the launcher's missing one (a value the person set after it is kept).
Every AppImage also gets a GStreamer registry of its own under
`~/.cache/dev.onghost.desktop/gstreamer-1.0/` unless the person chose one: the image's plugins sit
at a mount that moves with every launch, and in the shared registry they would make the person's
other GStreamer apps scan everything again. Agents inherit none of these (`GHOST_LAUNCH_SET`,
and `strip_launch_context` drops the GStreamer hook's variables). An image without plugins loads
the system's plugins with its own GStreamer, which refuses plugins built for a newer GStreamer: when
the system's is newer than the image's, media stays off and Settings says so.

**Pictures of a page on Linux.** The panel's stand-in while a menu opens over the page, and the
agents' `browser_screenshot`, come from WebKitGTK's own snapshot (`browser/snapshot.rs`): what the
tab shows as a JPEG, the whole page or one element as a PNG, in the screen's pixels, encoded on a
worker thread. A whole page larger than 48 million pixels is refused with a sentence that says to
picture what shows or one element instead. macOS has no pictures yet.

**Pages parked for an agent on Wayland.** A page an agent works in while the panel is closed is
parked at -24000 inside the overlay. Measured on 17 November 2026 (Hyprland, NVIDIA, the window on
an output that draws at 60 frames a second): an animated page parked used 0.2 % of a core in the
main process and 0.2 % in its own, drew no frames (`requestAnimationFrame` pauses) and kept its
timers at full rate; hidden, it also drew nothing and WebKit slowed its timers to once a second;
shown over the panel it drew 63 frames a second for 7.8 % and 2.2 %. Parking costs nothing and keeps
the page's scripts running, and agents' snapshots and pictures do not need its frames, so it stays.
A page that waits on `requestAnimationFrame` waits while parked on Wayland.

**Measuring frame rate without a window on your screen.** `hyprctl output create headless NAME`
adds a virtual monitor (give it a position far from the real one, such as `-30000x0`, or the
pointer can slide onto it, and check the real monitor stayed at `0x0`); set its mode and scale to match the real one
(`hyprctl eval 'hl.monitor({ output = "NAME", mode = "3840x2160@60", scale = 1.6 })'`) and move the
test window to the workspace it shows. A window on a workspace no monitor shows gets no frames, so
`requestAnimationFrame` stalls and every measurement hangs. Start the build with
`GHOST_DATA_DIR` on a scratch folder and `WEBKIT_INSPECTOR_HTTP_SERVER=127.0.0.1:<port>`, then
drive the page over the inspector's WebSocket (`Runtime.evaluate`). `GHOST_STRESS=orbs=24,seconds=0`
opens the stress view; the scripted Demo agent (`mock`) gives a real chat to type, stream and
scroll in without spending anything. Remove the monitor with `hyprctl output remove NAME`. Measure
at the window's real size: at half width the same build drew several times the frames. Other
work on the machine moves the numbers a great deal (a compile in another worktree doubled the
main process's CPU and halved frame rates): lower its priority with `renice`, run each pair of
variants interleaved, three rounds, and distrust a single reading.

**Getting a change into the installed app.** `pnpm --filter @ghost/desktop host-upgrade`
hands over to `apps/desktop/scripts/appimage-upgrade.mjs` on Linux.

1. Build the AppImage: `pnpm bundle --bundles appimage`. It lands in
   `target/release/bundle/appimage/`. It needs GStreamer's base and good plugins and `patchelf` on
   this machine (see "Sound and video" above).
2. Commit and push the branch.
3. Arm the install from the chat: `host-upgrade install --after-exit` (the newest AppImage under
   `target`, or `--appimage <file>`). It copies the AppImage beside the installed one at once,
   so the worktree may go away, and returns. Its waiter runs under the user's systemd
   (`systemd-run --user`, unit `auracode-upgrade-<millis>`), which shares no process with the
   app, so it outlives the agent that armed it. Without user systemd it starts in a new session
   that is reparented to init.
4. Quit Ghost. The waiter moves the link to the new build in one rename and starts it as its
   own systemd unit, with the environment the desktop launcher gives. If no process runs the new
   file 20 seconds later (`--health-seconds`), it moves the link back and starts the previous
   build. The previous build stays on disk either way; the three newest older builds are kept
   (`--keep`), and never the one running or the one a rollback would use.

`host-upgrade status` shows the link, what runs, any armed install, the kept builds and the last
log lines; `host-upgrade cancel` disarms. The log and the install history are in
`~/.local/state/ghost-upgrades` (`$XDG_STATE_HOME`), outside the data folder. Without an
agent, quit Ghost and run `host-upgrade install` from a terminal: it installs and starts at
once.

**When the new build is broken.** Quit it and run `host-upgrade rollback` from a terminal: the
link goes back to the build the last install replaced (or `--to <file>`), and that build starts.
`--restore-database` also puts back each database the newer build migrated, from ghost-core's
pre-migration backups, as on Windows. With no working Ghost at all, run Claude Code or Codex
in a terminal in the main checkout, fix forward, build an AppImage and run `host-upgrade install`.

## macOS

A development build's folder is `~/Library/Application Support/dev.onghost.desktop.dev`, by the
same rule. WebKit keeps one website-data store per bundle identifier, so a development build shares
it with the installed app (`LaunchOptions::webview_data_dir` has no effect there). The app keeps how
a window was left in web storage (the sizes of panes, the terminals and the canvas of a chat, how the
account stood), so there a development build can open with the installed app's. `host-upgrade` covers
Windows and Linux.
On macOS, copy `/Applications/Ghost.app` aside before replacing it.

**Looking at it without a Mac.** `check.yml` with `os=macos` and `smoke=chat` builds the app on
GitHub's Mac. On a tag of its own its smoke step can be a script that opens the build with a data
folder, presses keys and photographs the window (`screencapture -x -o -l <window number>`), and
the pictures come back with the run's evidence. Those Macs have "reduce transparency" on, so the
window is opaque in dark too, until the script turns it off: `defaults write
com.apple.universalaccess reduceTransparency -bool false`, as the person and with `sudo` on the
file, then `killall cfprefsd`. They also have "reduce motion" on (`reduceMotion`, the same way), so
nothing of the app moves there until it is off, and their scroll bars always take their room, as on
a Mac with a mouse. In a browser check Playwright's WebKit calls itself a Mac, so the page there has a
Mac's sizes too (`:root[data-os="macos"]`).

**Filming it.** What moves is right in every number the page can read and wrong in the window, now and
then: a sidebar that is grey for one frame, a chat that stands still while its answer goes on. Take the
window's picture every 10 to 60 ms from the press on, lay the pictures side by side and look at all of
them. For a chat, ask the system as well: WebKit's own account of what it has scrolled
(`_scrollingTreeAsText` of the `WKWebView`, on macOS 26) in a small window of your own that shows a
fixture says how long the window stood elsewhere than the page.

**Asking Safari itself.** On those Macs Safari draws only where there are four cores or more
(`macos-26-intel`); with fewer its pictures are white, though an app's own web view draws there.
`sudo safaridriver --enable` lets WebDriver drive it. The iPhone simulators have the iPhone's Safari and
draw it rightly: choose the runtime by the device types it supports (one of them is there for a single
model), and wait until the machine has calmed down, minutes after a simulator has started. They showed
what no other engine did: pictures too small for three dots to a point, white under Safari's
floating bar at a page's end, and a dark page between two white bars.

Safari on an iPhone takes the colour behind its bars from the page's ground (the body's), and follows
it. Before that it looks at the middle of the window's upper and lower edge for a box that is `fixed`
or `sticky`: from iOS 26.2 on one that fills the window counts, and its first colour stays for good.
Such a box lies under the body (`z-index: -1`), which Safari leaves out. `remote-ui.mjs` asks the
remote page for all of it (`barsBlend`).

An iPhone and an iPad cut a layer wider or higher than 1280px into tiles, and while it moves by a
transform they paint those that come into view too late: the film's camera uncovered strips of
nothing, over half of its frame at the most. What moves there stays within 1280px, by a `zoom` of
its own if it must (`film.css`), and its dots are the screen's for each of its own points, however
much larger a transform shows it. No still picture shows such a strip, and in a white window no eye
is sure of it: put a loud colour behind what moves, film the simulator's screen (`xcrun simctl io
<udid> recordVideo`), and count the frames that hold that colour.

## Older engines

The app runs from macOS 13.3 on and draws in the system's own WebKit: 16.4 on the oldest of them,
17 on macOS 14. The website and the remote page are read on iPhones as old. The browser checks drive
none of those, and what the newest engines take for granted broke there: opening a plan ended the
page, New chat was blank, and a chat stood at the window's left edge.

- **A mix of `currentColor`** in a shadow, a gradient or `color` ends the whole page in 16.4. Mix the
  ink's own token instead. The style gate refuses it everywhere.
- **`round()`** of a share of a width comes to nothing before 18.2, and in 16.4 so do a share of the
  window's height and a `round()` inside another. The plain measure stands first, and the rounded
  one beside it inside `@supports (scrollbar-width: thin)`, which came with 18.2 (on the website
  also `and (width: round(down, 1px, 1px))`: an older Firefox knows the one and not the other). A
  multiple of a plain length is right in all of them. The style gate asks for this too.
- **`user-select`** is read and does nothing in any WebKit yet: the engine goes by
  `-webkit-user-select`. The builds for macOS and Linux write both names, but the checks look at pages
  that are not built. There no word of a chat could be selected, and on a Mac words that cannot be
  selected show no mark of Find either. Write both, with the same word. The style gate asks for it.
- **The label of a set** (`legend`) is as narrow as its longest word where the `fieldset` is a grid,
  up to 17, and there no WebKit lets it float. The set stays a block and its rows stand in
  `.g-choices`; `check-layout.mjs` asks.
- **A fade to `transparent`** goes through black in WebKitGTK before 2.46, which draws with Cairo,
  and leaves a grey band on a white page. It ends in 1% of its own colour
  (`color-mix(in srgb, var(--g-window) 1%, transparent)`). A mask may end in `transparent`, and so may
  a hard edge. The style gate refuses the rest.
- **A hidden radio or checkbox in a zoomed part.** The website draws the app at 0.86. At the native
  face of a control one pixel wide in there, a WebKit that draws with Cairo gives up, and nothing that
  comes after it on the page is drawn: the bar, the ghost and the next part were gone in 17.4 and 18.2
  while the hand-off was on screen. `input.sr-only` has `appearance: none`, and the suite asks.
- **`text-wrap: balance`** gives a text a line too many in 18 when boxes stand among its words: an
  icon, a word that comes in by itself, a link, a button. The website's longest sentence was 155px
  higher than its lines on a phone, New chat opened with its title in two lines and jumped to one,
  and 33 lines of Settings stood in one line more than they need (`check-layout.mjs` asks).
  In the app a sheet says `text-wrap: var(--g-balance)`, a token that balances from 26 on
  (`@supports (field-sizing: content)`) and wraps as it comes before; the style gate refuses the
  plain word. On the website, where every text is written by hand, one with such a box is balanced
  inside that `@supports`. A picture lays the page out again and hides it: read the heights.
- **A box that hides what is over its edge** has room, up to 18, for its own padding beside a part that
  reaches over it, and whatever takes the focus in there slides the whole box: a new step of Link a bot
  stood 24px to the left of its dialog. With `overflow: clip` there is nothing to slide.
  `check-layout.mjs` asks for this too. A flex box that scrolls has a bar to the side for it, as the
  install sheet had: there the rows keep the room at that edge themselves (`.terminal-sheet` in
  `shell.css`), so nothing reaches over any (`check-setup-actions.mjs` asks).
- **A timer does not wait for a drawing.** Before 26 a `setTimeout` of 0 may go before React has drawn
  what was just set. The install sheet read what detection had found that way, and in its fixture four
  of ten installs that had worked were called failed. What reads what is drawn waits for the drawing
  itself: an effect that answers (`drawn` in `InstallAgent.tsx`).
- **What is moving** (`document.activeViewTransition`) is said only from macOS 26 on. While pictures of
  the page move, a press meets the root and nothing on it. So whoever starts any tells `turn.ts` of
  them (`flies`), which ends them for a press and hands it on; `check-turn.mjs` asks this of an engine
  that does not say. Before 18 there are no such pictures, and a look simply changes.
- **The corners of a box in a drawing** (`rx`, `ry`) come from its own attributes alone in 16, never
  from a stylesheet. Diagrams get them there (`RichBlocks.tsx`).
- **`URL.canParse`** came with 17 and **`CSS.highlights`** with 17.2. Mermaid asks the first of every
  link in a diagram. Find in a chat marks its words with the second, and where there is none with two
  sheets that are cut to them (`lib/chat/findMarks.ts`).
- **`field-sizing`** came with 26. A message box measures itself without it (`lib/fitTextarea.ts`).
- **`document.fonts.check`** says yes in every WebKit to a face that is still loading, if something
  on the page asked for it first. What measures letters waits for `document.fonts.load`.

**Trying one.** An older Playwright brings its own WebKit and drives it on Windows and Linux: 1.33
has 16.4, 1.44 has 17.4, 1.48 has 18.0, 1.50 has 18.2, 1.55 has 26.0. Install each in a folder of its
own with `PLAYWRIGHT_BROWSERS_PATH` beside it, and open a built copy of the fixtures in it, built for
`safari16.4` as the app itself is (`WEBKIT_TARGET` in `apps/desktop/vite.config.ts`): what the
development server sends is too new for them. Closing the browser may never return there, and a
picture of a whole page can leave out parts that are moved (17.4, 18.2), so picture one part. If the
same parts are missing every time, it is the page: take rules away until they are back. Their builds
for Windows set Timeless Sans a little low (1px at 16px), by the font's Windows metrics, which neither
a Mac nor an iPhone reads, round the width of every letter, so a text is about a twentieth narrower,
and 16.4 and 17.4 draw code in Consolas. To compare a screen with the newest engine, compare where its
boxes lie and how they are painted, not its pixels. 1.33 is a little ahead of Safari 16.4 (it has
`URL.canParse`): take such a thing away before the page's own scripts run. What they do not have is a
Mac's window and its typefaces.

## Verification

Run on 2026-11-01 on Windows 11 with Smart App Control on, from a chat inside the installed app.
The development build was built from this branch against the main checkout's warm target.

| Check | Result |
|---|---|
| A development build launched beside the running installed app stays up as its own instance, opens `dev.onghost.desktop.dev` with its WebView2 profile inside, is titled `Ghost dev`, and leaves the installed app's processes alone | pass |
| A smoke run without `GHOST_DATA_DIR` prints a failing result naming the reason, exits 1 and opens no store | pass |
| `--uninstall-cleanup --dry-run` from a development build plans only the development folder | pass |
| Smoke checks with the development build in scratch folders: stream, chat (30 of 30), chat-reopen (8 of 8) | pass |
| An agent's own processes are in the app's job; a process started through WMI is not (its parent is `WmiPrvSE.exe`) | pass |
| `host-upgrade` against the real install while it runs: `status` reports it, `install` refuses, `rollback` finds no snapshot, nothing changes | pass |
| `host-upgrade install --after-exit` against a stand-in install: the WMI waiter polls, proceeds when the stand-in quits, snapshots it, runs the installer, restores the snapshot when the installer fails, starts the app and removes its record; `cancel` stops an armed waiter | pass |
| The snapshot holds, and a restore puts back, the installed files themselves (same file ids), not copies | pass |
| Running a real installer over the installed app and reopening it | pass, on the second run. The first run failed: the installer exited 0, wrote its uninstaller and registry entries, and left the fresh copy of the previous `ghost.exe` in place (the installer's payload held the new binary; no Code Integrity event; no file lock could be reproduced), and the waiter reported success from the exit code alone. With the emptied folder and the binary check, the second run logged `Installed ghost.exe: 61048320 bytes, sha256 9640fbef… (previous cce195a7…)`, the installed file matches and carries the new build's smoke message (`SMOKE_NEEDS_DATA_DIR`, absent from the previous build; the development-only strings are compiled out of a release build, as expected), and the app reopened with its chats, the project-memory helper and Resume working |
| The installed binary is the one the bundle carried, not the file left in `target` | pass, with a caveat: `tauri build` rewrote `target\…\release\ghost.exe` once more after `makensis` had read it (the link at 13:40:22 went into the installer; the file on disk is from 13:40:43, same size, different hash). Compare an install against the hash in the upgrade log, not against that file |

A later install attempt on 2 November 2026 at 00:22 UTC returned `-1` and restored the snapshot.
Windows Code Integrity events 3033 and 3077 at that time identify the staged installer as blocked
by the machine's signing policy. The previous installed binary remained in place, and no install
was still armed when checked. The helper now records a process-start error before the exit code
and rollback message, so a blocked installer is distinguishable from an installer that ran and
failed. This observation does not establish whether a different future build will be accepted.

Linux, run on 16 November 2026 on Omarchy (Hyprland, Wayland, NVIDIA RTX 5080, WebKitGTK 2.54)
from a chat inside the installed AppImage:

| Check | Result |
|---|---|
| An agent's shell in the installed build (before the fix) | fail, as described above: `node`, `python3` and `pacman` do not start, `git` warns |
| `strip_launch_context` against the variables that AppImage's launcher set | pass (unit tests), including entries outside the mount kept in order and an `APPDIR` that is not a mount |
| The memory helper started through the mount's `AppRun` from an env without the image's variables | pass: MCP `initialize` answered in 39 ms |
| `tauri build --debug --no-bundle` in a worktree, then `target/debug/auracode` beside the installed app | pass: titled `Ghost dev`, its own data folder, same PID after the restart with the NVIDIA switch, the installed app untouched; without the switch the window closes with Wayland error 71 |
| Frame rate at 2376x1300 on a virtual 4K monitor at 1.6 (GDK scale 2), NVIDIA RTX 5080, same build, GPU renderer against CPU painting | stress view 60 against 12 to 25; a chat with the scripted agent: streaming 56 to 63 against 42, scrolling 60 (worst frame 28 ms) against 21 (153 ms); idle 0 % CPU on both; typing reaches the screen in about 23 ms on both |
| The browser panel on Wayland (Hyprland), on the virtual monitor | pass: a local page draws in the panel at its rectangle (1040x1202 at 2x), follows a move and resize, hides with the panel and returns; an agent's snapshot reads the page while it is hidden; the chat holds 60 frames a second beside it. Not tested: real pointer and keyboard input into the page (no second seat to drive it) |
| `host-upgrade status` against the real install | pass: names the link, the running build and its PID |
| `host-upgrade install`, `--after-exit` and its waiter, health rollback, `rollback --restore-database`, `cancel`, prune | pass against a stand-in install (`appimage-upgrade.test.mjs`); not yet run against the real install |

Sound and video, page processes and pictures, run on 17 November 2026 on the same machine (GStreamer
1.28.8 with `gst-plugins-base-libs` but neither `gst-plugins-base` nor `gst-plugins-good`, WebKitGTK
2.54.1, the screen asleep and locked, the test windows on Hyprland's fallback output, which draws at
60 frames a second), with a development build and a development AppImage built from this branch,
each with a data folder of its own, driven through WebKit's remote inspector and the development
`browser_agent_call` command:

| Check | Result |
|---|---|
| Detection | pass: the log names `autodetect` missing in `~/.local/share/gstreamer-1.0/plugins` and `/usr/lib64/gstreamer-1.0`; `app_info` and the browser status carry the Arch packages |
| The window's page and a tab where media is off | pass: no `AudioContext`, `RTCPeerConnection` or `navigator.mediaDevices`, `<video>` is no media element, `MediaSource.isTypeSupported` answers false; a page with video, audio and Web Audio loads and its process stays up, in the AppImage too |
| Where media is believed available (a stand-in `autodetect` file) | pass: WebKit's defaults stay (`AudioContext` in the window's page and in tabs) |
| A tab's page process killed (SIGKILL, no core dump) | pass: the tab reads crashed (the panel's Reload card), Reload builds it again; killed again within 30 seconds it reads `media: false`, and after Reload its page has no `AudioContext` and no media elements |
| The window's page process killed | pass: it loads again with media off and `app_info` says so; killed again 15 seconds later it is left alone and the log says so |
| Pictures | pass: the panel's stand-in is a 1280x800 JPEG with the test page's colours and box where they belong; the agents' viewport JPEG, full page PNG and element PNG come back |
| Clear browsing data with no page open, on Wayland | pass (it failed with `UnsupportedWindowHandle` before) |
| `pnpm bundle --bundles appimage` here | pass: stops before building, naming the missing plugin and `patchelf` and the packages for Arch, Debian and Ubuntu, and Fedora |
| A development AppImage without plugins | pass: the image check passes for an image without media and refuses it as one with media; launched, one re-run sets the system's plugin folders, a registry of Ghost's own and the NVIDIA switch, and `GHOST_LAUNCH_SET` names all three |
| X11 through XWayland (`GDK_BACKEND=x11`, pages as child windows) | pass: media off in a tab, its picture, a page end read as crashed, Clear browsing data with no page open. The first three X11 launches that afternoon left the window's page on `about:blank` (with either renderer); nine later launches of the same code, the very same binary among them, loaded normally, and the cause was not found |
| An AppImage that carries the plugins; sound and video actually playing | not run: this machine has no `gst-plugins-good` and no `patchelf`. CI's Ubuntu 22.04 job installs the plugin packages |
