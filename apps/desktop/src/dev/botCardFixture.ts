import { botKind } from "@ghost/ui/graphite";
import type {
  RemoteBot,
  RemoteBotAsk,
  RemoteBotCard,
  RemoteBotCardState,
  RemoteBotQuestion,
  RemoteBotRights,
  RemoteStatus,
} from "../bindings";
import { USUAL_RIGHTS } from "../lib/botRights";
import type { RemoteApi } from "../lib/remote";

/** The bots that open with what they are given already in place, as Ghost's own table has it. */
const TAKES_MESSAGE = new Set(["grok", "poke", "claude"]);

/** How each bot signs in, as far as the preview plays it: the ones with a service prove it. */
const SIGNS_IN: Readonly<Record<string, RemoteBotAsk["client"]>> = {
  grok: { name: "Grok", site: "grok.com", proven: true },
  muse: { name: "Muse", site: "muse.ai", proven: false },
  instinct: { name: "Instinct", site: "app.instinct.com", proven: true },
  hermes: { name: "Hermes Agent", site: "", proven: false },
  openclaw: { name: "OpenClaw", site: "", proven: false },
  poke: { name: "Poke", site: "poke.com", proven: true },
  dots: { name: "ChatGPT", site: "chatgpt.com", proven: true },
  claude: { name: "Claude", site: "claude.ai", proven: false },
};

/** The person's answer to a question, as the checks hold it back or let it fail. */
type Answer = "yes" | "no";

/** What the computer says to a yes for a question that is not open any more. */
const OVER = "That question is over. Ask your bot to sign in again.";

/**
 * The card that links a bot, for development previews: what the computer and the relay would do
 * with it. The computer remembers every question and decides alone what becomes of it: a yes counts
 * only for the open question it names, and a no ends the question it names, its address and the link
 * a yes made or renewed for it, as often as it is said. `play` is the other side, on
 * `window.remoteFixture`: the address that takes its time, the program that asks, its first call, an
 * address whose time runs out, an answer that takes its time or does not get through.
 */
export function botCardFixture({
  status,
  publish: tell,
  calls,
}: {
  readonly status: () => RemoteStatus;
  readonly publish: (next: RemoteStatus) => RemoteStatus;
  readonly calls: string[];
}): {
  readonly api: Pick<
    RemoteApi,
    | "openBotCard"
    | "closeBotCard"
    | "answerBotAsk"
    | "linkBotHere"
    | "makeBotKey"
    | "openBot"
    | "botsHere"
  >;
  readonly play: Readonly<Record<string, unknown>>;
} {
  let drawn = 0;
  let asked = 0;
  let made = 1;
  /** The relay does not answer the next card yet, or refuses it. */
  let held = false;
  let refuses: string | null = null;
  /** The bots that are found on this computer, and whether one can be opened. */
  let here: readonly string[] = [];
  let opens = true;
  /** Why the relay still has the keys of a link that was ended, until it says that they are gone. */
  let waits: string | null = null;
  const questions = new Map<string, RemoteBotQuestion>();
  /** The answers that are still on their way, and the ones that fail, with why. */
  const kept = new Map<Answer, { readonly until: Promise<void>; readonly go: () => void }>();
  const broken = new Map<Answer, string>();
  /** Waits while `answer` is held back, and throws where it is to fail. */
  const pass = async (answer: Answer) => {
    await kept.get(answer)?.until;
    const why = broken.get(answer);
    if (why !== undefined) throw new Error(why);
  };

  /** Says what is so now, with what became of every question, also on the card it came on. */
  const publish = (next: RemoteStatus): RemoteStatus => {
    const on = next.card?.question?.ask;
    return tell({
      ...next,
      card: next.card && { ...next.card, question: (on && questions.get(on)) || null },
      questions: [...questions.values()].reverse(),
    });
  };
  const becomes = (ask: string, more: Partial<RemoteBotQuestion>) => {
    const before = questions.get(ask);
    if (before) questions.set(ask, { ...before, ...more });
  };

  const move = (state: RemoteBotCardState, more: Partial<RemoteBotCard> = {}) => {
    const card = status().card;
    if (!card) return structuredClone(status());
    return publish({ ...status(), card: { ...card, ...more, state } });
  };

  const newCard = (kind: string, state: RemoteBotCardState): RemoteBotCard => {
    // The second address differs from the first, so a new one is seen to be new.
    const code = drawn % 2 === 0 ? "k7m2-9qd4" : "x4f8-t2hv";
    drawn += 1;
    return {
      kind,
      code,
      address: `https://onghost.dev/mcp/${code}`,
      expires_at: Date.now() + 600_000,
      state,
    };
  };

  /** Makes a link, or renews the one it `renews`, which keeps its place and what it calls back. */
  const link = (
    kind: string,
    rights: RemoteBotRights,
    replaces: string | null,
    client: RemoteBotAsk["client"] | null,
    card: RemoteBotCard,
    ask: string | null = null,
  ): RemoteBot => {
    const before = status().bots.find((one) => one.id === card.renews);
    if (!before) made += 1;
    const bot: RemoteBot = {
      id: before?.id ?? `bot-${made}`,
      name: botKind(kind)?.name ?? (client?.name || "Bot"),
      created_at: Date.now(),
      last_used_at: null,
      full: rights.full,
      read_only: rights.read_only,
      approve: rights.approve,
      full_access: rights.full_access,
      ship: rights.ship,
      ship_unasked: rights.ship_unasked,
      forms: rights.forms,
      brief_hour: rights.brief_hour ?? null,
      ask_assistant: rights.ask_assistant ?? false,
      projects: rights.projects,
      day_limit: rights.day_limit,
      started_today: 0,
      paused: false,
      kind,
      client,
      expires_at: Date.now() + 90 * 86_400_000,
      calls: before?.calls ?? 0,
      failed: before?.failed ?? 0,
      callback: before?.callback ?? null,
    };
    if (ask) becomes(ask, { state: "approved", bot: bot.id });
    const bots = status().bots.filter((one) => one.id !== replaces);
    publish({
      ...status(),
      bots: before ? bots.map((one) => (one.id === bot.id ? bot : one)) : [...bots, bot],
      card: { ...card, state: { state: "approved", bot: bot.id } },
    });
    return bot;
  };

  /** What was chosen, in the words the checks read: "ship approve web". */
  const said = (rights: RemoteBotRights): string =>
    [
      rights.read_only ? "read" : "chats",
      ...(["full", "ship", "ship_unasked", "approve", "forms", "full_access"] as const).filter(
        (right) => rights[right],
      ),
      ...(rights.projects ?? []),
    ].join(" ");

  const on = () => {
    if (!status().enabled) throw new Error("Remote access is off. Turn it on first.");
  };

  /** The question `ask` is answered with yes, wherever that is said. */
  const yes = (ask: string | null, rights: RemoteBotRights, replaces: string | null) => {
    const card = status().card;
    if (card?.state.state !== "asked" || (ask !== null && card.state.ask.id !== ask))
      throw new Error(OVER);
    const { id, client } = card.state.ask;
    if (questions.get(id)?.state !== "open") throw new Error(OVER);
    link(card.kind, rights, replaces, client, card, id);
    return structuredClone(status());
  };

  /** And with no: nothing of it is left, whatever became of it before. */
  const no = (ask: string) => {
    const question = questions.get(ask);
    if (!question) return structuredClone(status());
    const { bot, state } = question;
    if (state === "open") becomes(ask, { state: "refused" });
    // The link goes from this computer at once, and its keys once the relay says so.
    else if (bot && state !== "ended")
      becomes(
        ask,
        waits === null ? { state: "ended", reason: null } : { state: "ending", reason: waits },
      );
    const { bots, card } = status();
    return publish({
      ...status(),
      bots: bots.filter((one) => one.id !== bot),
      card: card?.question?.ask === ask ? { ...card, state: { state: "refused" } } : card,
    });
  };

  return {
    api: {
      openBotCard: async (kind) => {
        calls.push(`open-card:${kind || "any"}`);
        on();
        if (refuses !== null) {
          const reason = refuses;
          refuses = null;
          return publish({ ...status(), card: newCard(kind, { state: "failed", reason }) });
        }
        return publish({
          ...status(),
          card: newCard(kind, { state: held ? "opening" : "waiting" }),
        });
      },
      closeBotCard: async () => {
        calls.push("close-card");
        return publish({ ...status(), card: null });
      },
      answerBotAsk: async (ask, approve, rights, replaces) => {
        calls.push(
          approve
            ? `approve:${ask}:${said(rights)}${replaces ? `:replaces ${replaces}` : ""}`
            : `refuse:${ask}`,
        );
        await pass(approve ? "yes" : "no");
        return approve ? yes(ask, rights, replaces) : no(ask);
      },
      linkBotHere: async (kind, rights, replaces) => {
        calls.push(
          `link-here:${kind || "any"}:${said(rights)}${replaces ? `:replaces ${replaces}` : ""}`,
        );
        const bot = link(kind, rights, replaces, null, newCard(kind, { state: "waiting" }));
        return {
          bot: bot.id,
          program: "C:\\Users\\you\\AppData\\Local\\Ghost\\ghost.exe",
          file: `C:\\Users\\you\\AppData\\Local\\Ghost\\links\\${bot.id}.link`,
        };
      },
      makeBotKey: async (kind, rights, replaces) => {
        calls.push(
          `make-key:${kind || "any"}:${said(rights)}${replaces ? `:replaces ${replaces}` : ""}`,
        );
        on();
        const bot = link(kind, rights, replaces, null, newCard(kind, { state: "waiting" }));
        // The shape of a real key, with nothing secret in it.
        const token = `${"b".repeat(11)}.${"t".repeat(43)}`;
        return {
          bot: bot.id,
          address: "https://onghost.dev/mcp",
          key: `${"h".repeat(22)}.${token}`,
          url: `https://onghost.dev/api/remote/v1/mcp/${"h".repeat(22)}/${token}`,
        };
      },
      openBot: async (kind, message) => {
        calls.push(`open-bot:${kind}${message ? ":message" : ""}`);
        if (!opens) throw new Error("The system could not open that.");
        return message !== "" && TAKES_MESSAGE.has(kind);
      },
      botsHere: async () => here,
    },
    play: {
      /** Which bots are found on this computer, by kind. */
      findsHere: (...kinds: string[]) => {
        here = kinds;
      },
      /** Whether the system opens a bot when it is asked to. */
      opensBots: (on: boolean) => {
        opens = on;
      },
      /** The relay keeps the next address back, until it is let go with `false`. */
      holdsCard: (on: boolean) => {
        held = on;
        if (!on && status().card?.state.state === "opening") move({ state: "waiting" });
      },
      /** The relay refuses the next address, in words. */
      refusesCard: (reason: string) => {
        refuses = reason;
      },
      /**
       * A program asks to be linked. Without a card it is one that was asked for at Ghost's own
       * address, or by a card somebody closed. What is not said of it is the bot's own. An address
       * whose question was refused takes no other.
       */
      asks: (
        more: {
          readonly kind?: string;
          readonly client?: Partial<RemoteBotAsk["client"]>;
          readonly number?: string;
          readonly by_code?: boolean;
          /** The link whose bot signs in again, at the address it has. */
          readonly renews?: string;
        } = {},
      ) => {
        if (status().card?.state.state === "refused") return structuredClone(status());
        asked += 1;
        const up = status().card;
        // An address whose bot was let in already: a yes renews its link, and makes no second one.
        const stands = up?.state;
        const has = stands?.state === "approved" || stands?.state === "linked" ? stands.bot : null;
        const renews = more.renews ?? has;
        const old = status().bots.find((one) => one.id === renews);
        const card =
          (more.renews ? null : up) ??
          newCard(more.kind ?? old?.kind ?? "grok", { state: "waiting" });
        const known = SIGNS_IN[card.kind] ?? { name: "Research bot", site: "", proven: false };
        const ask: RemoteBotAsk = {
          id: `ask-${asked}`,
          number: more.number ?? "48",
          client: { ...known, ...more.client },
          by_code: more.by_code ?? false,
          asked_at: Date.now(),
        };
        // The newest question takes the place of the one before it, which nobody answered.
        const last = card.question?.ask;
        if (last && questions.get(last)?.state === "open") becomes(last, { state: "expired" });
        questions.set(ask.id, { ask: ask.id, state: "open", bot: null, reason: null });
        return publish({
          ...status(),
          card: {
            ...card,
            state: { state: "asked", ask },
            question: questions.get(ask.id),
            renews: old?.id ?? null,
          },
        });
      },
      /** Nobody answered in time. The address is still up, and brings the next question. */
      askEnds: () => {
        const card = status().card;
        if (card?.state.state !== "asked") return structuredClone(status());
        becomes(card.state.ask.id, { state: "expired" });
        return move({ state: "waiting" });
      },
      /** The bot of a link was signed out, and has to sign in again; `more` is what it may do. */
      signsOut: (id: string, reason: string, more: Partial<RemoteBot> = {}) =>
        publish({
          ...status(),
          bots: status().bots.map((one) =>
            one.id === id ? { ...one, ...more, signed_out: { at: Date.now(), reason } } : one,
          ),
        }),
      /**
       * The relay does not say that the keys of an ended link are gone, and why; with nothing it says
       * so, for the ones it kept waiting as well.
       */
      keepsKeys: (why?: string) => {
        waits = why ?? null;
        if (waits !== null) return structuredClone(status());
        for (const [ask, { state }] of questions)
          if (state === "ending") becomes(ask, { state: "ended", reason: null });
        return publish(status());
      },
      /** What is answered is still on its way, until it is let go with `false`. */
      holdsAnswer: (answer: Answer, on: boolean) => {
        const before = kept.get(answer);
        if (!on) kept.delete(answer);
        else if (!before) {
          let go = () => {};
          const until = new Promise<void>((done) => {
            go = done;
          });
          kept.set(answer, { until, go });
        }
        if (!on) before?.go();
      },
      /** What is answered does not get through, and why; with nothing it does again. */
      failsAnswer: (answer: Answer, why?: string) => {
        if (why === undefined) broken.delete(answer);
        else broken.set(answer, why);
      },
      /** The question that is up is answered on the phone: a yes there gives the usual rights. */
      approvesOnPhone: () => yes(null, USUAL_RIGHTS, null),
      refusesOnPhone: () => no(status().card?.question?.ask ?? ""),
      /** The bot that was approved calls for the first time. */
      callsFirst: () => {
        const card = status().card;
        if (card?.state.state !== "approved") return structuredClone(status());
        const { bot } = card.state;
        return publish({
          ...status(),
          bots: status().bots.map((one) =>
            one.id === bot ? { ...one, last_used_at: Date.now(), calls: one.calls + 1 } : one,
          ),
          card: { ...card, state: { state: "linked", bot } },
        });
      },
      /** How long the address that is up still lives. */
      cardLasts: (ms: number) => {
        const card = status().card;
        if (card) move(card.state, { expires_at: Date.now() + ms });
      },
      cardEnds: () => {
        const card = status().card;
        if (card?.state.state === "asked") becomes(card.state.ask.id, { state: "expired" });
        return move({ state: "expired" });
      },
      cardFails: (reason: string) => move({ state: "failed", reason }),
      /** The card is closed from somewhere else, or remote access goes off under it. */
      cardGoes: () => publish({ ...status(), card: null }),
    },
  };
}
