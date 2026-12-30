/*
 * The assistants Ghost names where a bot is linked (Settings, Remote access; setup; the website):
 * personal agents that run somewhere else and reach this computer's coding agents through a bot
 * link (docs/remote-sessions.md). Any assistant that takes an MCP server can be linked; these are
 * the ones named, each with its maker's mark (third-party/brand-marks.md).
 */
export type BotId =
  | "grok"
  | "muse"
  | "instinct"
  | "hermes"
  | "openclaw"
  | "poke"
  | "dots"
  | "claude";

export interface BotKind {
  readonly id: BotId;
  /** The assistant's name, as its maker writes it. */
  readonly name: string;
  readonly maker: string;
  /** What it is, for somebody its name says nothing to. None where the name says it. */
  readonly about?: string;
}

/**
 * Every assistant a link can be made for by name, in the order the choice shows them: the ones Ghost
 * writes a message to first, then the ones it opens the right page of.
 */
export const ASSISTANTS: readonly BotKind[] = [
  { id: "grok", name: "Grok Bot", maker: "xAI" },
  { id: "muse", name: "Muse", maker: "Meta" },
  { id: "instinct", name: "Instinct", maker: "Spear Street Technology", about: "Assistant app" },
  { id: "hermes", name: "Hermes", maker: "Nous Research" },
  { id: "openclaw", name: "OpenClaw", maker: "OpenClaw" },
  { id: "poke", name: "Poke", maker: "Interaction", about: "In your messages" },
  { id: "dots", name: "Dots", maker: "OpenAI", about: "In ChatGPT" },
  { id: "claude", name: "Claude", maker: "Anthropic" },
];

const FIRST: readonly BotId[] = ["grok", "muse", "hermes", "openclaw"];

/** The four that stand for all of them in a picture: setup's map, and the phone on the website. */
export const BOTS: readonly BotKind[] = ASSISTANTS.filter((bot) => FIRST.includes(bot.id));

const NAMED: readonly [RegExp, BotId][] = [
  [/grok/i, "grok"],
  [/muse/i, "muse"],
  [/instinct/i, "instinct"],
  [/hermes/i, "hermes"],
  [/open\s*claw/i, "openclaw"],
  [/\bpoke\b/i, "poke"],
  [/\bdots\b|chat\s*gpt/i, "dots"],
  [/claude/i, "claude"],
];

/**
 * The assistant a bot link's name names, for its mark. A link from before December 2026 records only
 * the name its owner gave it; one that names none of these keeps the plain bot glyph.
 */
export function botNamed(name: string): BotId | null {
  return NAMED.find(([pattern]) => pattern.test(name))?.[1] ?? null;
}

/** The assistant with this id, as a link and its card record it; none for a word Ghost has no bot for. */
export function botKind(id: string | null | undefined): BotKind | null {
  return ASSISTANTS.find((bot) => bot.id === id) ?? null;
}
