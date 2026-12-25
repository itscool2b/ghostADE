# Native shell

Windows, macOS and Linux own these services in Rust independently of the webview. On Linux the tray
is an AppIndicator (it needs a host, such as GNOME's AppIndicator extension or KDE's system tray),
notifications go to the desktop's notification service over D-Bus, and Keep awake takes a systemd
inhibitor lock. WSL agent hosts are separate. Smoke launches do not create tray icons, power
assertions or notifications.

## Window and long runs

The window, its menus and its title bar follow the open profile's look: System, Light or Dark, in the
profile's theme (`appearance.rs`, `window.rs`). In dark the window's material (Acrylic or Mica on
Windows 11, vibrancy or Liquid Glass on macOS) shows behind the sidebar and up through the title
bar. Light is opaque in every theme: the window's own color is under its page and in its caption.
A dark page is clear over that material, so what is behind the page is dark for as long as the page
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
the title bar the scheme's ground whatever a program asks for, but takes its text color, so a theme's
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
closing follows the normal guarded quit path instead of leaving an unreachable hidden application.
On Linux a missing AppIndicator library counts as a failed installation: the shell checks for it
first, since the tray would otherwise panic loading it.
The tray is the ghost on its dark tile, in the size the screen's scale asks for. A dot in its corner is
white while agents work and amber when one needs you, with the count in its tooltip. macOS draws the
ghost in the menu bar's own color, with the count beside it, and gets a Dock badge. The application
icon keeps its colors on either system theme.

Quit asks once when an agent is starting, working, stopping or awaiting an unresolved response.
The existing unsaved-storage warning shares that confirmation. Cancel restores the window and leaves
sessions and storage intact. Confirm uses the existing bounded owned-process shutdown and store flush.

The keep-awake assertion prevents idle system sleep while work is active, without keeping the screen
on or blocking explicit user sleep. It releases after the last active chat settles, on service
shutdown, or on service drop. Creation and destruction use the same dedicated thread because the
Windows execution-state API is thread-local. OS failure is logged and does not stop agent work.

On Windows, minimize and restore events synchronize the WebView2 visibility flag; hiding to tray
also hides the webview. A failed visibility operation remains retryable. Rust sessions and persistence
continue independently. This enables WebView2's own hidden-content behavior rather than promising
that every JavaScript timer is stopped. Smoke runs retain their existing rendering behavior.

## Settings switches

Settings' General page saves three switches with the profile's setup preferences, all on by
default, and Rust applies them at once (`apps/desktop/src-tauri/src/general_preferences.rs`): at
startup, after a profile switch and on every save. Notifications off skips OS notifications; the
tray badge and counts still update. Keep awake off releases the assertion even mid-turn, and
turning it on during work takes it. Keep running in the tray (menu bar on macOS) off makes closing
the window take the guarded quit path described above. The same page's defaults for new chats
(agent, model, autonomy) reach the session manager the same way; full auto remains the default and
each agent's own restrictions still apply.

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

Windows Rust checks cover concurrent chat activity, attention transitions, cancellation, stale
notification suppression, same-thread power assertion release, failed visibility retries and both
cancelled and confirmed quit with active work. Desktop all-target Clippy passes. No native agent,
login, credential or real power/notification test is involved in these checks.

Installed Windows, macOS and Linux checks remain required for tray interaction, notification permission and
click routing, actual idle-sleep behavior, hide/minimize rendering measurements, and dark materials.
The frontend navigation consumer validates the chat ID in the UI (covered by Vitest); the native
click routing above still needs the installed-app checks. This checkpoint does not claim those
acceptance checks passed.

Sources: [Tauri notifications](https://v2.tauri.app/plugin/notification/),
[keepawake 0.6.1](https://docs.rs/keepawake/0.6.1/keepawake/), and
[WebView2 controller visibility](https://learn.microsoft.com/en-us/microsoft-edge/webview2/reference/win32/icorewebview2controller).
