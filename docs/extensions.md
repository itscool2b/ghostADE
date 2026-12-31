# Extensions

Enable Extensions in Settings under Experiments. Open Extensions, choose Add an extension
and select a folder or enter a GitHub repository address. Ghost reads the manifest and
shows the source, the programs it would run, any missing executables and the permissions
it wants. No package manager runs during installation. Review changes before accepting
an update. An update can run new code even if the permissions stay the same.

**Install only programs you trust.** An extension runs under your operating system account.
It can read files or use the network on its own. The permissions you choose apply to what
it does through Ghost. Leave Read off to give it no command link. If you allow it to read,
choose which projects it can see. All projects also includes projects added later.
A daily start limit counts new chats and messages. Approval, full access and publishing
are separate choices.

Use the menu on an installed extension to turn it off, stop a running program, review its
permissions, open Activity, review a new version or remove it. Switching the experiment
off stops running programs and keeps what was installed. Each profile has its own switch.

## Write an extension

The folder contains a [manifest](../examples/extensions/ghost-extension.schema.json)
named `ghost-extension.json` and all the files needed to run it. Commands and events
each specify an argument list, with the executable first. Ghost never joins them into a
shell command. A command can appear in the palette, the chat menu or both. A command
can send standard output to a chat card, the activity log or the clipboard. Only an
explicit command can use the clipboard. Cards display text without loading external images.

An event can be `chat_finished`, `chat_asks`, `chat_failed`, `checks_failed` or
`schedule`. A schedule needs `every_minutes` from 5 through 10080. It runs while
Ghost is open. Programs get 60 seconds by default and at most 600. Ghost runs up to
four at once and switches an extension off if it starts itself too often.

The executable receives a limited environment. Ghost passes the extension ID in
`GHOST_EXTENSION`, a private directory for its data in `GHOST_EXTENSION_DATA`,
and the command or event name in `GHOST_EXTENSION_COMMAND` or `GHOST_EXTENSION_EVENT`.
A command for a chat or a chat event also gets `GHOST_EXTENSION_CHAT`. With permission,
call the [local command](command.md) using the executable at `GHOST_COMMAND`.
The command reads its own link from the path in `GHOST_EXTENSION_LINK`. Never
print that file or send it to a server. The app checks that the connecting process
belongs to the running extension and the current profile.

## Try the examples

Both examples use Node.js and have no package dependencies. Add an individual folder
from [examples/extensions](../examples/extensions), not the parent folder.

* [Last answer](../examples/extensions/last-answer) needs Read for the selected project.
  From a chat, run Copy the last answer. It copies the latest completed answer available
  through `ghost read`. The command may shorten a long answer.
* [Notify](../examples/extensions/notify) needs no Ghost permissions. It sends only an
  event name to your HTTPS endpoint when a chat finishes. Put its address on one line in
  `extensions/notify/data/webhook.txt` inside the profile's folder. Keep it out of the
  repository. Without this file the program logs a setup reminder and sends nothing.

Run `node --test examples/extensions/examples.test.mjs` to test the examples offline.
