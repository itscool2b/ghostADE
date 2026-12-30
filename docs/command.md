# Ghost in a terminal

In Settings under Tools, turn on **Use ghost in a terminal**. Opening a new terminal picks up changes to your search path. The setting shows the executable you can call directly and warns if a different program named `ghost` comes first.

```sh
ghost .
ghost task "Fix the failing test" --wait
ghost inbox --json
ghost chats
ghost read <chat>
ghost send <chat> "Try the smaller fix" --now
ghost stop <chat>
ghost help send
```

Run `ghost help` for the short list. While Ghost is running, `ghost help <word>` uses the arguments this link can actually send. `--json` prints the original result. Use `-` in place of a message to read it from standard input. Ctrl+C stops waiting and leaves the work running.

A bare `ghost` opens the window. `ghost .` or `ghost open <folder>` offers that folder in the current profile. An existing project opens in New chat on its matching folder. A new location still needs your review. If another draft is open, finish it first. When needed, the command can start the installed application and wait briefly for the local connection.

## Who may do what

The terminal link starts off. Turning it on lets programs running as you use this profile's chat tools. The desktop checks link identity, expiry, pause, project access, caller and permissions on the local connection. A link works without remote access. Enable **Agents in a chat may use it** separately if an agent needs the command. Leave it off to refuse calls from chats. Treat the terminal as a local program with the rights of your operating system account.

Use `ghost acp` to connect an editor or another program that speaks the Agent Client Protocol over standard input and output. It uses the same local link. Standard output carries the protocol. Turning the command off revokes its link. Existing chats stay in Ghost.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Done |
| 1 | Failed, refused or timed out |
| 2 | Invalid arguments |
| 3 | Waiting for your answer |
| 4 | Ghost could not be reached |

## Installation

On Windows, the installer includes a console program at `bin\ghost.exe` beside the main application's folder. The switch appends that directory to your user Path. On macOS and AppImage it creates `~/.local/bin/ghost`. If that directory is missing from PATH, copy the line in Settings into your shell configuration. Debian and RPM packages already include `/usr/bin/ghost`. Private data folders and debug builds leave the machine's search path alone. See [uninstalling](uninstall.md) for cleanup behavior.
