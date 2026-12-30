# Ghost on a Linux server

The standalone server runs the same chat manager and encrypted remote service as the desktop.
It has a separate profile. It needs Linux, a regular user account and a home directory. It has
no window and needs neither GTK nor WebKit. Use a separate Linux account if people or programs
you do not trust have access to your usual account. Agents run as that account, with its files,
network access and command-line credentials.

## Install on a Linux server

Use a regular Linux account on x64 or ARM64 with system CA certificates, curl, GNU tar,
gzip and sha256sum. Save and inspect the script, then run it without sudo.

```sh
curl -q --proto '=https' --proto-redir '=https' -fsSL https://onghost.dev/install.sh -o ghost-install.sh
less ghost-install.sh
sh ghost-install.sh
~/.local/bin/ghost serve
```

The installer selects an archive for your system. It checks the archive against the SHA-256
published by the site from the signature-verified release and against GitHub's checksum list.
It checks that the archive contains one program with the requested version before putting it
in `~/.local/lib/ghost-serve/ghost` and linking `~/.local/bin/ghost`. A different existing
command is left alone. The installed program can [check for a signed update](#update-an-installed-server). You can also download an archive and its detached signature from the
[release](https://github.com/itscool2b/ghostADE/releases/latest).

## Start from source

From the repository with Rust installed, build and run the server in a terminal. The examples
use the Cargo binary name. If you install it as `ghost`, replace `ghost-serve` with `ghost`.

```sh
cargo build --locked -p ghost-serve
target/debug/ghost-serve serve
```

In another terminal on the same machine, list the agents and register a project.

```sh
target/debug/ghost-serve serve status
target/debug/ghost-serve serve agents
target/debug/ghost-serve serve add ~/work/example
target/debug/ghost-serve serve pair
```

Install and sign in to the agents as this Linux user. Use `serve sign-in` when Ghost's relay
requires a Ghost account. The email code is entered privately with `systemd-ask-password`.
The server first tries Secret Service through `/usr/bin/secret-tool`. If it cannot save there,
it saves the session in a private file and tells you. Treat the entire server folder as secret.

Open the single-use pairing link or scan the QR code on your own device. Anyone with that link
can try to pair before it expires. Use a private terminal without session recording. The
server refuses to print links to a file or pipe. Pairing and bot sign-in are separate.

## Link a bot

Run `serve link grok` or use another supported bot kind. Give the bot the displayed MCP
address. Run `serve status` to see who asked. Compare the displayed number to the sign-in
page, then use `serve approve <request-id> --read-only` for reading or omit `--read-only`
to allow chat messages. Use `serve refuse <request-id>` to decline. For clients that cannot
sign in, `serve bot <name> --read-only` creates a private address that already grants access.
Share it only with the intended client. Links made here cannot approve agent requests, grant
full access or publish changes. They can see every project in this server profile.

Run `serve status` to list devices and bots. Use `serve unpair <device-id>` or
`serve unlink <bot-id>` to revoke access. The relay uses the same checks as the desktop.
Remote traffic starts with an outbound connection. The local bot helper uses only loopback.
The owner commands use a Unix socket inside `~/.local/share/ghost-serve`, check the peer's
user ID in both directions, and refuse an unowned or publicly readable server directory.

### Connect a local MCP client

Use `ghost serve local-bot my-assistant --read-only` for a client on the same Linux account.
The command prints the path to a private link file. In the client's MCP settings choose stdio,
set the executable to the full path to `ghost`, and pass `--ghost-bot-helper`, `--link-file`
and that path as three separate arguments. The helper reads the file at each call and reaches
the running server on loopback. Only the file path goes in the client settings. Removing the
bot with `ghost serve unlink <bot-id>` also removes the file.

## Run as a user service

Install the executable at a stable location before writing the unit. Never use sudo.

```sh
ghost serve --install
systemctl --user daemon-reload
systemctl --user enable --now ghost.service
```

Use `loginctl enable-linger` if you want the service to keep running after you log out.
A second server cannot open the same profile. Stop the foreground process with Ctrl+C or
SIGTERM. Ghost closes remote access, stops agents and waits for the chat store to save.

To remove the unit, first unlink bots and devices you no longer want, then run
`ghost serve sign-out` while Ghost is running. Use `systemctl --user disable --now ghost.service`,
`ghost serve --uninstall` and `systemctl --user daemon-reload`. If you enabled lingering solely
for Ghost, you can turn it off with `loginctl disable-linger`. Removing the service leaves
the profile and executable in place.

## Update an installed server

From the Linux account that installed Ghost, run the following commands.

```sh
ghost serve update
ghost serve --version
```

Ghost checks for a newer stable version for this computer. It compares the archive to the
checksums on the Ghost website and GitHub, verifies the signature and version with the
public key built into the installed program, and checks the new program's version. A failed
check leaves the current installation in place. Only the executable under
`~/.local/lib/ghost-serve` can be replaced. This command is local to the server owner.

Updates are manual by default. To check one minute after startup and then daily, run
`ghost serve --auto-update` in the foreground or use `ghost serve --install --auto-update`
when creating the user unit. To change that choice on an existing service, stop the service,
remove the generated unit with `ghost serve --uninstall` and repeat the [setup](#run-as-a-user-service)
with or without the flag. Your profile stays in place.

The current process keeps running its previous version until you restart it. For the
user service, run the following commands once the installer succeeds.

```sh
systemctl --user restart ghost.service
~/.local/bin/ghost serve status
```

If you started Ghost in the foreground, press Ctrl+C in that terminal, then run
`~/.local/bin/ghost serve`. The profile, project registrations, chats, devices and
bot links stay in place. Reconnect any local MCP clients to load the updated helper.

## Scope

New chats start in Ask mode. Only projects added by the server owner can be chosen remotely.
A chat without a project uses a private folder. The server runs stored schedules. The desktop's
browser, device previews, provider-account switching, settings pages and bot callback delivery
are unavailable. To update a build from source, rebuild it.
