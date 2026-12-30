# Windows, macOS and Linux packaging

Two workflows build installers. `Publish` is started once a piece of work is finished and puts a
version in front of people: see [Published builds and in-app updates](#published-builds-and-in-app-updates).
`Build` is the manual one below, for trying a branch: its installers are never published and do
not update themselves. Only `Publish` requests Windows publisher signatures and Apple notarization.

The manual `Build` workflow produces unsigned acceptance artifacts for four explicit targets:

| Target | Installer | Native acceptance still required |
|---|---|---|
| `universal-apple-darwin` | Universal DMG | Apple Silicon and Intel installation, launch and upgrade |
| `x86_64-pc-windows-msvc` | x64 NSIS | Windows x64 install, upgrade and uninstall |
| `aarch64-pc-windows-msvc` | arm64 NSIS | Windows arm64 install, upgrade and uninstall |
| `x86_64-unknown-linux-gnu` | deb, rpm and AppImage, built on Ubuntu 22.04 | Debian or Ubuntu, Fedora and AppImage install, launch and upgrade |

The Windows arm64 installer is cross-compiled on the Windows runner. This verifies compilation,
not execution on an arm64 device. The runner needs the MSVC arm64 build tools. Both macOS Rust
targets are installed before the universal build. The Linux packages link Ubuntu 22.04's glibc, so
they run there and on newer distributions; the runner installs WebKitGTK 4.1, the AppIndicator,
librsvg, ALSA, libxdo, patchelf and rpm first. WSL agent hosts are separate from these packages.

These artifacts are labeled `ghost-unsigned-<target>-<SHA>`, expire after seven days, and are
never published automatically. macOS uses an explicit ad-hoc signature. Neither an ad-hoc signature
nor an unsigned Windows installer establishes a trusted public release. No platform security
settings are changed to make a development installer run.

`pnpm bundle` forwards the requested Tauri target and formats and remaps source paths from the
build home, Cargo registry, Rust toolchain and checkout. It preserves existing encoded Rust flags
and uses encoded arguments so Windows paths containing spaces remain intact. This is build tooling;
runtime update and release validation logic remain Rust. Existing macOS local-signing behavior is
preserved, while CI explicitly selects its ad-hoc identity.

## Published builds and in-app updates

Use an isolated preview or development app for local review. Follow the project's current
approval instructions before pushing or triggering remote checks. After approval, run the
checks, merge and publish once for the whole change. The update includes everything merged
since the last release.

### How main reaches people

1. **`Publish` is started by hand** (`.github/workflows/publish.yml`, `gh workflow run publish.yml
   --ref main`), once the work is finished and merged. A merge starts nothing. One run at a time.
   It builds main as it is, so `VERSION` is whatever the merged pull requests raised it to: the
   versions in between are never published, which is fine.
2. **The build is numbered by `VERSION`**, three numbers the pull request that changed the
   app chose (owner, 23 November 2026): the minor number up for a big feature, the patch for a
   small change (docs/developing-in-ghost.md, "Version"). It must be newer than every published
   version, or installed copies would never be offered it; the workflow refuses one that is not.
   A version already published is skipped when nothing in the app changed since it (a rerun, or
   release tooling alone) and refused when the app did change: raise `VERSION` in a pull request,
   merge it and run `Publish` again. `pnpm bundle --app-version` gives the number to Tauri; the
   workspace version in `Cargo.toml` stays as it is. People see the number as it is, "Ghost 0.2.1".
   Until 23 November 2026 the number was `0.1.N`, N the count of commits on main (the last was
   0.1.1787); the first chosen version, 0.2.0, is newer than all of those.
3. **Four desktop targets build with their updater signatures** including the
   universal macOS app and DMG, Windows x64 and ARM64 NSIS installers, and the Linux AppImage, deb
   and rpm. The Mac job signs with Developer ID and verifies notarization for both the disk
   image and the updater app. On Windows, Tauri calls the Azure signing hook on the app
   before packaging and on the installer before it generates the updater signature.
   Two more jobs build and sign the [standalone Linux server](#standalone-linux-server).
4. **`ghost-release prepare` and `verify` check every byte.** They refuse a missing or doubled
   package, a package without its signature, a signature that does not verify against the trusted
   public key or is bound to another version, and a package built as another version. They write
   `latest.json` (what installed copies read), `downloads.json` (what the download page reads)
   and `SHA256SUMS`.
5. **The files become the GitHub release `v<VERSION>`**, marked the latest. The workflow then fetches
   `releases/latest/download/latest.json`, the address compiled into the app, and requires it to
   be this version's manifest byte for byte.
6. **The download page follows.** The workflow commits `downloads.json` as
   `apps/web/app/release-catalog.json` and the two verified server checksums as
   `apps/web/public/server-release.txt`. The site deploys from that commit on main.
   The workflow also tries to refresh [package manager files](#package-managers). A warning
   here means those files still offer the previous release. The workflow's own push cannot
   start another release.
7. **The newest fifteen versions are kept.** Older `v` releases and their tags are deleted; a copy
   that old updates straight to the newest. Hand-made releases (`build-…`) are left alone. What this
   means for winget is [below](#winget).

What is new in a version is taken from `CHANGELOG.md`: the headlines of the lines added since the
last published version (`.github/scripts/release-notes.mjs`). The date people see is the day it
was built in US Eastern time.

### Who is trusted with what

- **The updater signature decides what gets installed.** It is made in the workflow's build step
  with the private key in the repository's secrets, and checked by each installed copy against
  the public key compiled into it, over the exact bytes downloaded and bound to the version the
  manifest named. GitHub, a network in between, or anyone who could edit a release cannot make an
  installed copy accept other bytes, an older version, or another product's package.
- **Whoever holds the private key can sign an update**, and whoever can also publish a release in
  this repository can deliver it. So the key lives only in GitHub's secret store and in the
  owner's own backup. The workflow accepts only manual runs on main by people with write access.
- **The build runs third-party code** (crates, npm packages, pinned actions) in the step that
  holds the key. A malicious dependency could read it there. Dependencies are locked, actions are
  pinned to commits, and the cache is written only by main.
- **Windows verifies the publisher separately.** Both Windows jobs check the app and NSIS
  installer for valid Authenticode signatures, timestamps and matching publishers before upload.
  SmartScreen can still warn about a new download.
- **The Mac job checks the Apple team and notarization.** It checks both copies of Ghost and
  the disk image before upload. A failed check stops publication for every platform.
- **Losing the private key ends updates** for every installed copy: a new key means a new public
  key, which old copies do not trust. They would have to be reinstalled by hand.

### One-time setup (done 19 November 2026)

| Where | Name | What |
|---|---|---|
| Repository variable | `GHOST_UPDATER_PUBLIC_KEY` | The updater's public key, as `tauri signer generate` wrote it |
| Repository secret | `TAURI_SIGNING_PRIVATE_KEY` | The updater's private key |
| Repository secret | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Its password |

### Apple signing and notarization

In GitHub Actions, restrict the `apple-signing` environment to the **branch** `main` only.
Use environment secrets for all six values. Any workflow on that branch that references the
environment could use these credentials. Review workflow and dependency changes accordingly.
Keep the original signing key and its password backed up outside the repository.

| Environment secret | Value |
|---|---|
| `APPLE_CERTIFICATE` | Single-line base64 of the password-protected PKCS#12 export of the Developer ID Application certificate and its private key |
| `APPLE_CERTIFICATE_PASSWORD` | Password for that export |
| `APPLE_SIGNING_IDENTITY` | Full Developer ID Application common name, including the team ID |
| `APPLE_TEAM_ID` | Apple Developer team that issued the certificate |
| `APPLE_ID` | Apple Account email with access to that team |
| `APPLE_PASSWORD` | [App-specific password](https://support.apple.com/en-us/102654) for notarization |

Use [Developer ID Application](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)
for both the app and disk image. Developer ID Installer is for PKG files. Rotate the app-specific
password if revoked or after changing the Apple Account password.

The Mac job compiles without signing secrets. [Tauri](https://v2.tauri.app/distribute/sign/macos/)
imports the certificate for packaging, signs the app, submits it to Apple and staples the ticket
before creating the signed update archive and disk image. The verification script leaves the
archive untouched. It submits the signed disk image separately, requires acceptance and staples
the image before checksums are computed. Both the extracted update and the mounted installer must
pass signature, team, identifier, version, architecture, stapling and Gatekeeper checks.
Only a successful Mac run establishes notarization. The manual Build workflow stays ad hoc.

The disk image opens as a window of its own: the app, an arrow and Applications over the ghost
(`bundle.macOS.dmg` in `tauri.conf.json`, drawn by `app-icons.mjs`). The Finder lays it out from an
AppleScript of Tauri's, which Tauri leaves away where `CI` is set. `apps/desktop/scripts/disk-image.mjs`
asks for it there too, in Build and in Publish, ends a Finder that has not answered in two minutes,
and packages an app whose image failed once more without the layout. After a change to the window or
its picture, open an image of the Build workflow on a Mac and look at it in light and in dark.

A Mac's app carries its icon twice: `icon.icns` for macOS up to 15, and `icons/Ghost.icon`, the same
icon in layers, for 26 and newer (`tauri.macos.conf.json`). Tauri has Xcode compile the layers into
`Assets.car`, which takes Xcode 26 or newer. With an older one Tauri leaves them out and goes on, and
macOS then shades the ghost and frames every small icon, so `disk-image.mjs` ends a build on CI that
has no such Xcode, and `verify-macos.sh` asks both the update and the installer for the layers.

### Windows publisher signing

Set the repository Actions secrets `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` and
`AZURE_SUBSCRIPTION_ID` to the identifiers of the existing signing app, tenant and subscription.
Azure login uses OpenID Connect. No client secret or exported signing key is needed.

The Entra federated credential must match the main branch's exact subject. Read the prefix
with `gh api repos/itscool2b/ghostADE/actions/oidc/customization/sub --jq .sub_claim_prefix`
and append `:ref:refs/heads/main`. Keep the immutable IDs in that prefix. The issuer is
`https://token.actions.githubusercontent.com` and the audience is `api://AzureADTokenExchange`.
The signing app needs the Artifact Signing Certificate Profile Signer role for the profile.
Branch trust covers any workflow able to request an ID token on main. Review changes to
workflow permissions and signing scripts carefully.

The Windows jobs use the same ArtifactSigning PowerShell module as Microsoft's
[signing action](https://github.com/Azure/artifact-signing-action). Tauri's
[custom signing command](https://v2.tauri.app/distribute/sign/windows/) runs it during
packaging so the installer contains the signed app. The hook requests an RFC 3161 timestamp
from `http://timestamp.acs.microsoft.com` and uses SHA-256 for both digests.
The Windows jobs request an access token for signing immediately after login, while the
GitHub assertion is fresh. After packaging, Tauri restores the unsigned build output.
The workflow uses 7-Zip to extract and verify the actual app from the signed installer.
Signing an installer after Tauri writes its `.sig` would invalidate the update.
If login, signing or verification fails, fix the cause before retrying Publish.

### What the app does

`apps/desktop/src-tauri/src/updater.rs`. Builds without a compiled-in public key (a development
build, an old preview build) report `disabled` and say to install from the download page.

- **Checking is automatic.** 45 seconds after start and every four hours, the app reads
  `https://github.com/itscool2b/ghostADE/releases/latest/download/latest.json`: at most 64 KiB,
  HTTPS only. Settings, General, "Check for updates" turns this off; "Check for updates" in
  Settings, About still works then. A check the app made by itself that fails leaves no trace, and
  none runs over a download or an installation.
- **Redirects are followed only to GitHub's own asset hosts** (`github.com`,
  `objects.githubusercontent.com`, `release-assets.githubusercontent.com`), over HTTPS, five at
  most. The website's download catalog uses
  `https://github.com/itscool2b/ghostADE/releases/download/v<version>/<file>`.
  The updater also accepts the [three earlier repository paths](name.md). Package addresses
  in `latest.json` keep using the oldest path so every installed version can update.
  The tag and filename must be plain names without a query or encoded path.
- **Update shows at the foot of the sidebar** when a newer version is found. Its panel has the
  version, what is new, what the restart does to work under way, and one button, Update and
  restart: it downloads at most 512 MiB, verifies the signature and the signed version, and
  installs.
- **A press always gets the newest release** (owner, 30 November 2026: "when they physically
  click download, it should retrieve the absolute latest build"). Download, from the sidebar or
  Settings, About, reads the manifest again before it fetches anything, so it downloads the
  release that is newest at that moment, not the one an earlier check found. Install reads it once
  more before anything stops: a release that came out since the download is fetched first while
  the chats keep working, and a release that was taken down is not installed (offline, the
  package already verified installs). A copy several versions behind therefore updates once,
  straight to the newest. Until then the button installed whatever the last automatic check had
  found, up to four hours earlier (more on a computer that slept), so a copy behind by several
  quick releases updated, restarted and offered the next one, again and again.
- **Installing** closes Ghost the way quitting does
  ([native-shell.md](native-shell.md#quitting-and-restarting)): one question where a chat works or a
  terminal of the person's is open, a wait that names what is being finished (a Git change, an
  agent's own update, saving) and goes on by itself, and then every agent, terminal and the store
  are closed, the package is verified again and installed. Nothing is stopped for an update that
  then does not happen: Keep Ghost open leaves everything as it was, and the button is back. The
  panel says before the press which chats, terminals and commands of agents end with it. When
  something could not be saved, or the installer could not start after everything was closed, the
  panel says so and offers Restart Ghost. Windows exits into the installer; macOS and Linux
  restart. On Linux an AppImage replaces its own file and a deb or rpm installs through `pkexec`.
- **The new version opens its window.** The installer on Windows, `reopen.rs` on a Mac and
  Tauri's restart on Linux start the new version with the old one's arguments, so a copy that opened
  at sign-in (`--background`) came back hidden in the tray after every update and had to be opened by
  hand.
  Just before it installs, the app leaves `update-restart.json` in its data folder (when and from
  which version); the next start reads it once, removes it, and shows its window even in the
  background when the note is under fifteen minutes old. A failed installation takes the note
  back, and a start at sign-in later on stays in the tray as before. On Windows a start in the
  background also opens its window when something other than Explorer started it (Explorer starts
  the `Run` key's entries at sign-in; an installer starts the new version itself), which covers the
  update to 0.17.0 that 0.16.1, from before the note, installs.
- **Windows shows the new version's icon.** It keeps a program's icon by the path of its file, and
  an update keeps the path: after the one to 0.30.0 the taskbar showed the icon from before it until
  the next sign-in, and the desktop's shortcut for longer. Since 0.30.1 the installer's last step
  (`src-tauri/windows/hooks.nsh`, `NSIS_HOOK_POSTINSTALL`) runs the new Ghost with
  `--icons-changed`: it tells Windows that icons changed, and that the shortcut behind a pinned
  taskbar button did, which keeps the old picture otherwise, and exits (`src-tauri/src/icons.rs`).
  The installer is a 32-bit program, and from one the first notice changes nothing. Start's
  pins and its list follow by themselves. Two places of it keep a picture of their own and are left
  alone: Windows 10's search, until the next sign-in (it shows an empty one when that is deleted),
  and Windows 11's Recommended, which lists an app added in the last days and changes only with a
  new shortcut.
- **Windows' updates leave nothing behind.** Tauri's updater writes the installer into a folder of its
  own among the temporary files (`Ghost-<version>-updater-<six letters and digits>`), starts it and
  ends, and nobody took it away: 185 MB for every update, 30 of them and 5 GB on one computer after
  five weeks. Since 0.30.2 Ghost removes them, those from before included, 45 seconds after start and
  every four hours, whether it checks for updates by itself or not (`src-tauri/src/old_installers.rs`).
  It touches one file of one exact name in a folder of one exact name, and that folder only once it
  is empty. One from the last hour stays, since it may be at work: the installer of the version that
  has just started goes four hours later, or at a start after that hour.
- **A Mac keeps one Ghost in the Dock.** Tauri's restart opens the new version first and ends the
  old one after it. For that moment two copies run, and the Dock gives the second a button of its
  own among the recent apps. Somebody who keeps Ghost in the Dock had two after every update: the
  kept one, without its dot, and another that took every later start and was still there after
  signing in again (measured on macOS 15 and 26, 28 December 2026; how the app's files are replaced
  makes no difference). Since 0.30.2 Ghost ends first, and a few lines of shell that outlive it open
  the new version then (`src-tauri/src/reopen.rs`): beside a copy that still hangs after a minute,
  and once more when that one has gone, and by the program inside the app where macOS refuses to
  open it. The update to 0.30.2 is still opened by the version before it, so it can leave a second
  button once more. That one goes by itself when three other apps have taken its place among the
  recent ones.
- **On a Mac Ghost comes back where it was.** Tauri's restart opens the new version in the
  background (`open -g`). On macOS 26 its window came back behind the other app's, and on macOS 15 on
  top but without the system's focus, so what somebody typed next did not reach it (measured the same
  day). Since 0.30.2 it comes back in front, ready to type in. Somebody who went on to another app
  while it installed keeps typing there: Ghost opens with `-g` then. Only an app with a place in the
  Dock counts as one. A locked screen and macOS' question for a password stand in front of everything
  too, and what comes after those is Ghost again. On Windows and Linux it comes back in front already.
- **A button in the Dock keeps its picture** until it is pressed to open Ghost, so somebody who comes
  from 0.29 or earlier and keeps Ghost there sees the old icon on that button until then. Dating the
  app anew, telling Launch Services or the Dock, and starting the Dock again change nothing (macOS
  15, the same day), and somebody's Dock is not Ghost's to edit, so it is left alone.
- **What's new opens after an update** (owner, 30 November 2026): the window shows a card of the
  changes the person has not seen, from `CHANGELOG.md` as the build carries it
  (`apps/desktop/scripts/whats-new.mjs`), however many versions they skipped. What was seen is
  `whats-new.json` in the data folder: the version that wrote it and the changes it knew, by pull
  request. A first setup records without a card; a copy from before the card (0.16.1 or earlier)
  counts from what 0.16.1 listed (`src/lib/whatsNewBefore.ts`). Coming to the version that brought
  the present look (`NEW_LOOK` in `src/lib/whatsNew.ts`, 0.31.0) from any earlier one, the card opens
  on a picture of it, and somebody from before the present tour (`NEW_TOUR`, 0.30.0) is offered that.
  Nothing is fetched or sent.
- **No updater permission is granted to the webview.** Every decision, request, bound and check is
  in Rust.

### Trying it without installing anything

A development build never installs an update. Started with both
`GHOST_UPDATE_TEST_MANIFEST=http://127.0.0.1:<port>/latest.json` and
`GHOST_UPDATE_TEST_PUBLIC_KEY=<a test key>`, it reads that loopback server instead of GitHub,
downloads the package it names from the same port, and verifies it against that key. Update and
restart then goes the whole way: it asks, waits, stops everything and closes the store as an update
does, checks the package again, installs nothing, and opens the same build again. Any other address,
or either variable alone, leaves updates off. A released build ignores both variables.

`apps/desktop/scripts/check-app-update.mjs` checks the button and its panel in Chromium and WebKit
against a synthetic updater, including a release that came out after the button appeared, one that
came out after its package was downloaded, an update that waits for a commit, one that was kept from
happening and one that could not save. `apps/desktop/scripts/check-quit.mjs` checks the dialog Ghost
asks and waits with. `apps/desktop/scripts/check-whats-new.mjs` checks the What's new card against
the changelog the build carries.

### Staging

A build made with `GHOST_UPDATER_CHANNEL=staging` reads
`releases/download/staging/latest.json` and accepts packages only from `staging-v…` releases; a
stable build accepts only `v…` ones. Nothing publishes to staging today.

Publish also checks the Windows x64 upgrade on a fresh Windows runner with read-only access. It verifies both installers' timestamped publisher signatures, installs the previous public release and applies the signed candidate with the updater's flags. It checks the program, Start menu, uninstall entry and preserved profile data. This exercises the installation step. Downloading an update from a running app is a separate check.

## Package managers

Homebrew, Scoop and winget install the files of the GitHub release. `Publish` writes what each of
them reads, in the step that commits the download page's list of files, so nobody keeps it up by
hand. `.github/scripts/package-manifests.mjs` makes it from that list
(`apps/web/app/release-catalog.json`) and from what the app says about itself (`tauri.conf.json`),
once the hashes agree with the release's `SHA256SUMS`.

| For | It reads | It installs |
|---|---|---|
| Homebrew | `Casks/ghost-ade.rb` | The disk image on macOS, the AppImage on x64 Linux |
| Scoop | `bucket/ghost-ade.json` | The Windows setup, x64 or ARM64 |
| winget | `packaging/winget/` | The same setup, once [winget's own repository](#winget) has the files |

- **The addresses are the release's own.** The site's links count a download, so they never go in
  these files.
- **A failure here is a warning.** The release is public before these files are made. When they
  cannot be made, they go on offering the version before, which is still online. CI then fails on
  the next pull request and names the command that writes them:
  `node .github/scripts/package-manifests.mjs`.
- **A release may hold more files.** The generator takes the four it knows and passes over the rest.

### What to type

```sh
# Homebrew, on macOS or x64 Linux. The first line is needed once.
brew tap itscool2b/ghost https://github.com/itscool2b/ghostADE
brew install --cask itscool2b/ghost/ghost-ade

# Scoop, on Windows
scoop install https://raw.githubusercontent.com/itscool2b/ghostADE/main/bucket/ghost-ade.json

# Debian and Ubuntu, in the folder with the downloaded file
sudo apt install ./Ghost_<version>_amd64.deb

# Fedora
sudo dnf install https://github.com/itscool2b/ghostADE/releases/download/v<version>/Ghost-<version>-1.x86_64.rpm
```

- The tap is this whole repository, about 110 MB. Its address has to be given: without one,
  Homebrew looks for a repository called `homebrew-ghost`.
- With a Ghost in Applications already, `brew install` stops. Add `--adopt`, and Homebrew takes
  that copy over as it is.
- Homebrew knows macOS by its whole releases, so it asks for 13 where Ghost asks for 13.3.
- There is no apt or rpm repository, on purpose. It would need a signing key of its own and an index
  served with every version, and an installed deb or rpm updates itself.

### Updates stay Ghost's own

Ghost updates itself wherever it came from, and each of them is told so:

- **Homebrew** (`auto_updates`). On a Mac, `brew upgrade` compares the Ghost in Applications with
  the cask. One that has updated itself stays, and Homebrew notes its version. One that is behind
  is replaced: an open Ghost is asked to quit first, which ends what its chats are doing as the
  Dock's Quit does, and is opened again afterwards. On Linux, Homebrew leaves Ghost to its own
  update unless you name it or add `--greedy`.
- **Scoop.** `scoop update ghost-ade` downloads the new setup and runs it only when Ghost is behind
  and closed. `scoop hold ghost-ade` saves the download.
- **winget** (`RequireExplicitUpgrade`). `winget upgrade --all` passes over Ghost. Named, it runs the
  setup, which closes an open Ghost without asking.

What each of them takes along when it uninstalls Ghost is in
[uninstall.md](uninstall.md#package-managers).

### winget

winget reads one place, [microsoft/winget-pkgs](https://github.com/microsoft/winget-pkgs). Until
Ghost's files are there, winget does not know Ghost, so the website and the README name it only once
they are. Nothing else waits for it. A person has to send them, because the author of a pull request
there accepts Microsoft's contributor agreement:

1. After a release, on main, run `winget validate packaging/winget`.
2. In a fork of that repository, put the three files into `manifests/g/Ghost/GhostADE/<version>/` and
   open a pull request.

A version there installs for as long as its release is online, and `Publish` keeps the newest
fifteen. Send a newer one before fifteen newer ones are out, or winget offers a file that is gone. A
Ghost that is installed notices none of this: it updates itself.

### Checking the files

`.github/scripts/package-manifests.test.mjs` runs on CI and holds the committed files to what the
generator makes of the committed list. After a change to the generator, let the package managers
check them too. CI does not:

```sh
brew style itscool2b/ghost/ghost-ade
brew audit --cask --strict --os=all --arch=all itscool2b/ghost/ghost-ade
winget validate packaging/winget
```

## Standalone Linux server

Publish builds `ghost-serve_<version>_linux_x64.tar.gz` and
`ghost-serve_<version>_linux_arm64.tar.gz` on native Linux runners. The musl targets link
TLS statically. The desktop keeps using its system libraries. Each archive holds one executable
named `ghost`. The packaging step checks the ELF architecture, rejects a dynamic loader,
compares the reported version to `VERSION` and compares the archived bytes to the input.
The [installer test](../.github/scripts/server-install.test.mjs) uses a private home and
loopback HTTP fixture before any signing credential is provided. Tauri's signer binds the
version to each archive. The release tool verifies both signatures with the trusted public key.

The download page and the two server hashes in `apps/web/public/server-release.txt` are
published together. The [installer](../apps/web/public/install.sh) accepts only the native
archive whose bytes match both that list and GitHub's SHA256SUMS. The installed server's
`ghost serve update` also checks the detached signature, the signed version and the candidate's
reported version before replacing the executable. The public updater key is embedded at build
time. An optional daily check never restarts the service. See the
[server guide](server.md) for installation, pairing, updates and removal.

## The release tool

`ghost-release` (`crates/ghost-release`) is offline and fail-closed: no network, no private key, no
platform signing. It accepts an explicit plan and a directory containing exactly the nine named
package roles: a universal DMG, a universal `.app.tar.gz` updater, Windows x64 NSIS, Windows ARM64
NSIS, the Linux x64 AppImage, deb and rpm, plus the two Linux server archives.
The eight signed packages (all but the DMG) need
their Tauri `.sig` files. The tool cannot tell whether a file's declared architecture matches the
executable inside it; installing each package remains a separate check.

```sh
cargo run --locked -p ghost-release -- prepare path/to/release-plan.json path/to/artifacts path/to/new-stage
cargo run --locked -p ghost-release -- verify path/to/new-stage
```

`.github/scripts/release-plan.mjs` writes the plan from a directory of packages;
[the example plan](../crates/ghost-release/release-plan.example.json) shows its shape. Never
include a private key in a plan.

Preparation refuses existing output directories. It bounds each artifact at 512 MiB and metadata at
64 KiB, rejects leaf links and filenames outside the explicit directory, verifies prehashed Minisign
signatures using the supplied public key, and requires the signed version to equal the advertised
version. It streams the exact verified bytes into the new stage. Missing or invalid artifacts leave
`PREPARATION_INCOMPLETE` and no public manifests. A valid stage contains:

- `latest.json`, with both macOS architectures pointing to the universal updater, distinct Windows
  architecture entries including the NSIS-specific target keys, and Linux entries for the AppImage
  (`linux-x86_64-appimage` and the plain `linux-x86_64`, which the updater reads for an AppImage),
  the deb (`linux-x86_64-deb`) and the rpm (`linux-x86_64-rpm`).
  Separate linux-x86_64-serve and linux-aarch64-serve entries are reserved for server archives.
- `downloads.json`, the website's catalog, lists the version, notes, links, sizes and hashes.
  `signed` means the updater signatures verified. `windows_signed` records Authenticode checks
  on both Windows architectures. `macos_notarized` records the Mac app and disk image checks.
  `publisher_signed` covers **every platform**, including Linux. It stays false when only
  Windows and macOS have publisher signatures. The download page uses the individual flags
  for platform instructions. Regenerate the catalog from the verified packages.
- `SHA256SUMS` and `releases/<version>/SHA256SUMS`, covering package and detached-signature bytes.
- `releases/<version>/`, with copied packages and signatures: the files of the GitHub release.
- `release-plan.json` and `COMPLETE`, local preparation records that are not public release objects.

`verify` needs `GHOST_UPDATER_PUBLIC_KEY` from the independently trusted release configuration,
the same public key embedded in the application, never one read from the stage being checked. It
reads the staged bytes again and compares every generated manifest and checksum. Artifact opens
refuse leaf symlinks atomically.

The public catalog types are generated by `cargo run -p ghost-release -- export-types`; a Rust
parity test checks the committed TypeScript contract. The website reads the committed
`app/release-catalog.json`; with `GHOST_RELEASE_STAGE` set to a stage directory its build
verifies that stage and reads its catalog instead (`apps/web/tests/release.test.mjs`).

## Final verification commands and evidence

These commands are prepared for the final Windows/macOS integration checkpoint. They were not
dispatched to hosted CI by the release-readiness work. Run with the pinned pnpm and a qualified
native toolchain. Do not change platform policy if an executable is denied.

```sh
pnpm install --frozen-lockfile
node .github/scripts/check-instructions.mjs
node --test .github/scripts/acceptance-gates.test.mjs
cargo fmt --all --check
cargo test --workspace --all-features --locked
cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
bash .github/scripts/export-bindings.sh check target/final-bindings
pnpm lint
pnpm typecheck
pnpm test
pnpm --filter @ghost/desktop checks        # every browser check of the app and the site
pnpm --filter @ghost/web test:release
pnpm --filter @ghost/desktop tauri build --debug --no-bundle
```

With the frontend embedded, run the synthetic native app smoke on each target. `GHOST_SMOKE_AGENT`
must be unset. The script uses owned temporary profiles and the built-in demo driver, not a paid
vendor account:

```sh
# macOS
bash .github/scripts/run-smoke.sh target/debug/ghost all
# Windows, from the existing Git Bash runner
bash .github/scripts/run-smoke.sh target/debug/ghost.exe all
# Linux, on a display and a session bus of its own when there is no desktop session
xvfb-run -a -s "-screen 0 1440x900x24" dbus-run-session -- bash .github/scripts/run-smoke.sh target/debug/ghost all
```

The native harness covers real webview, IPC, actor, transcript, restart and quit paths. It does not
prove vendor compatibility, packaged installation or independent external WebDriver control. Keep
its result JSON and logs. The settings browser gate also runs Git reviews, setup, profile
controls, explicit steering and missing-transcript recovery in Chromium and WebKit. Those use synthetic commands and do not replace native acceptance.

CI's full run holds each browser check to a limit of its own and proves that every acceptance script of
the app and the site is in its list ([verification](verification.md)). The unsigned Build workflow
separately refuses stale bindings before compiling the frontend and does not request updater signing
material.

The Windows job that builds the app then runs an independent external WebDriver check against that
embedded debug app, using the built-in mock agent and an isolated disposable profile. It pins `tauri-driver`
2.1.0 and downloads Microsoft Edge Driver for the installed WebView2 runtime, validates its Microsoft
signature and version, and records the version/hash evidence. Ambiguous or missing runtimes fail
qualification instead of installing or updating browser software. The test performs real external
clicks and typing, observes output, interrupts a turn and reopens persisted history; it retains bounded
logs, a result report and screenshots without uploading the profile. This follows the official
[Tauri WebDriver setup](https://v2.tauri.app/develop/tests/webdriver/manual-setup/) and Microsoft's
[WebView2 driver requirement](https://learn.microsoft.com/en-us/microsoft-edge/webview2/how-to/webdriver).
The workflow is prepared, but only a successful hosted run qualifies that native gate. macOS remains
covered by the existing native app smoke and WebKit browser tests, with actual device acceptance
tracked separately.

Unsigned package compilation uses the existing manual `Build` matrix. Individual qualified hosts can
use the same explicit targets locally:

```sh
pnpm bundle --target universal-apple-darwin --bundles dmg
pnpm bundle --target x86_64-pc-windows-msvc --bundles nsis
pnpm bundle --target aarch64-pc-windows-msvc --bundles nsis
pnpm bundle --target x86_64-unknown-linux-gnu --bundles deb,rpm,appimage
```

For signed updater qualification add `--signed-updater` with the secret-store environment already
supplied. Do not put signing values in commands or logs. Verify the final packages after code signing,
notarization and stapling, then prepare the stage from those final bytes.

| Gate | Required evidence before calling it complete |
|---|---|
| macOS universal | Inspect both architecture slices, install and launch on Apple Silicon and Intel; verify configured minimum OS, signature, notarization and staple; retain existing profile data across upgrade |
| Windows x64 and ARM64 | Install, launch, upgrade and uninstall on each architecture; verify Authenticode and WebView2 behavior, including missing-runtime behavior; an upgrade retains user data, an uninstall deletes it as [uninstall.md](uninstall.md) describes, and both leave unrelated vendor processes running |
| Actual updater | An older published build finds, downloads and installs a newer one on each system; tampering and wrong-version signatures refuse installation; interrupted download retries; agents, PTYs, setup/Git work and unsaved drafts prevent unsafe install |
| Release route | `releases/latest/download/latest.json` serves the newest version's manifest; stable and staging tags stay separate; each package's bytes match its published checksum |
| Final visuals and power | Real Windows/macOS screenshots, accessibility and keyboard review against the chosen references; unlocked native visible/minimized/background power measurements and warm-launch timing |

Native verification also requires access to the signing identities, Windows ARM64 and
both Mac architectures, and an unlocked desktop for performance and privacy checks.
Keep a backup of the updater key outside the repository. A loopback update and checksum
checks alone cannot establish that an installed copy can update on each system. Record
the outcome of each upgrade from an earlier published build.

The M2-M5 audit's reviewed non-Git initialization, project terminal/editor controls and
capability-qualified extra folder forwarding are implemented and have focused local verification.
Readable chat export and portable folder resolution are also implemented with focused
verification; their final integrated Windows/macOS qualification remains pending. The account
lifecycle that stood here (recovery, passphrase storage, reset sync, device removal, Keep as Local
and Local import) was removed with Ghost's accounts on 16 November 2026.
Exact older-message native truncation/fork remains unsupported where the recorded protocol cannot
safely identify the requested boundary; the visible reviewed handoff keeps the source conversation
intact.

Source references checked for this implementation:
[Tauri Windows installers](https://v2.tauri.app/distribute/windows-installer/),
[universal macOS builds](https://v2.tauri.app/distribute/app-store/),
[updater artifacts and signatures](https://v2.tauri.app/plugin/updater/), and
[Windows code signing](https://tauri.app/distribute/sign/windows/).
