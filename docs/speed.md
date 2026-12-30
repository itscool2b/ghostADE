# Speed and agent controls

In **New chat**, choose an agent, then open the model menu for that chat. The same menu is in the message box during a conversation. It shows the controls that the agent and model offer. For a default, open **Settings > General > New chats**. See [how the list is refreshed](desktop-customization.md#model-lists-after-an-update) if an agent just changed.

The bolt beside the model changes **Speed**. With two speeds, press it to switch. With more, choose from the list. The keyboard shortcut is Ctrl+Shift+Period on Windows and Linux or Command+Shift+Period on Mac. The model menu also shows the cost warning and the reason a speed is unavailable. A faster answer can use more of the account's allowance or credits.

The selected speed applies to the next eligible turn. Changing models can hide a speed if the next model does not offer it. The mark on a finished answer comes from the agent's report. A provider can switch speeds during a turn, including during a cooldown.

## Which controls appear

Ghost uses the connection's own list. Available choices vary with the version, model and account. **Thinking** sets the reasoning effort. **Speed** requests a service tier. **More options** holds the remaining switches and lists the connection supplies. The access control is separate.

| Agent | What the connection supplies |
| --- | --- |
| Codex | The app server lists models, reasoning levels and per-model service tiers. Ghost sends the selected tier with the turn. Standard requests the default tier explicitly. |
| Claude Code | The native session describes models and effort. Ghost waits for the active model before enabling Fast, follows the agent's availability and cooldown messages and checks that Fast is off before sending an ordinary turn. |
| Pi | The native RPC connection lists models grouped by provider and the available thinking levels. Its model and thinking commands have no separate speed switch. |
| Antigravity | The ACP connection supplies session options, modes and models. The text-only connection has no live picker. |
| Cursor | The ACP connection's advertised options and models determine the list. The agent can expose choices for a particular mode. |
| Grok Build | Ghost reads options from the active ACP session. The text-only connection has no live picker. |
| Hermes | Ghost accepts the older ACP mode and model lists as well as session options. The installed gateway determines which choices exist. |
| oh-my-pi | Ghost reads the ACP session's options. These can differ from Pi's native controls. |
| OpenCode | Each connection supplies its own ACP options. A different installed version can offer a different set. |

ACP is the Agent Client Protocol. An ACP connection can name speed through a switch or a list. Ghost uses the option's category, identifier or name to recognize it. The rest of the advertised switches and lists stay available even if they have no dedicated button. A model name alone never enables a service tier.

Settings such as response summaries, verbosity, personality, web search and network policy have no corresponding editable session option in Ghost's native Codex adapter. Configure them in the provider where supported. Ghost keeps tool permissions and network access separate from speed. Claude Code's own settings and commands continue to work through its session.

## Unattended work

Scheduled jobs, automatic continuations and ordinary bot requests run at the ordinary speed, including after an earlier faster turn. A bot can request a speed for an individual message where allowed. That request travels with the message if queued. If the agent cannot confirm a required change before sending, Ghost reports the failure and leaves the message unsent. Inspect the agent's status before retrying.

## Checking a change

The session tests under `crates/ghost-core/src/session/tests/speed.rs` cover queued messages, account limits and unattended work. The Codex, Claude and ACP driver tests cover the protocol and unavailable choices. Run `node apps/desktop/scripts/check-speed.mjs` for the browser fixtures in both appearances. None of these checks sends a paid prompt.
