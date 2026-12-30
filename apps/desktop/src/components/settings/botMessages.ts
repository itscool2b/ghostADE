import { atStart, type BotChoice } from "../../lib/botCard";

/*
 * What a person gives a bot so that it links itself (docs/remote-sessions.md, "Linking a bot"): the
 * message they send it, and the steps for doing the same by hand. All of it is written here and
 * nowhere else. None of it holds a key: an address names the computer for ten minutes and opens
 * nothing, and what is made for a bot on this computer is a path to a file only its owner reads.
 */

/** Ghost's own page for assistants, which every bot is asked to keep. */
export const SKILL = "https://onghost.dev/skill.md";

/** The command that keeps Ghost's skill in Hermes, which reads that page as a skill as it stands. */
export const HERMES_SKILL = `hermes skills install ${SKILL}`;

/** What stands in a message: words, or something to be taken to the letter. */
export type Part = string | { readonly exact: string };

/** One step of a list: words, or words with something exact among them. */
export type Step = string | readonly Part[];

export interface BotMessage {
  readonly opening: string;
  readonly points: readonly (readonly Part[])[];
  readonly closing: string;
}

const exact = (text: string): Part => ({ exact: text });

const OPENING = "Link yourself to Ghost, the app on my computer that runs my coding agents.";
const CLOSING =
  "From then on, give my coding work to Ghost and tell me when it is done or needs me.";
const INBOX: readonly Part[] = ["Then call ", exact("inbox"), " and tell me what needs me."];
const LOCAL_HOOK = ["Show me how to add your webhook under Call back in Ghost."];
const KEEP: readonly Part[] = ["Keep ", exact(SKILL), " as a skill."];

/**
 * The bots a message links, and how each is asked to add an address: the words its maker documents,
 * or the ones that were seen to work. An address is never followed by a mark of its own, which a
 * reader could take for a part of it.
 */
const ASKED: Partial<Record<BotChoice, (address: Part) => readonly Part[]>> = {
  grok: (address) => [
    "Add a custom connector called Ghost: ",
    address,
    " (remote MCP, OAuth). It needs no key, so never ask me for one.",
  ],
  muse: (address) => [
    "Create a Custom Connector named Ghost for this remote MCP server: ",
    address,
    " (use Streamable HTTP with OAuth authentication and start the secure sign-in).",
  ],
  instinct: (address) => [
    "Add this MCP server yourself, by address, as streamable HTTP with OAuth. Name it Ghost: ",
    address,
  ],
  hermes: (address) => ["Add this MCP server with OAuth. Name it ghost: ", address],
  openclaw: (address) => [
    "Add this MCP server with OAuth, by your own ",
    exact("openclaw mcp add"),
    " command, then connect it and send me the sign-in link. Name it ghost: ",
    address,
  ],
  other: (address) => [
    "Add this remote MCP server and name it Ghost: ",
    address,
    " (streamable HTTP, OAuth). It needs no key, so never ask me for one.",
  ],
};

/**
 * Whether a bot is linked by a message. The others (Poke, Dots, Claude) add a server on a page of
 * their own, which the card opens instead.
 */
export const takesMessage = (bot: BotChoice): boolean => ASKED[bot] !== undefined;

/** The message for a bot that reaches Ghost through its address. */
export function addressMessage(bot: BotChoice, address: string): BotMessage {
  const ask = ASKED[bot] ?? (ASKED.other as NonNullable<(typeof ASKED)["other"]>);
  return {
    opening: OPENING,
    points: [
      ask(exact(address)),
      ["Show me the sign-in. I approve it in Ghost."],
      INBOX,
      KEEP,
      ...(bot === "grok"
        ? [
            [
              "If you can, create a Ghost webhook routine. Send its URL and key privately to ",
              exact("wake_me"),
              ", then return its proof. Never put the key in chat.",
            ],
          ]
        : []),
    ],
    closing: CLOSING,
  };
}

/** The bots that can run on this computer, where Ghost's own helper reaches it without the relay. */
export type BotHere = "hermes" | "openclaw";

export const runsHere = (bot: BotChoice): bot is BotHere => bot === "hermes" || bot === "openclaw";

/** Where a link for a bot on this computer is: Ghost's own program, and the file with its key. */
export interface HereAt {
  readonly program: string;
  readonly file: string;
}

/**
 * The command that registers Ghost's helper with a bot on this computer, as one line for a
 * terminal. OpenClaw is given five minutes for a tool, so that a call may wait for an agent's turn;
 * Hermes gives as long by itself.
 */
export function hereCommand(bot: BotHere, { program, file }: HereAt): string {
  return bot === "hermes"
    ? `hermes mcp add ghost --command "${program}" --args --ghost-bot-helper --link-file "${file}"`
    : `openclaw mcp add ghost --command "${program}" --arg --ghost-bot-helper --arg --link-file --arg "${file}" --timeout 300`;
}

/** The message for a bot on this computer. */
export function hereMessage(bot: BotHere, at: HereAt): BotMessage {
  const command = exact(hereCommand(bot, at));
  return {
    opening: OPENING,
    points:
      bot === "hermes"
        ? [
            ["Run this here, and answer Y when it asks about tools: ", command],
            ["If its tools are missing, ask me to send ", exact("/reload mcp")],
            INBOX,
            KEEP,
            LOCAL_HOOK,
          ]
        : [["Run this here: ", command], INBOX, KEEP, LOCAL_HOOK],
    closing: CLOSING,
  };
}

/** A message as it is sent: plain lines, the points numbered. */
export function messageText({ opening, points, closing }: BotMessage): string {
  const said = (parts: readonly Part[]) =>
    parts.map((part) => (typeof part === "string" ? part : part.exact)).join("");
  const list = points.map((parts, at) => `${at + 1}. ${said(parts)}`).join("\n");
  return `${opening}\n\n${list}\n\n${closing}`;
}

/** What a bot's own page is called on the button that opens it, for the ones that can be opened. */
const OPENS: Partial<Record<BotChoice, string>> = {
  grok: "Grok Bot",
  muse: "Muse",
  instinct: "Instinct",
  poke: "Poke",
  dots: "ChatGPT",
  claude: "Claude",
};

export const opens = (bot: BotChoice): string | null => OPENS[bot] ?? null;

/** A bot that takes no message: what to do on the page the card opens. */
export interface OwnPage {
  /** Its page opens with the name and the address in it; else the address is copied for it. */
  readonly filled: boolean;
  readonly steps: readonly Step[];
  /** What it takes on the bot's side, where not every account has it. */
  readonly note?: string;
}

const PAGES: Partial<Record<BotChoice, OwnPage>> = {
  poke: {
    filled: true,
    steps: [
      "Open Poke. The name and the address are filled in.",
      "Add the integration and sign in.",
      "Approve it here.",
    ],
  },
  dots: {
    filled: false,
    steps: [
      "On ChatGPT's Plugins page, choose Add custom MCP server.",
      "Name it Ghost, paste the address and choose OAuth.",
      "Create it as a plugin, install it and sign in.",
    ],
    note: "ChatGPT offers this on the web, for Business, Enterprise and Edu plans.",
  },
  claude: {
    filled: true,
    steps: [
      "Open Claude. The name and the address are filled in.",
      "Choose Add, then Connect, and sign in.",
      "Approve it here.",
    ],
  },
};

export const ownPage = (bot: BotChoice): OwnPage | null => PAGES[bot] ?? null;

/**
 * How what a bot needs was handed over: it is in the bot's own box, it is on the clipboard and the
 * bot was opened, it is on the clipboard alone, or it is there and the bot did not open.
 */
export type Given = "along" | "opened" | "copied" | "unopened";

/**
 * The line over what a bot is given: what to do with it, and once that is done what comes next. It
 * is one line of the card in every case, so nothing under it moves when it was copied.
 */
export function givenWords(bot: BotChoice, name: string, given: Given | null): string {
  const app = opens(bot) ?? name;
  if (ownPage(bot)) {
    if (given === null) return `${app} adds Ghost on its own page. Then you approve it here.`;
    if (given === "along") return `${app} opened with the address filled in. Then approve it here.`;
    if (given === "unopened") return `Copied, but ${app} did not open. Paste the address there.`;
    return `Copied. Paste the address in ${app}, then approve it here.`;
  }
  switch (given) {
    case null:
      return `Send this to ${name}. Nothing is linked until you approve it here.`;
    case "along":
      return `${atStart(name)} has it in its box. Send it there, then approve it here.`;
    case "opened":
      return `Copied. Paste it in ${name}, then approve it here.`;
    case "copied":
      return `Copied. Send it to ${name}, then approve it here.`;
    case "unopened":
      return `Copied, but ${name} did not open. Paste it there yourself.`;
  }
}

/** The same without a message: what to copy, and where it goes in that bot. */
export interface ByHand {
  readonly label: string;
  readonly copy: string;
  /** What is copied is a command for a terminal. */
  readonly command: boolean;
  readonly steps: readonly Step[];
}

/** How an address is added by hand, bot by bot. */
export function byHand(bot: BotChoice, address: string): ByHand {
  const plain = { label: "Address", copy: address, command: false };
  switch (bot) {
    case "grok":
      return {
        ...plain,
        steps: [
          "In Grok Bot, open Connect apps in the sidebar and choose Add a custom connector.",
          "Name it Ghost, choose Remote HTTPS and paste the address as the Server URL.",
          "Choose Add plugin and sign in.",
        ],
      };
    case "muse":
      return {
        ...plain,
        steps: [
          "Ask Muse to create a custom connector.",
          "Give it the address as the server's URL, and say it signs in with OAuth.",
          "Press Connect on the card it shows.",
        ],
      };
    case "instinct":
      return {
        ...plain,
        steps: [
          "In Instinct, open Settings, then MCP connections, if your account has it.",
          "Add a server named Ghost with the address.",
          "Sign in when it asks.",
        ],
      };
    case "hermes":
      return {
        label: "Command for Hermes",
        copy: `hermes mcp add ghost --url ${address} --auth oauth`,
        command: true,
        steps: [
          "Run this on the computer Hermes runs on.",
          "Open the link it prints and approve here.",
          ["Send Hermes ", exact("/reload mcp"), ", or start it again."],
        ],
      };
    case "openclaw":
      return {
        label: "Command for OpenClaw",
        copy: `openclaw mcp add ghost --url ${address} --transport streamable-http --auth oauth --timeout 300`,
        command: true,
        steps: [
          "Run this on the computer OpenClaw runs on.",
          [
            "Run ",
            exact("openclaw mcp login ghost"),
            ", open the link it prints and approve here.",
          ],
        ],
      };
    default:
      return {
        ...plain,
        steps: [
          "Add the address wherever your bot takes a remote MCP server (streamable HTTP).",
          "Choose OAuth if it asks how to sign in.",
          "Approve it here.",
        ],
      };
  }
}

/** How a bot on this computer is given its command by hand, once its link is made. */
export function byHandHere(bot: BotHere): readonly Step[] {
  return bot === "hermes"
    ? [
        "Run this in a terminal on this computer.",
        "Hermes asks which tools to turn on: press Enter for all of them.",
        ["Send Hermes ", exact("/reload mcp"), ", or start it again."],
      ]
    : ["Run this in a terminal on this computer.", "OpenClaw has the tools from its next turn on."];
}

/** Ghost's helper as any other program on this computer starts it: as a local MCP server. */
export const helperCommand = ({ program, file }: HereAt): string =>
  `"${program}" --ghost-bot-helper --link-file "${file}"`;

/** Where a bot that cannot sign in takes a key. Never into its chat, which keeps what it is told. */
export function keyPlace(bot: BotChoice): string {
  switch (bot) {
    case "muse":
      return "Muse asks for the key in a secure prompt of its own. Paste it there, never into the chat.";
    case "dots":
      return "ChatGPT has no place for a key. Give it the one address below, without authentication.";
    default:
      return "Paste the key where your bot keeps secrets, as a bearer token. Never into a chat.";
  }
}

/** What to say to a bot that is linked, to begin with. */
export const FIRST_WORDS: readonly string[] = [
  "What needs me in Ghost?",
  "Fix the failing login test and send me a picture",
  "Stop that and use the old API instead",
  "Queue the README cleanup for tonight",
];
