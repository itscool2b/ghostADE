# Ghost for iPhone

Ghost for iPhone (`apps/ios`) is a native app that pairs with Ghost on a computer and follows and steers
its chats: what the browser remote at `onghost.dev/remote` does, made for the phone. It speaks the
same sealed protocol through the same relay ([remote-sessions.md](remote-sessions.md)), so the
computer decides everything and the relay reads nothing of a chat.

The owner asked for it on 25 November 2026: native SwiftUI, iOS first, the interface above all,
and every part of Ghost reachable from the phone. Android is a later, separate app.

## What a person does

1. **On the computer: Settings > Remote access > Pair a device.** The dialog shows a code.
2. **On the iPhone: Scan pairing code** (or paste the link shown under the code). The app reads only
   `https://onghost.dev/remote#...` links, asks "Pair with this computer?" with a name for the phone, and
   pairs only after the tap. It shows each step as it happens: reaching the relay, proving the code,
   receiving the phone's key. Then it opens the computer, as light or as dark as that is.
3. **Use it.** The Inbox shows what needs you (what a request would run, with Allow and Deny right
   there), what works (with the step it is on), and what ended today. A chat reads as it does on the
   computer: messages, steps, thoughts, plans, requests, the working line. A request shows all it
   would act on, character for character: a long command or change is folded over a button that
   opens it to its end ("Show all 40 lines"), and what did not all reach the phone says so, and that
   the rest is on the computer. A form that an agent or an MCP server asks with has all its fields,
   and a mistake is told at its own; only a link waits for the computer. Send, queue, stop, answer, start a chat, choose the model, thinking
   level or agent. Ghost checks the choice on the computer before confirming it and follows the chat
   the computer returns after a handoff. The computer must be idle in
   that chat to switch agents or accounts. In **Settings > Remote access > Devices**, expand
   the iPhone and turn on **Saved Claude accounts** to allow choosing a saved sign-in for one
   Claude chat. Only names and opaque ids reach the picker. Tokens stay on the computer.
4. **Look at the work.** In a chat, **Changes** lists the files the last turn changed, or for a chat
   on its own branch everything the branch changed; each opens as a diff (hunks with their line
   numbers, unchanged stretches folded, the changed words marked, the code in its colours).
   Above them: the branch, what is not committed, the pull request with its checks and the reviews
   of people the repository trusts, and the agent's usage. **Screen** shows the chat's browser page or
   device, taken again every 3 seconds while it is open.
5. **Steer it.** From a chat's menu: the access level (loosening it asks first, and with "Face ID to
   allow" on, asks for Face ID), rename, archive (archived chats are under the project's
   **Archived**), start a stopped agent. A project's **Brief** edits the part of its memory every chat
   there receives, at most 4 KB, saved as the person's own; if it changed on the computer meanwhile,
   the app says so and lets the person keep theirs or take the computer's.
6. **Hand work over.** **New work** starts a chat, or with **Own branch** a task in a worktree of its
   own, reviewed by a second agent when done, started now or **tonight** (between 1 and 6 in the
   morning on the computer's clock). **Tonight** lists what is queued, what could not start and why,
   and the tasks handed over; a swipe cancels a queued one.
7. **Photos.** The composer's **+** (and New work's) adds photos from the library or the camera, up
   to 8 a message. Each goes as a JPEG at most 1,600 points on its longer side, without its
   location, in chunks the relay's limits allow, and is checked against its SHA-256 on the computer.
   Open a stored image in a message or tool result for a larger preview. The app requests only
   photos the computer can resolve in that chat. With an older computer, a photo sent elsewhere
   may appear as an "Images" label.
8. **More computers.** "Pair another computer" from the title's menu. Every paired computer keeps a
   session while the app is in front. The switcher says which need you. Drafts and their photos
   stay in memory with the paired computer and chat. A manual retry of an unchanged message
   reuses its id when the host supports retry receipts.
9. **Forget a computer** in Settings: its key is deleted here and the computer stops accepting it.

A computer advertises the controls a phone may use in `ready.features`. Along with `control`,
`review`, `memory`, `screens`, `tasks`, `attachments`, `chat_images_v1`, `chat_accounts_v1`
and `message_ids_v1`, Ghost offers these choices where available.

- **No folder** in New work starts a chat in **Chats**, above the projects. Work on its own
  branch still needs a project. A phone discovers Chats in the computer's project list.
- **Speed** appears with the model and thinking level when the agent offers it and the computer
  advertises `speed_v1`. The phone asks before choosing a speed the computer marks as faster.
- **Link a bot** in the Inbox uses `bot_asks_v1`. Compare the number with the one the bot
  shows. Approving requires device authentication. A missing number, a withdrawn question or
  a locked phone grants no access. New grants cover chat work. Additional rights are a separate
  choice on the computer.
- **Checks** under a turn open the end of the masked output. **Send to the agent** sends the
  failure only while that run is current. **Send now** directs text to a particular running
  turn when the agent accepts it. The ordinary send button still queues. A chat waiting for its
  usage limit shows the time it will continue and offers **Go on now** and **Do not**.
- **Schedules** appears in a project and in New work. The phone can turn a schedule off or
  start it once after confirmation and device authentication. The computer checks the schedule
  version and applies its saved permissions. These schedule, check, limit and steering actions
  use `phone_work_v1`, offered only to the iPhone app.

### Earlier versions

The connection stays at protocol version 1. The ready messages from the desktop tests are kept
in `apps/ios/GhostKit/Tests/GhostWireTests/Fixtures`.

| Data from the computer | What the 0.31 phone reads |
| --- | --- |
| Ready, pairing and notifications | Feature names are strings. Unknown names enable no actions. No bot request is subscribed to until the phone asks. |
| Overview, chat and project folders | Chats without a folder have ordinary string IDs. Optional marks, snooze times and extra project flags can be ignored. |
| Chat status, snapshots and live work | Optional continuation times, other outstanding permission requests and sender details are additional fields. Existing fields still decode. |
| Model and thinking choices | The new speed choices and cost notices can be ignored. |
| Turn start and end, steering status and queue | Unknown origins fall back to the previous text-based display. Additional sender, step, position and speed fields can be ignored. |
| Schedule and check details | Responses only follow an explicit request from a newer phone. |

## Notifications

The app asks once, right after the first pairing ("Know when an agent needs you"), or from
Settings > Notifications. Each computer then knows where Apple delivers this phone's notifications
(`push_register`) and what the person wants from it: Needs you, Finished, Failed, Tasks, for every
chat or only those started or answered from this phone.

- **Sealed end to end.** The computer seals each notification's words for this phone with a key
  derived from the device key (HKDF-SHA256, `o7 push v1`), bound to the computer and the device.
  The relay and Apple carry a blob they cannot read; the outside of every notification is the same
  fixed "Ghost" and "Something changed on your computer."
- **Opened on the phone.** The notification extension (`GhostNotificationService`) opens it with the
  push key, which the app keeps in the App Group's Keychain group; the device key itself never
  leaves the app's own Keychain. It writes the chat as the title, the project and agent under it,
  and the ask (with the command it would run) or the result as the body, one thread per chat. The
  ask stays as the computer wrote it: no mark is taken out of it, and nothing is cut again. A repeat
  or an older one than the newest from that computer comes in quietly. Before the phone's first
  unlock after it starts, the key cannot be read: the fixed words stay, with no buttons.
- **Answering.** A permission gets **Allow once** and **Deny**, a yes-or-no question **Yes** and
  **No**, a question in words a text field; each asks for the phone's own unlock first, and only a
  notification that opened gets buttons, so nothing is allowed unread. The app answers through its
  session, waking it if it slept; when the computer cannot be reached, a notification says so.
- **In the app.** No banner for the chat on screen. A notification's tap opens its chat.
- **Live Activity.** While agents work, the Lock Screen and the Dynamic Island show each computer's
  counts and the leading chat ("Studio: 1 needs you · 1 working"), with a timer. The app keeps it
  current while it runs; the computer then sends its updates through Apple, sealed the same way
  (`activity`). Off in Settings > Notifications.
- **Widgets.** Needs you, small and medium, and on the Lock Screen: counts and up to three chats
  from what the app and the extension last wrote to the App Group. A tap opens the chat
  (`ghost://chat/<computer>/<chat>`) or the Inbox (`ghost://inbox`).

A simulator does not run the notification extension for a simulated push.
`node apps/ios/scripts/push.mjs --udid <simulator> [--buttons]` sends one sealed for the demo
computer (`-GhostBackend mock`), whose ids and key are fixed in debug builds: Apple's fixed words show,
and with `--buttons` the category the extension would set, so the buttons and the app's answer can
be tried. The extension's own opening is covered by `GhostPushTests`, and on a phone by a real push
once the Apple team is set.

Pairing a computer the phone already has says so ("Pair this iPhone again?"); the new key replaces
the old one, and the app asks the computer to forget the old device, so its Settings lists the
phone once.

## How it is built

| Part | Where | What it does |
|---|---|---|
| Messages | `GhostKit/Sources/GhostWire` | The protocol's messages as Swift types. Every enum reads values it does not know as its fallback, as the desktop's `lenient_enum!` does, so the app can be older or newer than the computer. |
| Sealed channel | `GhostKit/Sources/GhostCrypto` | HKDF-SHA256 and AES-256-GCM as `crypto.rs` and `channel.ts` do them, held to the same vectors (`crates/ghost-remote/tests/vectors.json`) and the same refusals. Pairing links are read only in their canonical form and only from Ghost's site. |
| Session | `GhostKit/Sources/GhostClient` | One actor per computer: the relay's frames, the handshake (exactly one welcome per hello), sealing in send order through one writer, the first request held alone until the computer accepts the socket, keep-alive, waking a quiet socket, backing off. |
| Transcript | `GhostKit/Sources/GhostTranscript` | The desktop's reducer (`apps/desktop/src/lib/chat/transcript.ts` and its helpers) and its rule for what a request shows (`asked.ts` beside it) ported line by line, held to goldens the real TypeScript writes (`apps/ios/scripts/write-goldens.mts`). |
| Keys | `GhostKit/Sources/GhostStore` | Device keys in the Keychain, on this device only, readable after the first unlock; the list of computers beside them. A fresh install starts with none. |
| Look | `GhostKit/Sources/GhostTheme`, `GhostMarks` | The desktop's two looks, Light and Dark, generated from `packages/ui/src/graphite/tokens.css`; the ghost, standing still (`GhostLogo`, or `GhostInk` where there is one colour) and alive (`LivingGhost`); the agents' marks and logos and the pixel loader; Timeless Sans and Geist Mono; and the desktop's drawings for empty screens, traced out of `apps/desktop/src/components/art/Drawings.tsx` by `apps/ios/scripts/write-drawings.mts`. |
| Words | `GhostMarkdown`, `GhostHighlight` | Markdown from Foundation's parser; code coloured by the desktop's own highlight.js, run in JavaScriptCore. |
| A computer in a box | `GhostKit/Sources/GhostMockHost` | The desktop's half of the protocol with a scripted agent, for tests, previews, screenshots and the app's mock mode (`-GhostBackend mock`). Its chats are timed from the moment it starts, so their ages read as a real computer's would. |
| The app | `apps/ios/Ghost` | SwiftUI: pairing, the tabs, chats, settings. |

The relay gives the app a path of its own, `/api/remote/v1/app/<computer>`, which refuses any request
with an `Origin`, so no web page can use it, and tells the computer which connections came in on it
(`k<cid>`). The computer offers the app more than a browser (`APP_FEATURES`) only on such a
connection, and records the device as Ghost for iPhone with its version.

## Look

Liquid Glass for the navigation layer (the tab bar, toolbars, the composer, the strip above the
tabs) and Ghost's own solid layers, type and marks for everything inside, light or dark as the
computer is.
"iPhone app composition" in [design/visual-language.md](design/visual-language.md) has the rules;
this is how they are kept here.

- **Colours.** `GhostStyle` (`Ghost/Design/Style.swift`) is the look as every screen reads it
  (`@Environment(\.style)`), made from the generated palette. Every layer, ink and line is a plain
  grey, and what acts is ink. The ghost's blue comes in three: `accent` for words (a link, what a row
  of Settings does), `accentLine` for a dot, a caret, a meter or a thin line, and `accentFill` for Send
  alone. `chosen` is the grey under the one picked among several, and its tick is ink. A switch that is
  on is `switchOn`: the ink in light, a middle grey in dark, where the ink is nearly white and its
  white knob could not be told from it. Status is a dot or a tick in `greenLine`, `redLine` or
  `amberLine`, beside words in ink.
- **Grounds** (`Ghost/Design/Components.swift`). `card()`, a fill and nothing round it;
  `raisedCard()` for what waits for the person and the message boxes; `fieldGround(wrong:)` for a
  field; `FailureWords` for what went wrong, a red sign beside words in ink; `choiceRow(chosen:)` for
  one of several; and `style.row` behind the rows of a grouped list. `ContrastTests` holds words and
  marks to reading on each of them in both looks.
- **The ghost.** `LivingGhost` is the logo alive: it floats, ripples, blinks and looks about, waits,
  sleeps, cheers, twirls, and pops out of the air. Its poses, moods and tricks are the desktop's
  (`ghostPose.ts`, `ghostLife.ts`), held to goldens the TypeScript writes. It is always its own light
  blue and always decoration, so VoiceOver passes it by; under Reduce Motion it stands still. It is at
  the welcome, the lock, pairing, a scanner without a camera, a computer that is away and the end of
  Settings, and never in a transcript, a row or the message box. Widgets and the Live Activity cannot
  animate: there it stands, asleep when nothing works and nothing asks.
- **Drawings.** An empty screen is one of the desktop's drawings, whose lines draw themselves once,
  with the ghost at home in it, a heading and at most one line and one action.
- **Type.** Timeless Sans, and Geist Mono for code, at Ghost's sizes with Dynamic Type
  (`GhostFont.swift`). A statement is the same face in its other cut. A script it lacks falls to the
  system's face, and widgets, navigation titles and segmented controls keep the system's. Its contract
  ships beside it ([third-party/README.md](../third-party/README.md)).
- **The icon** is the ghost in its cap on a white tile, in layers (`AppIcon.icon`), written by
  `apps/ios/scripts/write-icon.mjs`: in its colours in light and in dark, and where icons are tinted or
  clear the drawing made for one colour, in white, since a layer has only one colour there. As one
  picture iOS would light it: a bright edge, a shadow at its foot.
- **Light or dark.** The app is light or dark as the computer in view is, and white until one says
  otherwise. Settings > Appearance has the phone's own choice beside it: System, Light or Dark. An
  older Ghost still names a theme; the app passes over it. The widget wears the same look, and the
  phone's own light or dark where the choice is the system's.

## Checking it

- `pnpm --filter @ghost/ios check`: everything generated from the desktop is current: the palettes,
  the pixel goldens, the agents' logos, the highlighter, the icon, the drawings, the ghost's paths and
  goldens, and the transcript goldens. It runs anywhere Node does; the Swift below needs a Mac.
- `swift test --package-path apps/ios/GhostKit`: the channel against the desktop's vectors, the
  session against the computer in a box (pairing, a spent link, a refused key, a computer that goes
  away and comes back, a live turn answered, a quiet socket replaced, an operation not offered, a
  photo uploaded in chunks, a brief saved only over the version it was read from, tonight's queue,
  rename and archive, changes and diffs), the transcript goldens, the living ghost against the
  desktop's, pose by pose and moment by moment, markdown, the contrast of both looks.
- `node apps/ios/scripts/e2e.mjs`: the Swift client against the relay in the Workers runtime and
  the desktop's real connection task (`demo_host`), through the app path.
- The app on a simulator: `apps/ios/scripts/project.sh`, then build and run the `Ghost` scheme; the UI
  tests run against the computer in a box (pairing, pasting a copied link as text and as an address
  alone, answering, filling in a form, reading all of a long command, sending, queueing and cancelling tonight's work,
  changes and a diff, renaming, editing a brief, and the accessibility audit). The paste tests tap
  Paste and wait for the app's answer: the system's paste control reports itself on to the tests even
  when it is drawn off.
- `.github/workflows/ios-app.yml` (by hand): all of the above on GitHub's Macs. With
  `screenshots=true` it photographs every main screen, light and dark, at the usual and a large text
  size: the welcome, pairing and its answer, Search and a search that finds nothing, then with the
  demo computer paired the Inbox, New work, Settings, Projects, a project, Tonight, a chat, its
  changes and a request. The pictures are the artifact `ios-screenshot-pictures-xcode-27`, with a
  `manifest.json` naming each one's appearance and text size.

From 26 November to 10 December 2026 the UI tests did not all pass there: four failed on every run
(opening a chat and sending, changes and a diff, renaming, and the accessibility audit) and a fifth
on some. Before 26 November they failed unseen, because the step piped `xcodebuild` into `tail`
under a shell without `pipefail`; it fails now when they do. On 10 December 2026, with the
transcript port's memory repeats, the demo computer's clock from now and an ordinary iPhone on the
general runtime chosen for the simulator, all eight passed on their first try (Xcode 27). A UI test
that fails once runs once more (`-retry-tests-on-failure -test-iterations 2`), so a slow simulator
does not fail the job, and a test that fails twice still does.
