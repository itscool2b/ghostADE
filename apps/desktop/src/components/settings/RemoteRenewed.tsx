import { botNamed } from "@ghost/ui/graphite";
import { KeyRound } from "lucide-react";
import type { RemoteBotLink } from "../../bindings";
import type { BotChoice } from "../../lib/botCard";
import { Modal } from "../chat/Modal";
import { CopyField } from "./RemoteParts";
import { Notice } from "./SettingsRow";

interface Setup {
  readonly label: string;
  /** What goes on the clipboard: the address alone, or the lines or command that carry it. */
  readonly paste: (url: string) => string;
  readonly steps: readonly string[];
}

const PLAIN: Setup = {
  label: "Bot address",
  paste: (url) => url,
  steps: [
    "Add this address wherever your assistant takes a remote MCP server (streamable HTTP).",
    "Ask it to list your Ghost chats.",
  ],
};

/**
 * How each assistant takes an address with its key in it, in its own words. Hermes' and OpenClaw's
 * set a tool's timeout to five minutes whatever their defaults are: a bot that may wait longer for a
 * turn asks less often, and each time it asks costs it. How a bot is linked in the first place is in
 * botMessages.ts.
 */
const SETUP: Partial<Readonly<Record<BotChoice, Setup>>> = {
  grok: {
    ...PLAIN,
    steps: [
      "In the Grok Bot app, open Connect apps in the sidebar and choose Add a custom connector.",
      "Name it Ghost, choose Remote HTTPS, paste this address as the Server URL, then choose Add plugin.",
      "Ask your bot to list your Ghost chats.",
    ],
  },
  muse: {
    ...PLAIN,
    steps: [
      "In Muse, ask it to add a custom connector.",
      "Paste this address when it asks for the server's URL.",
      "Ask it to list your Ghost chats.",
    ],
  },
  hermes: {
    label: "Lines for Hermes' config",
    paste: (url) => `mcp_servers:\n  ghost:\n    url: "${url}"\n    timeout: 300`,
    steps: [
      "Add these lines to ~/.hermes/config.yaml (under mcp_servers, if you have one already).",
      "Send Hermes /reload mcp, or start it again.",
      "Ask it to list your Ghost chats.",
    ],
  },
  openclaw: {
    label: "Command for OpenClaw",
    paste: (url) => `openclaw mcp add ghost --url ${url} --transport streamable-http --timeout 300`,
    steps: [
      "Run this command on the computer OpenClaw runs on.",
      "Ask it to list your Ghost chats.",
    ],
  },
};

/**
 * A new address after renewing a link that keeps its key in it (one from before the card that links
 * a bot), shown once with its assistant's steps: the old one already stopped working.
 */
export function RenewedDialog({
  link,
  onClose,
}: {
  readonly link: RemoteBotLink;
  readonly onClose: () => void;
}) {
  const bot = botNamed(link.name);
  const setup = (bot && SETUP[bot]) || PLAIN;
  return (
    <Modal title={`A new address for ${link.name}`} size="md" onClose={onClose}>
      <div className="remote-step">
        <Notice tone="warning" icon={<KeyRound size={16} aria-hidden="true" />}>
          The old address stopped working. Put this one where the old one was; it is shown once and
          works like a password.
        </Notice>
        {bot === "hermes" ? (
          <p className="remote-note">
            A Hermes on this computer that you set up with Ghost's command already has the new
            address: there is nothing to change.
          </p>
        ) : null}
        <div className="remote-group">
          <CopyField value={setup.paste(link.url)} label={setup.label} />
          <ol className="g-numbered remote-steps">
            {setup.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </div>
      </div>
      <div className="g-dialog-actions">
        <button className="g-button g-button-primary" type="button" onClick={onClose}>
          Done
        </button>
      </div>
    </Modal>
  );
}
