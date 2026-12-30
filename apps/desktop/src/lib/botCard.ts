import { type BotId, type BotKind, botKind, botNamed } from "@ghost/ui/graphite";
import type {
  RemoteBot,
  RemoteBotAsk,
  RemoteBotCard,
  RemoteBotCardState,
  RemoteBotClient,
  RemoteStatus,
} from "../bindings";
import type { AccountStanding } from "./account";

/*
 * The card that links a bot, read into words (docs/remote-sessions.md, "Linking a bot"). The window
 * and the remote page both show the question, so what is said of who asks is worked out here once,
 * from nothing but what the sign-in saw.
 */

/** A bot of Ghost's list, or any other that takes an MCP server. */
export type BotChoice = BotId | "other";

/** The word the computer keeps for a choice: its id, and nothing for a bot Ghost does not name. */
export const kindOf = (choice: BotChoice): string => (choice === "other" ? "" : choice);

/** The choice behind that word. One from a newer Ghost is a bot this one does not name. */
export const choiceOf = (kind: string | null | undefined): BotChoice =>
  botKind(kind)?.id ?? "other";

/** What a link says of the bot it is of. */
type LinkRecord = Pick<RemoteBot, "kind" | "name" | "client">;

/**
 * The bot a link is of, for its name and its mark. One that signed in is the bot at whose own proven
 * address that ended, and no other: neither what it calls itself nor the card it was approved on
 * makes it one. One that nobody signed in for was made here, and its person said what it is for; or
 * it is from before the card, and has only the name they gave it.
 */
export function botOf({ kind, name, client }: LinkRecord): BotChoice {
  if (client) return (client.proven && botAt(host(client.site))) || "other";
  return kind ? choiceOf(kind) : (botNamed(name) ?? "other");
}

/** What the words call a bot that has no name of its own here. */
const NAMELESS = "your bot";

/** What the words call a bot: its name, or whose it is. */
export const calledBot = (choice: BotChoice): string =>
  choice === "other" ? NAMELESS : (botKind(choice)?.name ?? NAMELESS);

/**
 * What the words call the bot of a link. One that signed in goes by the bot it is proven to be, else
 * by its address, or in quotes by what it calls itself: never by a name nothing proves. One that
 * nobody signed in for has the name its person or Ghost gave it.
 */
export function calledLink(link: LinkRecord): string {
  const bot = calledBot(botOf(link));
  const { client } = link;
  if (!client) return saidName(link.name) || bot;
  if (botOf(link) !== "other") return bot;
  const said = saidName(client.name);
  return shownSite(host(client.site)) || (said ? `"${said}"` : bot);
}

const capital = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}`;

/**
 * What `calledBot` or `calledLink` says, where a sentence begins with it: "Your bot". Only Ghost's own
 * words change for that. A name its person gave, and an address, stay as they are.
 */
export const atStart = (name: string): string => (name === NAMELESS ? capital(name) : name);

/** The longest name of its own a program is shown with. */
const NAME = 48;

/** What hides, turns or breaks text, and the blanks that pass for letters. */
const UNSEEN = /[\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\s\u2800]+/gu;

/** Double quotes of every kind: a name stands between two, and cannot end them by itself. */
const QUOTES =
  /["\u00ab\u00bb\u02ba\u02dd\u02ee\u05f4\u201c-\u201f\u2033\u2036\u2e42\u275d\u275e\u301d-\u301f\uff02]/g;

/** More marks on one letter than a name has, which only climb out of the line. */
const PILED = /(\p{M}{3})\p{M}+/gu;

/**
 * What a program calls itself, for a line of words: one line, with nothing in it that hides, turns
 * or breaks text or ends the quotes around it, and not longer than a name is. It is what the program
 * says and proves nothing.
 */
export function saidName(name: string): string {
  const plain = name
    // No more is read than could be shown.
    .slice(0, NAME * 8)
    .normalize("NFC")
    .replace(QUOTES, "")
    .replace(UNSEEN, " ")
    .replace(PILED, "$1")
    .replace(/^[\p{M} ]+/u, "")
    .trimEnd();
  const letters = [...plain];
  return letters.length > NAME
    ? `${letters
        .slice(0, NAME - 1)
        .join("")
        .trimEnd()}…`
    : plain;
}

/**
 * A web address's host as it may be shown, with its port where it names one: letters, digits, dots
 * and dashes, or the numbers of an address without a name. A letter of another alphabet comes out as
 * the network has it (`xn--...`), so an address that only looks like another one is seen to be
 * another. Nothing for what is no host at all: not a word is guessed from the rest of it.
 */
function host(site: string): string {
  const said = site.trim();
  if (said.length > 300 || /[\p{C}\p{Z}\s/\\@?#%<>"']/u.test(said)) return "";
  let name: string;
  try {
    name = new URL(`https://${said}`).host.replace(/\.(?=$|:\d+$)/, "");
  } catch {
    return "";
  }
  return /^([a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?|\[[0-9a-f:.]{2,45}\])(:\d{1,5})?$/.test(name)
    ? name
    : "";
}

/** The longest address that is shown whole. */
const SITE = 40;

/** An address as it is shown. Of a long one its end: that is the part that says whose it is. */
const shownSite = (site: string): string =>
  site.length > SITE ? `…${site.slice(1 - SITE)}` : site;

/**
 * Where each bot's own service is. A sign-in ends at an address of the one who asked for it, so one
 * that ends elsewhere was not asked for by that bot. Hermes and OpenClaw run on a computer of their
 * person's and have no such place.
 */
const SITES: Partial<Record<BotId, readonly string[]>> = {
  grok: ["grok.com", "x.ai"],
  muse: ["muse.ai", "meta.ai", "meta.com", "facebook.com"],
  instinct: ["instinct.com"],
  poke: ["poke.com", "interaction.co"],
  dots: ["chatgpt.com", "openai.com"],
  claude: ["claude.ai", "claude.com", "anthropic.com"],
};

/** The bot a web address belongs to, as far as Ghost knows them. */
function botAt(site: string): BotId | null {
  // Whoever has a name has every port under it.
  const name = site.replace(/:\d+$/, "");
  for (const [bot, homes] of Object.entries(SITES) as [BotId, readonly string[]][])
    if (homes.some((home) => name === home || name.endsWith(`.${home}`))) return bot;
  return null;
}

/**
 * What of a program speaks against its being `bot`: where its answer goes, or else, while nothing
 * proves that address its own, the name it gives itself. A bot that runs wherever its person put it
 * can be at any address but another bot's.
 */
function against(
  bot: BotKind,
  client: RemoteBotClient,
  proven = client.proven,
): "address" | "name" | null {
  const at = botAt(host(client.site));
  const elsewhere = client.site.trim() !== "" && SITES[bot.id] !== undefined;
  if (at === null ? elsewhere : at !== bot.id) return "address";
  const named = proven ? null : botNamed(saidName(client.name));
  return named !== null && named !== bot.id ? "name" : null;
}

/** Who asks to be linked, as it is told. */
export interface Asker {
  /** The question. A bot's own name stands in it only where its address proves it. */
  readonly title: string;
  /** The same for a line with no room for what a program calls itself. */
  readonly short: string;
  /** The bot it is proven to be, for its mark and for where its words go; else none. */
  readonly bot: BotKind | null;
  /** Where its person finds the same number. */
  readonly number: string;
  /** What is known of it. */
  readonly known: string;
  /** What speaks against it, or that nothing speaks for it. */
  readonly warning: string | null;
  /**
   * The answer that is at hand: yes to what is proven and fits, no to what does not fit the bot the
   * card is for, and neither while nothing proves who it is.
   */
  readonly prepared: "approve" | "refuse" | null;
}

/**
 * Reads who asks. A program proves an address or nothing, and a name it gives itself proves nothing
 * at all: only at that bot's own proven address is it called Grok Bot and shown with Grok Bot's
 * mark. Whatever else asks is said to be something that calls itself so, in the title already.
 *
 * | What asks                                  | Title                     | At hand |
 * | ------------------------------------------ | ------------------------- | ------- |
 * | The bot at its own proven address          | the bot, with its mark    | yes     |
 * | A proven address, for a card for any bot   | whoever it is             | yes     |
 * | Proven, and another one than the card's    | whoever it is, and a warning | no   |
 * | Not proven, or by a code                   | "Something that calls itself..." | neither |
 * | Not proven, and not even by its own word   | the same, and a warning   | no      |
 *
 * `site` is empty where the sign-in ends on a computer and not at a service: on the one whose
 * browser shows the page, which need not be this one. So nothing here says "on this computer".
 */
export function whoAsks(kind: string, ask: Pick<RemoteBotAsk, "client" | "by_code">): Asker {
  const { client } = ask;
  const bot = botKind(kind);
  const site = host(client.site);
  const place = site ? shownSite(site) : client.site.trim() ? "an address Ghost cannot read" : null;
  // Whoever asked for a code gets its answer, so a code proves nobody, whatever comes with it.
  const proven = client.proven && site !== "" && !ask.by_code;
  const is = proven ? botKind(botAt(site)) : null;
  const said = saidName(client.name);
  const itself = said ? `something that calls itself "${said}"` : "something that gives no name";
  const title = `${is?.name ?? (proven ? place : capital(itself))} wants to link`;

  const wrong = bot && against(bot, client, proven);
  const sure = proven && (bot === null || is?.id === bot.id);
  const warning = (): string | null => {
    if (bot && wrong) {
      const who = wrong === "name" ? itself : site ? place : `something at ${place}`;
      return `This card is for ${bot.name}, and ${who} asks. Approve only if you gave it this address yourself.`;
    }
    if (sure) return null;
    if (!bot)
      return "Nothing proves who it is. Approve only if you gave it this address and the number is the same.";
    if (SITES[bot.id])
      return `Nothing proves that this is ${bot.name}. Approve only if the number is the same.`;
    return proven
      ? `${bot.name} on a computer of yours? Approve only if ${place} is yours and the number is the same.`
      : `${bot.name} on a computer of yours? Its address cannot be proven. Approve only if the number is the same.`;
  };
  return {
    title,
    short: proven ? title : "A bot wants to link",
    bot: is,
    number: ask.by_code
      ? "The bot shows the same number."
      : "The sign-in page shows the same number.",
    known: proven
      ? `It was opened by ${place}.`
      : ask.by_code
        ? "It signs in with a code, from a computer without a browser."
        : place
          ? `Your answer goes to ${place}.`
          : "It runs on the computer that shows that page.",
    warning: warning(),
    prepared: wrong ? "refuse" : sure ? "approve" : null,
  };
}

/**
 * Where a link's calls and what it reads go, for the one line under every approval. A bot that
 * runs on its person's own computer sends what it reads to whoever makes its model.
 */
export function whereItGoes(bot: BotKind | null, here = false): string {
  const own = bot === null || !SITES[bot.id];
  const reads = `What it reads goes to ${own ? "its model's maker" : bot.maker}.`;
  return here
    ? `Its calls stay on this computer. ${reads}`
    : `What it does passes Ghost's relay readable, and w${reads.slice(1)}`;
}

/** A number as a screen reader is to say it: digit by digit, as it stands on the page. */
export const digits = (number: string): string => [...number.replace(/\s+/g, "")].join(" ");

/**
 * Where a card stands now. The computer ends a card on its own clock; a window that slept through
 * it does not go on showing an address that is over.
 */
export function cardState(
  card: RemoteBotCard | null | undefined,
  now: number,
): RemoteBotCardState | null {
  if (!card) return null;
  const open = card.state.state === "opening" || card.state.state === "waiting";
  return open && card.expires_at <= now ? { state: "expired" } : card.state;
}

/** A card somebody still has to do something about: it is shown again instead of drawn anew. */
export function alive(card: RemoteBotCard | null | undefined, now: number): boolean {
  const state = cardState(card, now)?.state;
  return state === "opening" || state === "waiting" || state === "asked" || state === "approved";
}

/** The last minutes of an address, in which its time is worth a word. */
const LAST_MS = 180_000;

/** How long the card's address still lives, once that is soon over; else nothing. */
export function soonOver(card: RemoteBotCard, now: number): number | null {
  const left = card.expires_at - now;
  return left > 0 && left <= LAST_MS ? left : null;
}

/** The question a program asks now, for everything that says so outside the card. */
export function askOf(card: RemoteBotCard | null | undefined): RemoteBotAsk | null {
  return card?.state.state === "asked" ? card.state.ask : null;
}

/** Where a question stands. */
export type AskState =
  /** It is up, or the computer does not say that it is over. */
  | { readonly state: "open" }
  /** A yes made this link for it. */
  | { readonly state: "approved"; readonly bot: string }
  | { readonly state: "refused" }
  /** Its time was over before anybody answered. */
  | { readonly state: "expired" };

/** A question as it stood on the screen: which one, and the code of the card it came on. */
export interface AskedOn {
  readonly ask: Pick<RemoteBotAsk, "id">;
  /** Empty where it came by the address everybody has. */
  readonly code: string;
}

/**
 * Where a question stands, in the computer's own words, and nothing where they say nothing of it.
 *
 * The computer alone decides that and remembers it: which link was made for a question, and whether
 * anything of it is left. The window reads it here and nowhere else, and never works it out. A word
 * it does not know, from a newer Ghost, says nothing of the question's being over.
 */
export function askState(
  card: RemoteBotCard | null | undefined,
  { ask, code }: AskedOn,
): AskState | null {
  if (!card) return null;
  const { state } = card;
  if (state.state === "asked") return state.ask.id === ask.id ? { state: "open" } : null;
  // A card has one question at a time, so what it says now is said of the one it had.
  if (code === "" || card.code !== code) return null;
  switch (state.state) {
    case "approved":
    case "linked":
      return { state: "approved", bot: state.bot };
    case "refused":
      return { state: "refused" };
    case "expired":
      return { state: "expired" };
    default:
      return { state: "open" };
  }
}

/**
 * Whether the computer says that a question is over and nothing came of it. Only its own word for
 * that counts: a question it says nothing of may still have a link.
 */
export const nothingCame = (state: AskState | null): boolean =>
  state?.state === "refused" || state?.state === "expired";

/**
 * The link a new one for the bot `kind` can take the place of: the one made last. This is an offer
 * its person takes or leaves, so the card a link came from is enough for it, or the name of one from
 * before there were cards; unless whoever signed in for it speaks against that.
 */
export function linkedBefore<Link extends LinkRecord & Pick<RemoteBot, "created_at">>(
  kind: string,
  links: readonly Link[],
): Link | null {
  const bot = botKind(kind);
  if (!bot) return null;
  const same = links.filter((link) => {
    const { client } = link;
    const made = link.kind || (client ? null : botNamed(link.name));
    return made === kind && !(client && against(bot, client));
  });
  return same.reduce<Link | null>(
    (last, link) => (last === null || link.created_at > last.created_at ? link : last),
    null,
  );
}

/** What has to be there before a link can be made: an account, remote access, or a free place. */
export type Missing = "account" | "remote-access" | "room";

type Standing = Pick<AccountStanding, "available" | "signed_in"> | null;

/**
 * What stands between a person and a link for `kind`, the first of it, or nothing. Remote access
 * that is off is no question where nothing was ever added to this computer: asking for an address
 * turns it on, as pairing a device does. Where something was, turning it on lets that back in too,
 * and the person decides it. A bot on this computer (`here`) reaches Ghost without the relay, and
 * without the account the relay asks for.
 */
export function missingFirst(
  status: Pick<RemoteStatus, "enabled" | "devices" | "bots" | "automations" | "plan">,
  standing: Standing,
  kind: string,
  here = false,
): Missing | null {
  const accounts = standing?.available === true;
  if (accounts && !standing.signed_in && !here) return "account";
  const added = status.devices.length + status.bots.length + status.automations.length;
  if (!status.enabled && added > 0) return "remote-access";
  const { plan } = status;
  // One that takes the place of another needs no place of its own.
  if (accounts && plan?.settled === true && plan.used >= plan.limit)
    return linkedBefore(kind, status.bots) ? null : "room";
  return null;
}

/** What turning remote access on lets back in, counted: "2 devices, 1 bot and 1 automation". */
export function letIn(status: Pick<RemoteStatus, "devices" | "bots" | "automations">): string {
  const counts: readonly (readonly [number, string])[] = [
    [status.devices.length, "device"],
    [status.bots.length, "bot"],
    [status.automations.length, "automation"],
  ];
  const all = counts
    .filter(([count]) => count > 0)
    .map(([count, what]) => `${count} ${what}${count === 1 ? "" : "s"}`);
  const last = all.pop() ?? "";
  return all.length > 0 ? `${all.join(", ")} and ${last}` : last;
}

/** What the card shows. */
export type CardView =
  /** What the computer has to say is still being read. */
  | "reading"
  | Missing
  /** What the bot is to be given, with its address or while that is on its way. */
  | "send"
  /** The address is over, and nothing came of it. */
  | "ended"
  | "asked"
  | "approved"
  | "linked"
  | "refused"
  | "failed";

/**
 * What the card shows, from what the computer says and what was done in it.
 *
 * A question comes first, whatever it was opened for: somebody waits, and not for long. Then the
 * link that was made (`link`), told from the link itself: the card behind it may be over by then.
 * Then the card that is up, once it is this one's (`mine`: opened, found up or answered here); one
 * that was left from before says nothing about this bot. Then what is missing.
 */
export function cardView({
  status,
  account,
  kind,
  mine,
  link,
  here,
  now,
}: {
  readonly status: RemoteStatus | null;
  readonly account: Standing;
  readonly kind: string;
  readonly mine: boolean;
  readonly link: string | null;
  readonly here: boolean;
  readonly now: number;
}): CardView {
  if (!status) return "reading";
  const state = cardState(status.card, now);
  if (state?.state === "asked") return "asked";
  const card = mine ? state : null;
  const made = link ?? (card?.state === "approved" || card?.state === "linked" ? card.bot : null);
  if (made) {
    const bot = status.bots.find((one) => one.id === made);
    const called = bot ? bot.last_used_at !== null : false;
    if (called || (card?.state === "linked" && card.bot === made)) return "linked";
    if (bot || (card?.state === "approved" && card.bot === made)) return "approved";
    return "ended";
  }
  if (card?.state === "refused" || card?.state === "failed") return card.state;
  const missing = missingFirst(status, account, kind, here);
  if (missing) return missing;
  // A bot on this computer is given no address that could be over.
  return mine && !here && (!card || card.state === "expired") ? "ended" : "send";
}

/** The day a link was made, as a row names it: "today", "yesterday", "12 December". */
export function linkDay(at: number, now: number): string {
  const day = (time: number) => new Date(time).setHours(0, 0, 0, 0);
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days <= 0) return "today";
  if (days === 1) return "yesterday";
  const date = new Date(at);
  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "long",
    year: date.getFullYear() === new Date(now).getFullYear() ? undefined : "numeric",
  });
}
