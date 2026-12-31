# The harness watch

The agents Ghost drives ship new builds every few days. A renamed option or a dropped capability
used to be found by a person whose chat stopped working. The harness watch finds it first: every
day it installs the newest release of each watched agent on GitHub's machines and compares what
the agent does with a contract committed here. When they differ, the run goes red and one issue
(label `harness-watch`) says what is gone and what is new.

Hermes has a deeper watch of its own ([hermes.md](hermes.md)). This one holds **no account and
no key for any agent** and reaches no real model, so it costs nothing and cannot leak anything.

| Agent | Installed from | What is watched | Contract |
|---|---|---|---|
| Grok Build (npm) | `@xai-official/grok@latest` (npm) | What its ACP server advertises (`initialize` only: its model cannot be replaced, so no turn runs) | `.github/harness/contract-grok.json` |
| Grok Build (unified) | [Latest Linux build](https://x.ai/cli/unified/latest), checked against its SHA-256 | The same ACP handshake, with no session | `.github/harness/contract-grok-unified.json` |
| Pi | `@earendil-works/pi-coding-agent@latest` (npm, without install scripts, as Ghost installs it) | The RPC commands Ghost sends, a text turn and a turn that writes a file, against the scripted model; that Ghost's session extension registers; Ghost's approvals and Plan mode in that Pi; and that as the asker of a side chat it reads and changes nothing | `.github/harness/contract-pi.json`, and the facts in `pi-control.mjs` |
| Oh My Pi | `@oh-my-pi/pi-coding-agent@latest` (npm, with Bun, which runs it) | What its ACP server advertises, a text turn, a turn that writes a file and one that is stopped, a form of each kind its `ask` tool makes with the answers Ghost gives, and a plan refined and then approved, all against the scripted model | `.github/harness/contract-omp.json` |

## Pi: two whole turns for nothing

Pi takes any OpenAI-compatible endpoint as a provider of its own, so `pi-contract.mjs` starts the
scripted model the Hermes watch uses (`fake-model.mjs`) on the same machine, writes a
`models.json` naming it into an agent folder made for the run (`PI_CODING_AGENT_DIR`), and starts
Pi in RPC mode with no session file. It then sends what Ghost's Pi driver sends
(`crates/ghost-drivers/src/pi`): `get_state`, `get_available_models`,
`get_available_thinking_levels`, `get_commands`, `get_session_stats`, `clear_queue`,
`set_model`, `set_thinking_level`, `prompt` twice and `abort`. The facts are which commands
answered, the keys of each reply, each event's keys, the order of the events that make a turn,
that the tool turn really wrote its file, that Ghost's extension registered, and that Pi still
has the `/mcp` command Customize names for it.

Run it by hand against any Pi (nothing of your own Pi is read or written):

```sh
node .github/scripts/pi-contract.mjs --entry <path to pi's dist/bundle/cli.js>   --extension crates/ghost-drivers/src/pi/shared-mcp.ts --against .github/harness/contract-pi.json
```

The same run then starts the newest Pi again with Ghost's control extension
(`crates/ghost-drivers/src/pi/ghost-control.ts`, [pi.md](pi.md)) and plays Ghost's part with
`pi-control.mjs`: it refuses, allows and dismisses a write under Ask, writes on Full auto without
a question, checks that a command without the session's secret changes nothing, and walks Plan
mode (no write tool, the plan reaches Ghost, approval brings the write tool back). Then it starts
Pi as the asker of a side chat ([side-chat.md](side-chat.md)), with a small stand-in for Ghost's
reading server, has the model call tools that write, and looks whether the folder is as it was. Each
of its facts prints as `ok` or `gone`; a `gone` fact makes the run drift and joins the contract's
lines in the issue. By hand:

```sh
node .github/scripts/pi-control.mjs --entry <path to pi's dist/bundle/cli.js>   --extension crates/ghost-drivers/src/pi/ghost-control.ts
```

Recorded on 1 December 2026 with Pi 1.7.0. Pi 1.0.2, the version Ghost was built against, differs
from it by two added fields only (`agent_settled.aborted`, `tool_execution_end.durationMs`): the
same commands answer with the same keys, and both turns stream the same events in the same order.

## Oh My Pi: what it asks, word for word

Ghost refuses a request it cannot show whole, so what this agent asks is the part that breaks.
`omp-contract.mjs` starts the same scripted model, names it as a provider in an agent folder made
for the run (`PI_CODING_AGENT_DIR`), and opens `omp acp` as Ghost's driver does. The prompts script
the model's own calls (`Call these tools in turn: …`), so Oh My Pi asks one of each form its `ask`
tool can make: a choice with a field for another answer, a form of every kind of field, and a deck
of yes or no. In its plan mode it writes a plan and submits it, which there is a command in its
shell (`propose <plan>`) and no tool. Each request is a fact word for word (`asks`), and so is what
the model hears of every answer (`hears`) and where the turn ended (`after`).

The answers are the ones Ghost's cards make. A test of the driver
(`crates/ghost-drivers/src/acp/callbacks_tests.rs`) reads this same contract, shows every request in
it and makes each of those answers, so neither half can change alone.

Run it by hand against any Oh My Pi (nothing of your own is read or written):

```sh
node .github/scripts/omp-contract.mjs --program <path to omp> --against .github/harness/contract-omp.json
```

Recorded on 26 December 2026 with Oh My Pi 19.8.14. Version 19 came out on 19 November 2026 and
changed what `ask` sends. Ghost accepted only 18, said "Unavailable" to everybody who had updated,
and once let in it would have refused most of the new forms: found five weeks later, by reading its
source. That is why it is watched, and why no agent of the catalog has a highest version any more
but OpenCode's first line, which is a connection of its own.

## Grok Build: what it checks, and what it cannot

`acp-probe.mjs` starts the agent's ACP server and sends `initialize`. The reply names the
protocol version, the agent's capabilities and its sign-in methods; `acp-contract.mjs` turns
those into sorted facts (the same script the Hermes watch uses) and compares them.

Without an account an agent will not open a session, so the modes, options and slash commands of
a session are **not** watched. To look at those by hand on a computer where the agent is signed
in (nothing is sent to a model):

```sh
node .github/scripts/acp-probe.mjs --session --out grok.jsonl -- grok --no-auto-update agent --no-leader stdio
node .github/scripts/acp-contract.mjs grok.jsonl
```

Do not commit that output as it is: a session lists the person's own skills and MCP servers as
commands and notices.

## When it goes red

1. Read the issue: `gone` lines are facts Ghost recorded that the new release no longer
   advertises, `new` lines are ones it added.
2. A `gone` capability or sign-in method Ghost uses is a bug to fix before people update. A
   `new` one is a feature to consider.
3. Update the contract in the same pull request as the fix, so the watch is green again:
   run the workflow by hand (Actions, Harness watch, Run workflow), take `contract.json` from
   its `harness-evidence-<agent>` artifact, and commit it as `.github/harness/contract-<agent>.json`.

The same drift on the next day's build adds nothing to the issue; a changed drift adds a comment.

## Security

The agent and its installer are upstream code. They run in a container that sees the repository
read-only and one evidence folder, with no runner environment, no secret and no Docker socket
(the same split as the Hermes watch, for the same reason: code that runs on a runner itself can
write that branch's build caches, which release builds restore). The job that writes the issue
runs nothing from the agent, and treats what the watch left as text: it only ever appears inside
a code block, cut to a limit, with control characters removed and every run of three or more
tildes cut to two, so nothing in it can close the block.

## Grok Build 2

The [unified installer](https://x.ai/cli/unified/install.sh) publishes its [current version](https://x.ai/cli/unified/latest) separately from [Windows](https://x.ai/cli/unified/latest-windows). A 2.x or later installation checks that feed. npm installs and 1.x stay on the npm channel. Ghost compares the first version in `grok --version`. A unified build may also print an older public version for compatibility.

The installer can make `cursor-agent` an alias. When that command identifies itself as Grok or resolves to Grok's installed agent host, Ghost skips the alias and looks for a separate Cursor installation. An explicit Cursor choice never silently starts a different executable.

On 30 December 2026, a clean Windows copy of 2.0.31, checked against the vendor checksum and publisher signature, answered `initialize` with ACP 1, image and embedded context support, HTTP and SSE for MCP, session load, list, resume and close, and Grok's browser sign-in. Compared with the 1.0.97 record it advertises listing turns and omits the two search overrides. This check involved no account, no session, no prompt and no update to an existing installation. Models, session options, sign-in and actual tools still need separate verification with an account.

## Grok Build 1.0.97 on 1 December 2026

There is no separate "Cursor CLI inside Grok": Grok Build is one program, `grok`, and since late
November 2026 its installer also puts an `agent` command beside it (the name Cursor's CLI uses),
which is the same program. Cursor's own `cursor-agent` is still a separate install and still
works; Ghost keeps both entries. What changed for Ghost is what Grok Build reads:

- **MCP servers from Cursor and Claude Code.** `grok mcp list` names `~/.cursor/mcp.json` as a
  source, and a session also loads the servers of `~/.claude.json`. Ghost's check for a shared
  server of the same name reads those for a Grok chat too (`session/shared_mcp.rs`).
- **Skills and hooks from Cursor and Claude Code** appear as Grok's commands and hooks.
- **Sign-in.** `initialize` offers `cached_token` only when `~/.grok/auth.json` holds a sign-in,
  beside `grok.com` (the browser sign-in) which is always there. A session opens with no
  `authenticate` call when the token is cached. Without one, `session/new` answers -32000
  "Authentication required" (1.0.100, 4 December 2026, from a scratch home), which Ghost shows as
  its sign-in card with `grok login`. Grok Build has no command that reports a sign-in.
- **A session's reply** has `models`, `configOptions` (`model`, and `reasoning_effort` in the
  category `thought_level` with `low`, `medium`, `high`, `xhigh`) and no `modes`: Grok Build
  advertises no plan or permission modes over ACP.
- **Its own slash commands** over ACP: `compact`, `context`, `session-info`, `always-approve`,
  `plugins`, `reload-plugins`, `hooks-list`, `hooks-add`, `hooks-remove`, `hooks-trust`,
  `hooks-untrust`, `deep-research`, `workflow`, `goal`, `feedback`, `resume-claude`,
  `resume-codex`, `resume-cursor`. There is no `mcp` command in a session; MCP servers are
  managed with `grok mcp` in a terminal.
- The terminal program accepts `--permission-mode` (`default`, `acceptEdits`, `auto`, `dontAsk`,
  `bypassPermissions`, `plan`), which is what Ghost passes for a terminal chat.
