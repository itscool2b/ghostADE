# Uninstalling Ghost and deleting its data

Uninstalling Ghost deletes its local files, what opens it at sign-in, and the sign-ins and keys
it kept for you. Your coding agents, their settings and your repositories are not touched.
Settings has the same deletion without uninstalling, on Windows, macOS and Linux (macOS and Linux
have no uninstaller of Ghost's own).

One piece of Rust decides which files go everywhere: ghost-core's `uninstall` module, run by the
app binary's `--uninstall-cleanup` mode (`apps/desktop/src-tauri/src/uninstall.rs`), which also
takes what is no file. The Windows uninstaller, Settings and a person in a terminal all run that
mode. What Homebrew, Scoop and winget do is under [Package managers](#package-managers).

## What is removed

On a computer updated from an earlier name, everything below is also removed under that name:
folders under `codes.o7.desktop` (19 to 26 November 2026) and `si.auracode.desktop` (before
that), which is where such a copy keeps its data, and what opened o7 at sign-in
([docs/name.md](name.md)).

### Windows

- `%LOCALAPPDATA%\dev.onghost.desktop`, the data folder. It holds:
  - the device identity;
  - every profile, with its chats, attachments, checkpoints, logs and backups, and with them
    anything an earlier version kept there for a Ghost account (see
    [Secure storage](#secure-storage));
  - Ghost's worktrees (see [Worktrees](#worktrees));
  - the ACP adapters Ghost downloaded for itself;
  - Instructions backups;
  - clone recovery journals, including those in a custom data root;
  - remote access: this computer's keys, its paired devices and its bot links;
  - what Ghost downloaded for itself: speech models, an Android SDK with its emulators, Godot,
    Node.js;
  - Ghost's own log (`logs`);
  - the WebView2 profile (`EBWebView`).
- `%APPDATA%\dev.onghost.desktop`: the window position.
- In `%TEMP%`: the updater's downloads (`Ghost-<version>-updater-*`) and the CLI's probe folders
  (`ghost-cli-*`).
- What opens Ghost at sign-in, once "Open at sign-in" was turned on: the value `Ghost` under
  `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`, and Windows' own switch for it in Startup
  apps. A value of that name that starts something else stays.
- In Windows Credential Manager, the entries named `auracode.agents.v1:` that belong to the deleted
  data. Other apps' credentials are never read. See [Secure storage](#secure-storage).
- The uninstaller's own records:
  - the shortcuts, the jump list and the uninstall entry;
  - an `auracode://` link registration an earlier version made, when it points at this install;
  - `HKCU\Software\Ghost\Ghost`;
  - Windows' notification settings for Ghost
    (`HKCU\Software\Microsoft\Windows\CurrentVersion\Notifications\Settings\dev.onghost.desktop`).
- A data folder chosen with `GHOST_DATA_DIR`, when the variable is set for the uninstaller.
  Only what Ghost made in it goes (see [Edge cases](#edge-cases)).

### macOS

- `~/Library/Application Support/dev.onghost.desktop`: the data folder and the window position.
- These folders and files:
  - `~/Library/Caches/dev.onghost.desktop`;
  - `~/Library/WebKit/dev.onghost.desktop`;
  - `~/Library/HTTPStorages/dev.onghost.desktop` and
    `~/Library/HTTPStorages/dev.onghost.desktop.binarycookies`;
  - `~/Library/Saved Application State/dev.onghost.desktop.savedState`;
  - `~/Library/Logs/dev.onghost.desktop`;
  - `~/Library/Preferences/dev.onghost.desktop.plist`;
  - a leftover single-instance socket, `/tmp/dev_onghost_desktop_si.sock`.
- What opens Ghost at sign-in, once "Open at sign-in" was turned on: the launch agent
  `~/Library/LaunchAgents/dev.onghost.open-at-sign-in.plist`.
- In `$TMPDIR`: the updater's downloads and the CLI's probe folders.
- Keychain items with the service `auracode.agents.v1` that belong to the deleted data.
- With "Also move Ghost to the Trash": the app bundle. Launch Services then forgets an
  `auracode://` link an earlier version registered.

### Linux

- `~/.local/share/dev.onghost.desktop`: the data folder, which also holds WebKitGTK's storage and
  cache.
- `~/.config/dev.onghost.desktop`: the window position.
- `~/.cache/dev.onghost.desktop`.
- What opens Ghost at sign-in, once "Open at sign-in" was turned on: the entry
  `~/.config/autostart/ghost.desktop`. An entry of that name that starts something else stays.
- In `/tmp` (or `$TMPDIR`): the CLI's probe folders.
- Secret Service items with the service `auracode.agents.v1` that belong to the deleted data.

Removing the package (`sudo apt remove ghost`, `sudo dnf remove ghost`, or deleting the
AppImage) removes the app and leaves all of this, so delete the data from Settings first.

### Linux server

The server has a separate profile. Removing the desktop app leaves it alone. Before
removing the server, [sign out and remove the user service](server.md#run-as-a-user-service).
That clears the account session and removes `~/.config/systemd/user/ghost.service`.
For a foreground process, sign out while Ghost is running and then press Ctrl+C.

If you used the installer, remove the link `~/.local/bin/ghost` only if it still points to
`~/.local/lib/ghost-serve/ghost`. Remove that executable and the empty `ghost-serve` directory
under `~/.local/lib`. You can also remove the installer script you saved.

To erase the server profile as well, first save any files you want from chats without
a project and any uncommitted work in its worktrees. Then delete
`~/.local/share/ghost-serve`. This removes the server's chats, local bot link files,
settings and pairing records. Projects outside that folder and your agents' own
installations and credentials stay in place.

## What stays, and why

- **Your agents.** Claude Code, Codex, Pi, OpenCode and the others stay installed, including any
  installed through Ghost's one-click install. Those are global npm installs, such as
  `@anthropic-ai/claude-code`, `@openai/codex`, `@earendil-works/pi-coding-agent` and
  `opencode-ai`, and they work without Ghost. Remove one with `npm uninstall -g <package>`.
- **Your agents' homes.** The cleanup never reads or changes `~/.claude`, `~/.claude.json`,
  `~/.codex`, `~/.pi`, `~/.agents` or OpenCode's folders.
  - Their logins stay, since Ghost never stored them.
  - Files Ghost wrote there at your request stay, because they are valid files of yours:
    instruction files, Plugin library items and MCP servers. The agents keep using them.
  - Sessions you ran through Ghost stay in each agent's own history, so `claude --resume` and
    `codex resume` still find them.
- **Plugin library undo folders.** `.auracode-library` sits inside agent folders, in `~` (for
  Claude MCP copies) and in projects. It keeps the files a Library copy replaced, so it may be the
  only copy of your earlier version. It is in your folders, so it stays. Delete it by hand once you
  no longer need to undo a copy.
- **Your repositories.** Their files, index, commits and remotes are never touched, and that
  includes a remote added by Publish to GitHub. Ghost's `ghost/...` branches stay with the
  commits on them; delete one with `git branch -d ghost/<name>`.
- **Worktrees with unsaved work.** They stay unless you choose otherwise (see
  [Worktrees](#worktrees)).
- **Your Ghost account**, if you have one for remote access ([accounts.md](accounts.md)). This
  computer forgets its sign-in without asking the site, so the session there ends by itself after
  ninety days. To end it at once, sign out in Settings > Remote access first; the account can be
  deleted there too.
- **Keys of an account from before.** Until 16 November 2026 Ghost had accounts of another kind.
  If you signed in to one, its keys are still in secure storage under `auracode.sync.v1`; this
  version neither reads nor removes them (see [Secure storage](#secure-storage)).
- **What opens Ghost at sign-in, when only the app goes.** Dragging Ghost to the Trash, deleting
  the AppImage and removing the Linux package take the app alone. The package has no script for
  the entry, on purpose: it runs as root for everybody on the computer, and what is in their home
  folders is not a package's to touch. What is left starts nothing and says nothing: Windows and
  macOS skip a program that is gone, and the Linux entry names it in `TryExec`, so a desktop passes
  over the entry. Installed in the same place again, Ghost opens at sign-in as before.
- **Shared system components.** The WebView2 runtime, Git, Node.js and npm stay, because other
  apps use them.
- **Developer files.** A development build's data folder (`dev.onghost.desktop.dev` next to the
  data folder), its own start at sign-in (`Ghost (development)`) and `host-upgrade`'s snapshots and
  log (`%LOCALAPPDATA%\ghost-upgrades`) were made by tools for working on Ghost, not by the installed
  app. Delete them by hand; see [developing-in-ghost.md](developing-in-ghost.md).

## Secure storage

Ghost keeps these secrets in Windows Credential Manager, the macOS login keychain or the Linux
Secret Service, each in an entry of its own under the service `auracode.agents.v1`:

- the sign-in token of each agent account added in it ([agent accounts](agent-accounts.md));
- one key per profile, which seals the values of project variables
  ([project environment](project-environment.md));
- for a bot link that is called back, the key its messages are signed with
  ([remote access](remote-sessions.md));
- this computer's sign-in to a Ghost account, and the last answer to what that account may do
  ([accounts](accounts.md)).

An entry's name is a digest and names no account, email, bot or folder. It is made from an id that
only the data folder knows, so before the folders go, the cleanup reads those ids and removes
exactly their entries; it never lists or reads another. When the store is locked, the files still
go and the cleanup says how many entries stayed. A computer without such a store never had any.

An earlier kind of Ghost account was removed on 16 November 2026. What one left on this computer
is treated like this:

- Its profile folder (`profiles/<id>`, with an encrypted database) is never opened by this
  version. It goes with the data folder, like every profile.
- Its keys in secure storage (`auracode.sync.v1:` in Credential Manager, the service
  `auracode.sync.v1` in the keychain or the Secret Service) are not read and not removed. Delete
  them by hand once you no longer want that data: without them, a copy of the account's profile
  folder cannot be decrypted.
- The empty file `si.auracode.sync.v1.lock` in the platform's local application data folder stays.
  It holds no credentials or user data, and you can delete it.

## Terminal command and chats without a folder

On Windows, a normal uninstall removes the terminal directory from your user Path only when Ghost recorded that it added that entry. It leaves unrelated entries, environment references and the original string type intact. The ownership record is `TerminalPath` under `HKCU\Software\dev.onghost.desktop`. Keeping app data during uninstall also removes the shortcut. Updating keeps it.

On macOS and AppImage, switching off the terminal command or deleting all Ghost data removes `~/.local/bin/ghost` only when Ghost created the link and it still points to this copy. An existing command is never overwritten. Ghost leaves your shell configuration alone. Debian and RPM own the program in `/usr/bin`.

**No folder** chats have individual working folders under `~/Ghost` or the location you chose in General settings. Their files are yours. Deleting a chat or uninstalling Ghost leaves these working folders in place. Review and delete unwanted files yourself.

## Worktrees

Ghost creates its worktrees inside its data folder and registers them with your repository,
locked by Ghost. Before deleting anything, the cleanup asks Git about each one. A worktree has
unsaved work when:

- it has uncommitted changes, untracked files included (ignored files do not count); or
- its HEAD has commits that no other branch, tag or remote has.

A worktree with nothing unsaved is deleted, and Git drops its registration (`git worktree prune`).
Its branch stays.

A worktree with unsaved work is listed by branch, repository and what deleting it would lose, for
example "3 uncommitted files, 1 commit only on ghost/fix-login". It is kept unless you choose to
delete it:

- Kept, its folder stays where it is, still registered with its repository, and Ghost's lock is
  lifted. `git worktree list` in the repository shows it, and `git worktree remove <path>` deletes
  it later.
- Deleted, its uncommitted files are lost. Commits on its branch stay with the branch; commits on a
  detached HEAD are lost.

A worktree Git cannot check (Git is missing, or the repository is gone) counts as unsaved. A quiet
uninstall never deletes unsaved work.

## How it runs

### The Windows uninstaller

Open Settings, then Apps, find Ghost and choose Uninstall. The confirm page has one checkbox,
"Keep my Ghost data", which is unticked by default, so uninstalling deletes the data.

Before any file is removed, the uninstaller's hook (`apps/desktop/src-tauri/windows/hooks.nsh`)
runs `ghost.exe --uninstall-cleanup --interactive`:

1. If Ghost is running, it is asked to quit. It stops only its own agents and terminals and
   asks no further question.
2. If it has not quit after 45 seconds, Tauri's own check offers to close it. The cleanup then
   runs once the app's files are removed, from a copy of the program.
3. A dialog lists the worktrees with unsaved work. Yes keeps them; No deletes them.
4. If something could not be deleted, a second dialog lists it.

Quiet uninstalls show no dialogs:

- `uninstall.exe /S` and `/P` delete the data and keep worktrees with unsaved work.
- Adding `/KEEPDATA` keeps everything.

Tauri's own `/DELETEAPPDATA` asks for the deletion a quiet uninstall already does. Given to an
uninstall with the confirm page, it ticks the box beforehand, and the box reads "Keep my Ghost
data", so the data is kept unless it is unticked: what happens is always what the page shows.

What opens Ghost at sign-in goes with every uninstall, the data kept or not.

Updates (`/UPDATE`) keep everything. So does the uninstall a newer installer runs before installing
("Uninstall before installing"): that installer runs the uninstaller in place, and the hook treats
it as an upgrade, "Open at sign-in" included.

The bundle builds the NSIS installer only. An MSI would uninstall without the cleanup.

### Settings, on Windows, macOS and Linux

In Settings, open Data & privacy, then choose Review beside Delete all Ghost data. The review lists:

- every folder and file that would go, with its size;
- what opens Ghost at sign-in, if anything does;
- what goes from secure storage;
- the worktrees with unsaved work, which are kept unless you tick to delete them too;
- what stays.

On macOS it also offers "Also move Ghost to the Trash".

After you type DELETE, Ghost starts the cleanup and quits, without a second question about
running agents. The cleanup waits up to two minutes for Ghost to exit, then deletes. Its only
dialog says what could not be deleted, if anything. If Ghost does not exit, nothing is deleted
and the cleanup says so. The next launch is a fresh install.

A copy started with its own `GHOST_DATA_DIR` reviews and deletes only that folder and what it
names in secure storage, and leaves the installed app's data and its start at sign-in alone.

### A terminal

The same cleanup runs from a terminal:

```sh
# macOS
/Applications/Ghost.app/Contents/MacOS/ghost --uninstall-cleanup --dry-run
# Windows (the default per-user install folder)
"%LOCALAPPDATA%\Ghost\ghost.exe" --uninstall-cleanup --dry-run
# Linux (the deb or rpm package; an AppImage takes the same options)
ghost --uninstall-cleanup --dry-run
```

| Option | Effect |
|---|---|
| `--dry-run` | Prints what would go and what would stay; never requests quit, waits for exit, deletes files or tokens, or moves the app to Trash |
| `--interactive` | Asks about worktrees with unsaved work, and says what could not be deleted |
| `--report-failures` | Only says what could not be deleted |
| `--remove-unsaved-worktrees` | Deletes worktrees with unsaved work too |
| `--remove-worktree <folder>` | Deletes this worktree with unsaved work too; repeat as needed |
| `--keep-unsaved-worktrees` | The default |
| `--data-dir <folder>` | Only this `GHOST_DATA_DIR` folder, nothing of the installed app's |
| `--after-pid <pid>` | Waits for that process to exit first |
| `--trash-app <Ghost.app>` | macOS: moves the bundle to the Trash afterwards |

Exit codes:

- 0: everything was deleted; kept worktrees do not count as a failure.
- 2: an argument was not understood, and nothing was deleted.
- 3: Ghost is still running, and nothing was deleted.
- 4: something could not be deleted, and it was listed.

### Package managers

Each takes the app the way it was installed. Delete the data from Settings first when you want it
gone: that way keeps worktrees with unsaved work and knows the entries in secure storage.

| Command | What goes |
|---|---|
| `brew uninstall ghost-ade` | Ghost is asked to quit, and the app goes. Its data and its start at sign-in stay. |
| `brew uninstall --zap ghost-ade` | The same, and every folder and file listed above goes to the Trash, worktrees with unsaved work included. The entries in secure storage stay: only the folders knew their names. |
| `scoop uninstall ghost-ade` | The app and its start at sign-in, through the uninstaller. The data stays. |
| `scoop uninstall --purge ghost-ade` | What a quiet uninstall deletes: the data too, except worktrees with unsaved work. |
| `winget uninstall Ghost.GhostADE` | Opens the uninstaller, which asks as it always does. Only once winget offers Ghost ([releases.md](releases.md#package-managers)). |

## Manual steps

Use these steps when the app is already gone.

1. **Save the worktrees you want.** In each repository you used with Ghost, run
   `git worktree list`. Commit or copy anything in a worktree under the data folder. Then run
   `git worktree remove --force <path>` (after `git worktree unlock <path>`) for each one you are
   done with.
2. **Delete the folders.**
   - **Windows:** quit Ghost, then delete the folders listed above:
     ```powershell
     Remove-Item -Recurse -Force "$env:LOCALAPPDATA\dev.onghost.desktop", "$env:APPDATA\dev.onghost.desktop"
     Remove-ItemProperty "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" Ghost -ErrorAction Ignore
     ```
   - **macOS:** quit Ghost, then delete the paths listed above:
     ```sh
     rm -rf ~/Library/Application\ Support/dev.onghost.desktop ~/Library/Caches/dev.onghost.desktop ~/Library/WebKit/dev.onghost.desktop ~/Library/HTTPStorages/dev.onghost.desktop* ~/Library/Saved\ Application\ State/dev.onghost.desktop.savedState ~/Library/Logs/dev.onghost.desktop ~/Library/LaunchAgents/dev.onghost.open-at-sign-in.plist
     defaults delete dev.onghost.desktop
     ```
   - **Linux:** quit Ghost, then delete the folders listed above:
     ```sh
     rm -rf ~/.local/share/dev.onghost.desktop ~/.config/dev.onghost.desktop ~/.cache/dev.onghost.desktop ~/.config/autostart/ghost.desktop
     ```
3. **Delete the sign-ins and keys.** In Credential Manager, Keychain Access or your keyring,
   delete the entries named `auracode.agents.v1`. They belong to Ghost alone; your agents' own
   sign-ins are not kept there.

## Edge cases

| Case | What happens |
|---|---|
| Ghost is running | It is asked to quit and stops only its own agents and terminals. If it is still running, nothing is deleted (exit 3). The Windows uninstaller then offers to close it and runs the cleanup after removing the app, from a copy of the program. |
| A file is in use (a webview helper, an editor) | Retried for about ten seconds, then listed. Everything else goes. Running the cleanup again finishes once the file is free. |
| The secure store is locked | The files go, and the cleanup says how many sign-ins and keys it could not remove and where to delete them by hand. |
| Git is missing, or a repository is gone | Its worktrees count as unsaved and stay unless chosen. A registration Git could not prune is reported, with the command to run. |
| A link or junction inside the data folder | Removed as a link; what it points to is never touched. |
| Read-only files (Git objects in checkpoints) | The read-only attribute is cleared, then the file is removed. |
| A data folder from `GHOST_DATA_DIR` | Only what Ghost made there goes, and the folder goes only if it ends up empty. In a folder with a name anybody may use (`agents`, `models`, `logs`, `game`, `devices`, `links`, `runtime`) only Ghost's own entries go when it holds anything else. |
| A second run | A completed cleanup removes nothing further. |
| An upgrade through the installer | Keeps everything (see the Windows uninstaller). |
| macOS app run from a disk image or a translocated copy | "Move to the Trash" is not offered; drag the app to the Trash yourself. |
| The cleanup cannot start (in Settings) | Ghost stays open, says why, and asks for a fresh review. |

Covered by tests:

- `cargo test -p ghost-core --lib uninstall`, with a temporary data folder and real Git. It also
  holds this page and Homebrew's cask (`Casks/ghost-ade.rb`) to the places in
  `uninstall/targets.rs`: a place added there fails until both name it;
- `cargo test -p ghost-desktop --lib`, which finds every entry in secure storage by its name and
  gives the start at sign-in a registry of its own, in a file;
- `apps/desktop/scripts/uninstaller-hooks.test.mjs`, which checks the hooks against the pinned
  Tauri CLI's embedded installer template;
- `.github/scripts/package-manifests.test.mjs`, for Homebrew, Scoop and winget;
- `.github/scripts/test-linux-packages.sh`: removing the deb and the rpm takes the app and leaves a
  person's folders alone;
- the dialog's Vitest suite;
- `apps/desktop/scripts/check-delete-data.mjs`, in Chromium and WebKit.

Covered only by hand, on real machines: the uninstaller itself, the macOS Trash move and the
removal of entries from the real secure store. Automated cleanup tests use temporary folders only.
