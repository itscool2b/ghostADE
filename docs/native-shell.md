# Native shell

Windows, macOS and Linux own these services in Rust independently of the webview. On Linux the tray
is an AppIndicator (it needs a host, such as GNOME's AppIndicator extension or KDE's system tray),
notifications go to the desktop's notification service over D-Bus, and Keep awake takes a systemd
inhibitor lock. WSL agent hosts are separate. Smoke launches do not create tray icons, power
assertions or notifications.

## Window and long runs

The window, its menus and its title bar follow the open profile's look: Light, Dark, or whichever the
computer has (`appearance.rs`, `window.rs`). A new profile is light, whatever the computer has. In dark
the window's material (Acrylic or Mica on Windows 11, vibrancy or Liquid Glass on macOS) shows behind
the sidebar and up through the title bar. Light is opaque: the window's own color is under its page and
in its caption. A dark page is clear over that material, so what is behind the page is dark for as long as the page
is. Turned to Light, the window waits until the page says it covers it, or a second and a half. Turned
to System, or by the system itself, the window goes first, since what System means is known only then:
its ground stays dark behind the old page until the new one covers it (`Behind::ground`), on a Mac
by the material's own appearance and on Windows by the color under the page. Turned to Dark, the page
waits for the window, for 150 ms at most (`look_coming`). A look is worn from the press on and saved
behind it. When it cannot be, the page goes back to the saved one and says so to the window with the
same command, since a choice that was refused or never sent is known to nobody else (`returnToLook`).
The rest of the look is in [design/visual-language.md](design/visual-language.md).

In Windows' high contrast the window paints nothing of its own, whatever the look: the title bar is the
system's and what is behind the page is the scheme's ground (`contrast` in `window.rs`). Windows gives
the title bar the scheme's ground whatever a program asks for, but takes its text color, so Ghost's
grey name could not be read there. The page takes the scheme by itself (`forced-colors`). A scheme that
comes, goes or changes while Ghost runs is heard by a hook of its own on the window: tao tells a program
only of light and dark.

On a Mac the window's own three buttons stand in the middle of the page's top band, on macOS 26 by
another number than before it (`lights_lower` in `window.rs`), and take every press over them, so the
page keeps that corner clear. The system is asked to leave typed text alone (`leave_typing_alone` in
`lib.rs`): it turned two hyphens into a dash, two spaces into a period and one, quotes into curly ones,
and put words right with the next space. A misspelled word is still underlined, and what a person turns
on in a field's own menu is kept.

Each page of the browser beside the chat is a view of its own in that window. Windows and macOS leave
the keyboard in a view that is hidden, and what is typed from then on is lost. So a page that leaves
the panel hands the keyboard back, the one that follows it takes it over, and a note, the address bar
or a dialog in front of a page asks for it (`browser/host.rs`).

Closing the window hides it after tray installation succeeds. Open, a left tray click, a second
launch, macOS Dock reopen and notification clicks restore and focus it. If tray installation fails,
closing quits Ghost instead of leaving a hidden application that nobody can reach.
On Linux a missing AppIndicator library counts as a failed installation: the shell checks for it
first, since the tray would otherwise panic loading it.
The tray is the ghost on its white tile, in the size the screen's scale asks for. A dot in its corner is
ink while agents work and orange when one needs you, with the count in its tooltip. macOS draws the
ghost in the menu bar's own color, with the count beside it, and gets a Dock badge. The application
icon keeps its colors on either system theme.

Quit goes the way described in [Quitting and restarting](#quitting-and-restarting).

The keep-awake assertion prevents idle system sleep while work is active, without keeping the screen
on or blocking explicit user sleep. It releases after the last active chat settles, on service
shutdown, or on service drop. Creation and destruction use the same dedicated thread because the
Windows execution-state API is thread-local. OS failure is logged and does not stop agent work.

On Windows, minimize and restore events synchronize the WebView2 visibility flag; hiding to tray
also hides the webview. A failed visibility operation remains retryable. Rust sessions and persistence
continue independently. This enables WebView2's own hidden-content behavior rather than promising
that every JavaScript timer is stopped. Smoke runs retain their existing rendering behavior.

## Quitting and restarting

Ghost always closes when it is asked to, and while it waits it says for what. Quitting, the tray's
Quit, restarting for an update and switching the profile all begin by closing one gate
(`crates/ghost-core/src/session/closing.rs`): from then on no agent starts, no terminal opens and
no change begins, and everything that runs goes on. Quitting and restarting are then one flow
(`src-tauri/src/quit/`):

1. What is being dictated goes into its draft, and every draft is saved.
2. Ghost asks one question, and only where a person has something to decide: a chat works or waits
   for them, a terminal of theirs is open, or a message they typed may be lost. It names the chats.
3. What nobody may cut short is waited for: a Git change, a worktree or its setup, a pull request, a
   clone, an agent's installation or its own update, and then saving. The first 1.5 seconds pass in
   silence. After that a dialog names what is being finished and in which chat, and closes by
   itself when it is done. "Quit now" beside it says what may be left half done.
4. Until here Keep Ghost open costs nothing: the gate opens and everything goes on, a message sent
   meanwhile included. From here there is no way back. The window hides, and everything ends side by
   side, each part under a limit of its own: chats 8 seconds, saving 5, the rest (terminals, games,
   the browser's pages, an emulator that saves its state) 24.

What never holds Ghost open: commands agents left running (they end with it, and the update panel
names them before anybody presses), Ghost's own cleaning up, the reading of model lists, and an agent
that only starts because its chat was opened.

The question is a dialog of the window (`QuitQuestionDialog.tsx`). It comes again under the same
token when its words change or when the page was loaded again. When the window does not show it within
3 seconds, the system's own dialog asks. Asking to close once more brings the window with the question
forward. Opening Ghost while it closes makes it open again once it has closed. Signals (Ctrl+C in a
terminal, a computer that shuts down) go the same way without a question, and the second one ends
Ghost at once.

A Mac can end Ghost without asking first, and then the exit itself ends what is left
(`quit::at_exit`) within seconds. When everything is saved and the window still does not answer ten
seconds later, Ghost ends by itself.

Switching the profile closes the same gate and says what is in its way before it stops anything: a
sign-in in a terminal, a terminal of the person's own, a change that is still being finished.

## The window's own thread

Everything a person sees goes through one thread: the window, its menus, the browser's pages and each
message of the app's own page. What waits there holds all of it up, and after five seconds Windows
calls Ghost frozen. So nothing that reads a disk, waits for another program or waits for a lock
that somebody holds while they do either runs there. `src-tauri/src/watchdog.rs` keeps the rule:

- `ON_THE_WINDOW` names the commands that run on that thread, those written as a plain function
  under `#[tauri::command]`. A test reads the sources and refuses any other. Such a command
  becomes `#[tauri::command(async)]` or an `async fn`.
- `on_window` is the one way to send work there, and takes a name for it. Another test refuses
  `run_on_main_thread` anywhere else.
- A thread of its own asks the window for a sign about once a second. When none comes for 2 seconds,
  Ghost's log says so at once, with the name of what the window was doing and of what saving was.

## Ghost's log

`logs/ghost.log` in the data folder holds the few moments worth looking up when somebody says that
Ghost hung: when it started and in which version, when saving was slow or paused, what a quit or an
update waited for and for how long, when the window did not answer. It is one JSON object a line with
times in UTC, turned over at 1 MiB, three files kept. It never leaves the computer. It holds kinds,
times and counts and nothing else: an entry is made of words written in the program and of numbers,
so a title, a path or a message has no way in (`crates/ghost-core/src/journal.rs`).

## Settings switches

Settings' General page saves three switches with the profile's setup preferences, all on by
default, and Rust applies them at once (`apps/desktop/src-tauri/src/general_preferences.rs`): at
startup, after a profile switch and on every save. Notifications off skips OS notifications; the
tray badge and counts still update. Keep awake off releases the assertion even mid-turn, and
turning it on during work takes it. Keep running in the tray (menu bar on macOS) off makes closing
the window quit Ghost, as described below. The same page's defaults for new chats
(agent, model, autonomy) reach the session manager the same way; full auto remains the default and
each agent's own restrictions still apply.

## Terminal and folder requests

The [terminal command](command.md) has a console executable on Windows. On macOS and Linux the application handles command words before launching Tauri. A bare invocation and desktop switches, including the MCP helpers and cleanup, keep their normal behavior.

A folder request can arrive from an authenticated local client, a first start or a second start with `--open-folder`. The shell checks that the directory exists and keeps the pending request scoped to the current profile until the main window is ready. Only a wake signal goes to the main webview. The receiving page looks up the profile's project or offers a new project for confirmation. No folder request by itself starts a chat or adds a project.

## Notifications and navigation

Background attention requests, completed turns and failures produce generic notifications without
prompt text, chat titles, tool arguments or output. Foreground notifications are suppressed. Repeated
attention updates in one episode are coalesced; resolved requests and notices superseded by new work
are discarded before delivery. A bounded notification queue never blocks session actors.

Clicking a notification queues its local chat ID in Rust, restores the window and emits
`auracode-open-chat` with a unit payload. The UI calls `shell_take_navigation` on startup, window
focus and that event. It returns `string | null`, consuming the latest pending chat ID. The UI checks
the returned ID against its current chats before selecting it (`navigationTarget` in
`apps/desktop/src/lib/nativeNavigation.ts`): it waits until the chat list and the workspace have
loaded, opens an archived chat with the archived view, and ignores an unknown ID (a deleted chat or
another profile's notification), leaving the current selection as it was. A click opens its chat
once, and not again when the chats come back from Diagnostics or setup (`lib/once.ts`). The queued
ID survives webview suspension and reload within the running app. Delivery, installed-app
attribution and behavior after the process has exited remain subject to the OS notification service.

## Evidence and remaining checks

Rust checks cover concurrent chat activity, attention transitions, cancellation, stale
notification suppression, same-thread power assertion release, failed visibility retries, and closing
as a whole: the gate, the question, each wait and its end, Keep Ghost open, every limit, a second
start, signals and the last resort (`quit/tests.rs`, `session/tests/closing.rs`). No native agent,
login, credential or real power/notification test is involved in these checks.
`scripts/check-quit.mjs` checks the question in Chromium and WebKit.

Installed Windows, macOS and Linux checks remain required for tray interaction, notification permission and
click routing, actual idle-sleep behavior, hide/minimize rendering measurements, and dark materials.
The frontend navigation consumer validates the chat ID in the UI (covered by Vitest); the native
click routing above still needs the installed-app checks. This checkpoint does not claim those
acceptance checks passed.

Sources: [Tauri notifications](https://v2.tauri.app/plugin/notification/),
[keepawake 0.6.1](https://docs.rs/keepawake/0.6.1/keepawake/), and
[WebView2 controller visibility](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2controller).
