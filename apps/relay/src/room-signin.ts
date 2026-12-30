/**
 * A computer's side of signing bots in: which addresses are its own, the one question it is asked at
 * a time, and the keys of the bots that signed in (docs/remote-sessions.md, "Signing a bot in").
 *
 * The computer says what is so (`q{"state":...}`): its links, and the card its person has open.
 * Everything here follows from that. An address nobody declares any more is let go, and a sign-in
 * whose link is gone ends, also when that happened while the computer was away.
 */
import { BOT_ID, HOST_ID, SECRET, same, sha256 } from "./common";
import { Grants, isAccess, type Keys, type Times, type Turned, timesOf } from "./grants";
import type { Env } from "./index";
import { CODE, type Why } from "./signin";

/** What a computer is asked, for a program that wants to be linked. */
export interface Question {
  readonly id: string;
  /** The object that waits for the answer. The computer says it back. */
  readonly at: string;
  /** The address it came in at, or null when the person signed in with their account. */
  readonly code: string | null;
  /** That account: a computer that is not in it now is not asked. */
  readonly account?: string;
  readonly number: number;
  /** What the program calls itself, already made plain. */
  readonly name: string;
  /** The host its answer goes to; empty for this device's own loopback or an app's scheme. */
  readonly site: string;
  readonly proven: boolean;
  readonly byCode: boolean;
  /** What the computer seals the link's token under. Never stored here. */
  readonly key: string;
  readonly until: number;
}

/** A link as its computer declares it: what a call through it is shown, and the address it has. */
export interface Declared {
  readonly hash: string;
  readonly full?: true;
  readonly read?: true;
  readonly ship?: true;
  readonly v: number;
  readonly code?: string;
}

/** The addresses this computer holds: a card's until a time, a link's (null) until it is let go. */
type Codes = Record<string, number | null>;

/** Something the computer is told, now or when it is next here. */
type Note =
  | { readonly ended: { readonly bot: string; readonly why: "copied" | "twice" | "forgotten" } }
  | { readonly unused: { readonly ask: string; readonly bot: string } };

const MAX_LINKS = 256;
/** A card's address lives ten minutes. The computer may ask for less, never for more. */
const CARD_MS = 10 * 60_000;
/** New addresses a computer may claim in a minute: a card draws one, or a few when one is taken. */
const CLAIMS_A_MINUTE = 20;
/**
 * Questions in an hour: at a link's own address, where a bot that lost its keys signs in again,
 * three; for an account, six; while a card is open, thirty.
 */
const ASKS = { link: 3, account: 6, card: 30 } as const;
const MAX_NOTES = 32;
const ASK_ID = /^[A-Za-z0-9_-]{16}$/;
const AT = /^[cgu]:[A-Za-z0-9_-]{8,22}$/;
const SEALED = /^[A-Za-z0-9_-]{40,200}$/;

/** What a room keeps for bots that signed in while its computer is away for long. */
export const isOfSignIn = (key: string) =>
  key === "links" || key === "codes" || key === "notes" || key.startsWith("grant:");

/** What the computer declared about its links, with whatever is not well formed left out. */
export function declared(said: unknown): Map<string, Declared> {
  const links = new Map<string, Declared>();
  if (!Array.isArray(said)) return links;
  for (const entry of said.slice(0, MAX_LINKS)) {
    const { id, hash, full, read, v, code } = (entry ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !BOT_ID.test(id)) continue;
    if (typeof hash !== "string" || !SECRET.test(hash)) continue;
    links.set(id, {
      hash,
      ...(read === true ? { read } : full === true ? { full } : {}),
      v: typeof v === "number" && Number.isFinite(v) ? v : 1,
      ...(typeof code === "string" && CODE.test(code) ? { code } : {}),
    });
  }
  return links;
}

export class RoomSignIn {
  readonly #ctx: DurableObjectState;
  readonly #env: Env;
  readonly #host: () => WebSocket | null;
  /** The account this computer is counted in now, if any. */
  readonly #account: () => Promise<string | null>;
  readonly #times: Times;
  readonly #grants: Grants;
  /** When this computer claimed addresses it did not have. Lost when the room sleeps. */
  #claims: number[] = [];

  constructor(
    ctx: DurableObjectState,
    env: Env,
    host: () => WebSocket | null,
    account: () => Promise<string | null>,
  ) {
    this.#ctx = ctx;
    this.#env = env;
    this.#host = host;
    this.#account = account;
    this.#times = timesOf(env);
    this.#grants = new Grants(ctx.storage, this.#times);
  }

  #get<T>(key: string): Promise<T | undefined> {
    return this.#ctx.storage.get<T>(key);
  }

  #object(name: string) {
    const all = this.#env.SIGNINS;
    return all ? all.get(all.idFromName(name)) : null;
  }

  async #id(): Promise<string> {
    return (await this.#get<string>("id")) ?? "";
  }

  // ------------------------------------------------------------------------- the computer's words

  /** A `q` frame from the computer. False when it is none this relay knows. */
  async frame(socket: WebSocket, body: unknown): Promise<boolean> {
    if (body === null || typeof body !== "object") return false;
    const { state, answer } = body as { state?: unknown; answer?: unknown };
    if (state !== null && typeof state === "object") await this.#state(socket, state);
    else if (answer !== null && typeof answer === "object") await this.#answer(socket, answer);
    else return false;
    return true;
  }

  async #state(socket: WebSocket, said: object) {
    const { links: listed, card, ask } = said as { links?: unknown; card?: unknown; ask?: unknown };
    const links = declared(listed);
    const now = Date.now();
    await this.#ctx.storage.put("links", Object.fromEntries(links));
    await this.#grants.keep(new Map([...links].map(([id, link]) => [id, link.hash])));

    const before = (await this.#get<Codes>("codes")) ?? {};
    const wanted = new Map<string, number | null>();
    const open = (card ?? {}) as { code?: unknown; ms?: unknown };
    const code = typeof open.code === "string" && CODE.test(open.code) ? open.code : null;
    if (code !== null) {
      const ms = typeof open.ms === "number" && open.ms > 0 ? Math.min(open.ms, CARD_MS) : 0;
      // The time a card has runs from when it was first declared: saying it again adds nothing.
      const known = before[code];
      wanted.set(code, typeof known === "number" ? Math.min(known, now + ms) : now + ms);
    }
    for (const link of links.values()) if (link.code) wanted.set(link.code, null);
    const held: Codes = {};
    for (const [each, until] of wanted) {
      if (Object.hasOwn(before, each) && before[each] === until) held[each] = until;
      else if (await this.#hold(each, until, Object.hasOwn(before, each))) held[each] = until;
    }
    // Kept before the others are let go: one of them asked just now finds no owner, never two.
    await this.#ctx.storage.put("codes", held);
    for (const each of Object.keys(before))
      if (!Object.hasOwn(held, each)) await this.#object(`c:${each}`)?.release(await this.#id());
    if (code !== null) send(socket, { card: { code, ok: Object.hasOwn(held, code) } });

    const is = socket.deserializeAttachment() as { signs?: true } | null;
    if (!is?.signs) {
      socket.serializeAttachment({ ...is, signs: true });
      // The first this computer says after it came back. A question it no longer has on its
      // screen (Ghost was closed) is over, and its page says so.
      const question = await this.#get<{ id: string; at: string }>("question");
      if (question && question.id !== ask) {
        await this.#ctx.storage.delete("question");
        await this.#object(question.at)?.close(question.id, await this.#id(), "away");
      }
    }
    const notes = await this.#get<Note[]>("notes");
    if (notes) {
      await this.#ctx.storage.delete("notes");
      for (const note of notes) send(socket, note);
    }
  }

  /** Whether `code` is this computer's from now on. Another computer's address is refused. */
  async #hold(code: string, until: number | null, own: boolean): Promise<boolean> {
    if (until !== null && until <= Date.now()) return false;
    if (!own) {
      const now = Date.now();
      this.#claims = this.#claims.filter((at) => now - at < 60_000);
      if (this.#claims.length >= CLAIMS_A_MINUTE) return false;
      this.#claims.push(now);
    }
    return (await this.#object(`c:${code}`)?.hold(await this.#id(), until)) ?? false;
  }

  /** What the person decided. The object that asked says whether it was still waiting. */
  async #answer(socket: WebSocket, said: object) {
    const { ask, at, ok, bot, sealed, why } = said as Record<string, unknown>;
    if (typeof ask !== "string" || !ASK_ID.test(ask)) return;
    if (typeof at !== "string" || !AT.test(at)) return;
    const yes =
      ok === true &&
      typeof bot === "string" &&
      BOT_ID.test(bot) &&
      typeof sealed === "string" &&
      SEALED.test(sealed)
        ? { bot, sealed }
        : null;
    if (ok === true && !yes) return;
    // The computer says its links before it answers, so a link it approved is known by now.
    const links = (await this.#get<Record<string, Declared>>("links")) ?? {};
    let taken = false;
    if (yes === null || Object.hasOwn(links, yes.bot))
      try {
        taken =
          (await this.#object(at)?.answered({
            ask,
            host: await this.#id(),
            yes,
            // Not a no: another workspace is open there, or its person closed the card.
            why: why === "elsewhere" ? "elsewhere" : why === "closed" ? "ended" : null,
          })) ?? false;
      } catch {
        // The object could not be reached: unanswered, and the computer says it again.
        return;
      }
    const question = await this.#get<{ id: string }>("question");
    if (question?.id === ask) await this.#ctx.storage.delete("question");
    send(socket, { taken: { ask, ok: taken } });
  }

  // ------------------------------------------------------------------------------- the question

  /**
   * Asks the computer. One question at a time: a newer one takes the place of the one before it,
   * whose page is told. `number` when this computer was shown that number within the hour, so the
   * number on somebody else's page can never be the one its person is looking at.
   */
  async question(asked: Question): Promise<"asked" | "number" | Why> {
    const socket = this.#host();
    if (!socket) return "away";
    // A copy of Ghost from before this takes no notice of the frame: say so, and do not wait.
    if (!(socket.deserializeAttachment() as { signs?: true } | null)?.signs) return "old";
    if (asked.account !== undefined && asked.account !== (await this.#account())) return "away";
    const now = Date.now();
    const { code } = asked;
    const codes = (await this.#get<Codes>("codes")) ?? {};
    const card = Object.values(codes).some((until) => until !== null && until > now);
    let most: number = ASKS.account;
    // What was asked while the card was open does not count against the link made through it.
    let key = "account";
    if (code !== null) {
      const until = Object.hasOwn(codes, code) ? codes[code] : undefined;
      if (until === undefined || (until !== null && until <= now)) return "ended";
      most = until === null ? ASKS.link : ASKS.card;
      key = `${until === null ? "link" : "card"} ${code}`;
      if (until === null) {
        // The address of a link that is made. It is asked for again only where its person can see
        // the link, and never over a card they have open for another bot.
        const links = (await this.#get<Record<string, Declared>>("links")) ?? {};
        const bots = (await this.#get<Record<string, string>>("bots")) ?? {};
        const shown = Object.entries(links).some(
          ([id, link]) => link.code === code && Object.hasOwn(bots, id),
        );
        if (!shown) return "elsewhere";
        if (card) return "busy";
      }
    }
    const window = this.#times.window;
    const counts = (await this.#get<Record<string, number[]>>("asks")) ?? {};
    for (const [each, times] of Object.entries(counts)) {
      const recent = times.filter((at) => now - at < window);
      if (recent.length > 0) counts[each] = recent;
      else delete counts[each];
    }
    if ((counts[key]?.length ?? 0) >= most) return "limited";
    const numbers = await this.#numbers(now);
    if (numbers.some(([number]) => number === asked.number)) return "number";
    counts[key] = [...(counts[key] ?? []), now];
    const before = await this.#get<{ id: string; at: string }>("question");
    await this.#ctx.storage.put({
      asks: counts,
      numbers: [...numbers, [asked.number, now]],
      question: { id: asked.id, at: asked.at },
    });
    // The page of the question before it says that another one took its place. Its own object
    // knows already when both came in at the same address.
    if (before && before.at !== asked.at) {
      const id = await this.#id();
      this.#ctx.waitUntil(
        Promise.resolve(this.#object(before.at)?.close(before.id, id, "replaced")).catch(() => {}),
      );
    }
    send(socket, {
      ask: {
        id: asked.id,
        at: asked.at,
        ...(code === null ? {} : { code }),
        number: String(asked.number),
        name: asked.name,
        site: asked.site,
        proven: asked.proven,
        by_code: asked.byCode,
        key: asked.key,
        ms: Math.max(0, asked.until - now),
      },
    });
    return "asked";
  }

  /** The numbers this computer was shown within the hour, and when. */
  async #numbers(now: number): Promise<[number, number][]> {
    const kept = (await this.#get<[number, number][]>("numbers")) ?? [];
    return kept.filter(([, at]) => now - at < this.#times.window);
  }

  /** Whether this computer was shown `number` within the hour. */
  async shown(number: number): Promise<boolean> {
    return (await this.#numbers(Date.now())).some(([one]) => one === number);
  }

  /** A question is over without this computer's answer: nobody waits for it any more. */
  async gone(ask: string) {
    const question = await this.#get<{ id: string }>("question");
    if (question?.id === ask) await this.#ctx.storage.delete("question");
    const socket = this.#host();
    if (socket) send(socket, { gone: { ask } });
  }

  // -------------------------------------------------------------------------------- the keys

  /** The keys of a sign-in its person approved, when the link it was approved with is still here. */
  async sign(given: {
    readonly bot: string;
    readonly token: string;
    readonly client: string;
    readonly resource: string;
  }): Promise<{ readonly keys: Keys; readonly sign: string } | null> {
    const link = (await this.#get<Record<string, Declared>>("links"))?.[given.bot];
    if (!link || !same(link.hash, await sha256(given.token))) return null;
    return this.#grants.make({ host: await this.#id(), ...given });
  }

  /** The next pair for a refresh key. It needs nothing from the computer, which may be asleep. */
  async refresh(given: {
    readonly bot: string;
    readonly part: string;
    readonly client?: string;
    readonly resource: string;
  }): Promise<Turned> {
    const turned = await this.#grants.turn({ host: await this.#id(), ...given });
    if ("copied" in turned && turned.copied)
      await this.#tell({ ended: { bot: given.bot, why: "copied" } });
    return turned;
  }

  /** A code came twice: what it gave is over. */
  async twice(bot: string, sign: string) {
    if (await this.#grants.end(bot, sign)) await this.#tell({ ended: { bot, why: "twice" } });
  }

  /** A link was approved and its bot never came for it. */
  async unused(ask: string, bot: string) {
    await this.#tell({ unused: { ask, bot } });
  }

  /** This computer was taken off its account: every bot that signed in has to do it again. */
  async forgotten() {
    for (const bot of await this.#grants.endAll())
      await this.#tell({ ended: { bot, why: "forgotten" } });
  }

  /** Until when a bot that signed in may still come with its keys. */
  lasts(): Promise<number> {
    return this.#grants.lasts();
  }

  /** The room forgets everything: its addresses are free for others. */
  async letGo() {
    const codes = (await this.#get<Codes>("codes")) ?? {};
    const id = await this.#id();
    for (const code of Object.keys(codes))
      try {
        await this.#object(`c:${code}`)?.release(id);
      } catch {
        // It stays taken, which costs one address of 850 billion.
      }
  }

  /**
   * The link a request at the new addresses speaks for, or null when its key is wrong, over, or
   * made for another address. `bearer` is what stands after `<host>.<bot>.`: an access key, or at
   * the general address (`resource` "") a link's own token, for a bot that cannot sign in.
   */
  async link(
    bot: string,
    bearer: string,
    resource: string,
  ): Promise<{ readonly token: string; readonly declared: Declared } | null> {
    const links = (await this.#get<Record<string, Declared>>("links")) ?? {};
    const link = Object.hasOwn(links, bot) ? links[bot] : undefined;
    if (!link) return null;
    if (SECRET.test(bearer))
      return resource === "" && same(link.hash, await sha256(bearer))
        ? { token: bearer, declared: link }
        : null;
    if (!isAccess(bearer)) return null;
    const opened = await this.#grants.open(await this.#id(), bot, bearer, resource);
    if (!opened || opened.link !== link.hash) return null;
    // The bot is here with its keys: the card on its person's screen can say so.
    if (opened.first) {
      const socket = this.#host();
      if (socket) send(socket, { used: { bot } });
    }
    return { token: opened.token, declared: link };
  }

  /** Says `note` to the computer, or keeps it until the computer is here. */
  async #tell(note: Note) {
    const socket = this.#host();
    if (socket && (socket.deserializeAttachment() as { signs?: true } | null)?.signs) {
      send(socket, note);
      return;
    }
    const notes = (await this.#get<Note[]>("notes")) ?? [];
    await this.#ctx.storage.put("notes", [...notes, note].slice(-MAX_NOTES));
  }
}

/** A computer's id, as the parts of a key name it. */
export const isHost = (text: string) => HOST_ID.test(text);

function send(socket: WebSocket, body: object) {
  try {
    socket.send(`q${JSON.stringify(body)}`);
  } catch {
    // The computer's socket closed.
  }
}
