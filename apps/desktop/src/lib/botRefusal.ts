import { useSyncExternalStore } from "react";
import type { RemoteBot, RemoteBotAsk, RemoteBotCard, RemoteStatus } from "../bindings";
import { askOf } from "./botCard";
import { USUAL_RIGHTS } from "./botRights";
import type { RemoteApi } from "./remote";

/*
 * A no to a program that asks to be linked (docs/remote-sessions.md, "Linking a bot").
 *
 * Whoever says that the number on the page is another one has seen somebody else's sign-in. So a no
 * is never dropped, whatever else is under way or goes wrong, and never assumed: it waits for what
 * was pressed before it, refuses the question, ends the address, takes back a link that a yes made
 * for this very question in the meantime, and then reads from the computer what is so. Until that
 * is what was asked for, nothing says that it is, and Ghost goes on trying.
 *
 * All of it lives here and not in the card: it goes on when the card is closed, and a card that is
 * opened again finds it.
 */

/** What a no needs of the computer. */
export type RefusalApi = Pick<RemoteApi, "status" | "answerBotAsk" | "closeBotCard" | "removeBot">;

export interface Refusal {
  /** The question that was refused, and the bot its card was for. */
  readonly ask: RemoteBotAsk;
  readonly kind: string;
  /** Its card's code; empty where it came by the address everybody has, which nothing ends. */
  readonly code: string;
  /** When the card's address is over by itself. */
  readonly until: number;
  /** The number on the page was another one: the address somebody else may have ends too. */
  readonly strange: boolean;
  /** Under way; so, by the computer's own word; or not so, and what is so instead stands below. */
  readonly stage: "ending" | "ended" | "failed";
  /** A yes had made a link for it, which was taken back. */
  readonly undone: boolean;
  /** A link from before the question is gone with it. */
  readonly lost: boolean;
  /** The link a yes made for it, while that is still there. */
  readonly link: string | null;
  /** Why it did not work, as the computer says it. */
  readonly why: string | null;
  /** It is tried once more because its person asked for it. */
  readonly again: boolean;
}

interface Entry {
  readonly api: RefusalApi;
  readonly heard: (status: RemoteStatus) => void;
  /** The links there were before the question. */
  readonly before: ReadonlySet<string>;
  /** The links a yes made for it. They are looked for until the question is known to be over. */
  readonly made: Set<string>;
  over: boolean;
  now: Refusal;
  tries: number;
  running: boolean;
  /** Something was asked for while it ran: it runs once more. */
  more: boolean;
  timer: ReturnType<typeof setTimeout> | undefined;
}

/** How long it waits before it tries again by itself, each time that it did not work. */
const PAUSES_MS = [2000, 5000, 15_000, 30_000, 60_000] as const;

const reason = (failure: unknown): string =>
  failure instanceof Error && failure.message ? failure.message : "Something went wrong.";

export class Refusals {
  readonly #entries = new Map<string, Entry>();
  readonly #listeners = new Set<() => void>();
  #all: readonly Refusal[] = [];

  readonly subscribe = (changed: () => void): (() => void) => {
    this.#listeners.add(changed);
    return () => this.#listeners.delete(changed);
  };

  /** Every no that was said since Ghost started, the last one first. */
  readonly all = (): readonly Refusal[] => this.#all;

  /** Whether the question was refused, however far that is. */
  has(ask: string): boolean {
    return this.#entries.has(ask);
  }

  /**
   * Refuses the question `status` has, once `after` is over: what was pressed before this, whatever
   * comes of it. Said twice it is one no, and the address ends with it if either of them says so.
   */
  refuse({
    api,
    status,
    strange,
    after = null,
    heard = () => {},
  }: {
    readonly api: RefusalApi;
    readonly status: RemoteStatus;
    readonly strange: boolean;
    readonly after?: Promise<unknown> | null;
    /** Takes what the computer said, each time it said something. */
    readonly heard?: (status: RemoteStatus) => void;
  }): void {
    const { card } = status;
    const ask = askOf(card);
    if (!card || !ask) return;
    if (this.has(ask.id)) {
      if (strange) this.stranger(ask.id);
      return;
    }
    const entry: Entry = {
      api,
      heard,
      before: new Set(status.bots.map((bot) => bot.id)),
      made: new Set(),
      over: false,
      now: {
        ask,
        kind: card.kind,
        code: card.code,
        until: card.expires_at,
        strange,
        stage: "ending",
        undone: false,
        lost: false,
        link: null,
        why: null,
        again: false,
      },
      tries: 0,
      running: false,
      more: false,
      timer: undefined,
    };
    this.#entries.set(ask.id, entry);
    this.#set(entry, {});
    void this.#run(entry, after);
  }

  /** The number was another one, said after the no: the address ends with it. */
  stranger(ask: string): void {
    const entry = this.#entries.get(ask);
    if (!entry || entry.now.strange) return;
    this.#set(entry, { strange: true, stage: "ending" });
    void this.#run(entry);
  }

  /** Tries at once what did not work, because its person asked for it. */
  again(ask: string): void {
    const entry = this.#entries.get(ask);
    if (entry?.now.stage !== "failed") return;
    this.#set(entry, { again: true });
    void this.#run(entry);
  }

  /** Resolves once the no is so. */
  ended(ask: string): Promise<void> {
    return new Promise((done) => {
      const look = () => {
        if ((this.#entries.get(ask)?.now.stage ?? "ended") !== "ended") return;
        stop();
        done();
      };
      const stop = this.subscribe(look);
      look();
    });
  }

  #set(entry: Entry, change: Partial<Refusal>): void {
    entry.now = { ...entry.now, ...change };
    this.#all = [...this.#entries.values()].map((one) => one.now).reverse();
    for (const listener of [...this.#listeners]) listener();
  }

  async #run(entry: Entry, after: Promise<unknown> | null = null): Promise<void> {
    if (entry.running) {
      entry.more = true;
      return;
    }
    entry.running = true;
    clearTimeout(entry.timer);
    // A yes under way comes first: what it made is found below.
    await after?.catch(() => {});
    let found: Partial<Refusal>;
    do {
      entry.more = false;
      found = await attempt(entry);
    } while (entry.more);
    entry.running = false;
    this.#set(entry, { ...found, again: false });
    if (found.stage === "ended") return;
    const pause = PAUSES_MS[Math.min(entry.tries, PAUSES_MS.length - 1)];
    entry.tries += 1;
    entry.timer = setTimeout(() => void this.#run(entry), pause);
  }
}

/** The link a card came to. */
function leadsTo(card: RemoteBotCard | null | undefined): string | null {
  const state = card?.state;
  return state?.state === "approved" || state?.state === "linked" ? state.bot : null;
}

/**
 * Whether somebody can still ask at a card's address. A question that was refused can be followed by
 * another one there: only the end of the card, or its time, ends the address.
 */
const works = (card: RemoteBotCard | null): boolean =>
  card !== null &&
  card.state.state !== "expired" &&
  card.state.state !== "failed" &&
  card.expires_at > Date.now();

/** Once through all of it. A step that fails keeps none of the others from being tried. */
async function attempt(entry: Entry): Promise<Partial<Refusal>> {
  const { api, heard, made } = entry;
  const { ask, code, strange } = entry.now;
  let last: RemoteStatus | null = null;
  let why: string | null = null;
  const step = async (call: () => Promise<RemoteStatus>): Promise<boolean> => {
    try {
      last = await call();
      heard(last);
      return true;
    } catch (failure) {
      why ??= reason(failure);
      return false;
    }
  };
  const said = (): RemoteStatus | null => last;
  /** The card of the question, while it is still the one that is up. No other is ever touched. */
  const card = (): RemoteBotCard | null => {
    const up = said()?.card ?? null;
    return up && (askOf(up)?.id === ask.id || (code !== "" && up.code === code)) ? up : null;
  };
  const asks = () => askOf(card())?.id === ask.id;

  const no = !entry.over && (await step(() => api.answerBotAsk(ask.id, false, USUAL_RIGHTS, null)));
  // A no that comes too late is no failure: its time was over, or a yes was quicker. Which of them
  // it was is the computer's to say.
  if (!said()) await step(api.status);
  if (!said()) return { stage: "failed", why };
  const look = () => {
    if (entry.over || asks()) return;
    entry.over = true;
    why = null;
    for (const bot of madeFor(entry, said(), no ? null : card())) made.add(bot);
  };
  look();
  if (strange || made.size > 0) {
    if (card()) await step(api.closeBotCard);
    // With the card its question is over too, and a yes can have come just before that.
    look();
  }
  const there = (bot: string) => said()?.bots.some((one) => one.id === bot) ?? false;
  for (const bot of made) if (there(bot)) await step(() => api.removeBot(bot));

  const link = [...made].find(there) ?? null;
  const failed = asks() || (strange && works(card())) || link !== null;
  return {
    stage: failed ? "failed" : "ended",
    undone: made.size > 0 && link === null,
    // Taken the place of, or made new for the one who asked: either way it went with that link.
    lost: made.size > 0 && [...entry.before].some((bot) => !there(bot)),
    link,
    why: failed ? why : null,
  };
}

/**
 * The links a yes made for the question that was refused, as they stand when it is found to be over:
 * the one its card came to, and any that was not there before it, made since, for the very program
 * that asked. To take back one too many costs its person another sign-in; to leave one leaves it to
 * whoever has the other number.
 */
function madeFor(entry: Entry, status: RemoteStatus | null, card: RemoteBotCard | null): string[] {
  const { ask } = entry.now;
  const same = (client: RemoteBot["client"]) =>
    client?.name === ask.client.name &&
    client.site === ask.client.site &&
    client.proven === ask.client.proven;
  const since = (status?.bots ?? []).filter(
    (bot) => !entry.before.has(bot.id) && bot.created_at >= ask.asked_at && same(bot.client),
  );
  const came = leadsTo(card);
  return [...since.map((bot) => bot.id), ...(came ? [came] : [])];
}

/** What is still there after a no that did not work: a link, the address, or only the question. */
export const stillThere = (no: Refusal, now: number): "link" | "address" | "question" =>
  no.link !== null
    ? "link"
    : no.strange && no.code !== "" && no.until > now
      ? "address"
      : "question";

/** The refusals of this window. */
export const refusals = new Refusals();

export const useRefusals = (store: Refusals = refusals): readonly Refusal[] =>
  useSyncExternalStore(store.subscribe, store.all, store.all);
