/**
 * One sign-in at a time: the object behind an address, from the question to the exchange
 * (docs/remote-sessions.md, "Signing a bot in").
 *
 * Its name says what it is for:
 * - `c:<code>` is a card's address, and a link's for as long as the link lives. It knows which
 *   computer holds the code and keeps the questions asked there.
 * - `g:<random>` is one question asked at the general address, by a page.
 * - `u:<code>` is one bot that signs in with a code at the general address.
 * - `w:<network>` counts the wrong codes typed from one network, so that guessing has to wait.
 *
 * What it keeps opens nothing. Of the page's secret, of the code the page takes back and of a bot's
 * device code there are only hashes; the link's token is sealed by the computer under a key made
 * from them, and the program's own `state` under the page's secret. An alarm empties it.
 */
import { DurableObject } from "cloudflare:workers";
import { base64url, HOST_ID, randomId, same, sha256 } from "./common";
import { type Keys, type Times, timesOf } from "./grants";
import type { Env } from "./index";
import { aboutLink, derive, open, seal } from "./sealing";

/** A card's code as it is kept: 8 characters, without those that look like another. */
export const CODE = /^[2-9a-hjkmnp-z]{8}$/;

/** Why a sign-in is over without its person having decided. The page has a sentence for each. */
export type Why =
  /** Nobody holds the address any more, or never did. */
  | "ended"
  /** Nobody answered in time. */
  | "expired"
  /** A newer question took its place. */
  | "replaced"
  /** The computer is not here. */
  | "away"
  /** Ghost on the computer is from before this. */
  | "old"
  /** The computer has a card open for another bot. */
  | "busy"
  /** The link is of a workspace that is not open. */
  | "elsewhere"
  /** Asked too often. */
  | "limited";

/** What a program asked for, checked (`oauth.ts`). */
export interface Begin {
  /** This object's own name: the computer says it back with its answer. */
  readonly at: string;
  /** It signs in with a code instead of a page. */
  readonly device: boolean;
  readonly name: string;
  readonly site: string;
  readonly proven: boolean;
  /** The hash of its id. */
  readonly client: string;
  /** The address its keys will be good at: a card's code, or "". */
  readonly resource: string;
  /** Where the page takes the answer, and what the program wants back with it. */
  readonly redirect?: string;
  readonly state?: string;
  readonly challenge?: string;
}

type Stands =
  /** A bot's code that nobody typed yet. */
  | "begun"
  /** Its person typed it and said which computer: asked when the bot is next heard. */
  | "asking"
  | "asked"
  | "approved"
  /** The page took its answer back to the bot. */
  | "given"
  /** Exchanged. */
  | "used"
  | "refused"
  | "over";

interface Flow {
  readonly id: string;
  readonly at: string;
  readonly device: boolean;
  readonly name: string;
  readonly site: string;
  readonly proven: boolean;
  readonly client: string;
  readonly resource: string;
  readonly redirect?: string;
  readonly challenge?: string;
  /** The program's `state`, sealed under the page's secret. */
  readonly back?: string;
  /** The hash of what is exchanged: the page's code, or the bot's device code. */
  readonly code: string;
  stands: Stands;
  why?: Why;
  /** When it moves on by itself. */
  until: number;
  /** The hash of the page's secret. */
  page?: string;
  number?: number;
  /** Which computers were asked, and with which address (null: by account). */
  rooms: string[];
  to?: Target;
  /** Until when a bot's code can be typed at the general address. */
  readonly typed?: number;
  host?: string;
  bot?: string;
  sealed?: string;
  /** The sign-in it gave, once exchanged. */
  sign?: string;
  /** When its bot last asked how it stands. */
  heard?: number;
}

/** What a page sees of its question. */
export type Seen =
  | { readonly stands: "asking" }
  | { readonly stands: "asked"; readonly number: string }
  | {
      readonly stands: "approved" | "refused";
      /** Where the page goes back to; none for a bot that signs in with a code. */
      readonly to: string | null;
    }
  | { readonly stands: "over"; readonly why: Why };

/** What a page hears: how its question stands, and who asked it. */
export interface Heard {
  readonly now: Seen;
  readonly name: string;
  /** The host its answer goes to, or "" for this device; null when it signs in with a code. */
  readonly site: string | null;
}

/** Which computers a question goes to. */
export interface Target {
  readonly hosts: string[];
  /** The card's code its person typed, or null when they signed in with their account. */
  readonly code: string | null;
  /** That account: only computers that are in it now are asked. */
  readonly account?: string;
}

export type Asked = { readonly page: string; readonly number: string } | { readonly why: Why };

export type Exchanged =
  | { readonly keys: Keys }
  | { readonly error: "invalid_grant" | "invalid_target" };

export type Polled =
  | { readonly keys: Keys }
  | {
      readonly error:
        | "authorization_pending"
        | "slow_down"
        | "access_denied"
        | "expired_token"
        | "invalid_grant";
    };

/** Who may be asked again after a wrong code typed at the general address, and when. */
const FREE_TRIES = 3;
const REST_MS = 60_000;
const LONGEST_REST_MS = 15 * 60_000;
/** Questions an object keeps, the newest: those before are told apart only for a short time. */
const MAX_FLOWS = 8;
/** Pages that may wait on one object at once. */
const MAX_WAITING = 16;
/** How often a bot that signs in with a code may ask, in ms (`interval` in its answer, less a hair). */
export const INTERVAL_SECONDS = 3;
const TOO_SOON_MS = INTERVAL_SECONDS * 1000 - 800;

/** A number the person compares: two digits, any as likely as another. */
function drawNumber(): number {
  for (;;) {
    const [byte = 255] = crypto.getRandomValues(new Uint8Array(1));
    // 180 is the last whole multiple of 90 a byte holds: above it some would come more often.
    if (byte < 180) return 10 + (byte % 90);
  }
}

export class SignIn extends DurableObject<Env> {
  readonly #times: Times;
  /** The last change under way: one at a time, since each reads, asks others and writes. */
  #turn: Promise<unknown> = Promise.resolve();
  readonly #waiting = new Set<() => void>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.#times = timesOf(env);
  }

  #alone<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#turn.then(work);
    this.#turn = run.catch(() => {});
    return run;
  }

  #room(host: string) {
    return this.env.ROOMS.get(this.env.ROOMS.idFromName(host));
  }

  async #flows(): Promise<Flow[]> {
    return (await this.ctx.storage.get<Flow[]>("flows")) ?? [];
  }

  /** Keeps `flows`, sets the alarm for the next thing that ends, and wakes the pages waiting. */
  async #keep(flows: Flow[]) {
    const kept = flows.slice(-MAX_FLOWS);
    if (kept.length > 0) await this.ctx.storage.put("flows", kept);
    else await this.ctx.storage.delete("flows");
    await this.#next(kept);
    for (const wake of [...this.#waiting]) wake();
  }

  async #next(flows: readonly Flow[]) {
    const held = await this.ctx.storage.get<{ until: number | null }>("held");
    const wrong = await this.ctx.storage.get<{ until: number }>("wrong");
    const ends = [
      ...flows.map((flow) => flow.until),
      ...(held && held.until !== null ? [held.until] : []),
      ...(wrong ? [wrong.until] : []),
    ];
    if (ends.length > 0) await this.ctx.storage.setAlarm(Math.min(...ends) + 50);
    else await this.ctx.storage.deleteAlarm();
  }

  // --------------------------------------------------------------------------------- whose it is

  /** Takes this address for a computer, or changes how long it has it. False when it is taken. */
  hold(host: string, until: number | null): Promise<boolean> {
    return this.#alone(async () => {
      const held = await this.#held();
      if (held !== null && held !== host) return false;
      await this.ctx.storage.put("held", { host, until });
      await this.#next(await this.#flows());
      return true;
    });
  }

  /** The computer lets it go. A question still open here is over. */
  release(host: string): Promise<void> {
    return this.#alone(async () => {
      if ((await this.#held()) !== host) return;
      await this.ctx.storage.delete("held");
      const flows = await this.#flows();
      for (const flow of flows)
        if (flow.stands === "asked" || flow.stands === "asking") this.#over(flow, "ended");
      await this.#keep(flows);
    });
  }

  /** The computer that holds this address now. */
  holder(): Promise<string | null> {
    return this.#alone(() => this.#held());
  }

  async #held(): Promise<string | null> {
    const held = await this.ctx.storage.get<{ host: string; until: number | null }>("held");
    if (!held || (held.until !== null && held.until <= Date.now())) return null;
    return held.host;
  }

  // ----------------------------------------------------------------------------------- asking

  /**
   * Asks for a page: at a card's address the computer that holds it, else `hosts`. The page's
   * secret and the number it shows, or why there is nobody to ask.
   */
  ask(begin: Begin, to?: Target): Promise<Asked> {
    return this.#alone(async (): Promise<Asked> => {
      const target = await this.#target(begin, to);
      if (!target) return { why: "ended" };
      const page = randomId(32);
      const code = await derive(page, "code");
      const { state, ...rest } = begin;
      const flow: Flow = {
        ...rest,
        id: randomId(12),
        ...(state === undefined
          ? {}
          : { back: await seal(await derive(page, "state"), state, begin.at) }),
        code: await sha256(code),
        page: await sha256(page),
        stands: "asking",
        until: 0,
        rooms: [],
      };
      const flows = await this.#flows();
      const why = await this.#ask(flow, await derive(code, "seal"), target);
      if (why !== null) return { why };
      await this.#keep([...this.#replacedBy(flows), flow]);
      return { page, number: String(flow.number) };
    });
  }

  /**
   * A bot that signs in with a code. At a card's address its question goes to the computer at
   * once and the number is what it shows its person; at the general address its person types the
   * code (this object's name) first. Null when this object is another bot's.
   */
  begin(begin: Begin): Promise<{ device: string; number: string | null } | { why: Why } | null> {
    return this.#alone(async () => {
      const flows = await this.#flows();
      const device = randomId(32);
      const typed = Date.now() + this.#times.type;
      const flow: Flow = {
        ...begin,
        id: randomId(12),
        code: await sha256(device),
        stands: "begun",
        until: typed,
        rooms: [],
        ...(begin.resource === "" ? { typed } : {}),
      };
      if (begin.resource === "") {
        if (flows.length > 0) return null;
        await this.#keep([flow]);
        return { device, number: null };
      }
      const target = await this.#target(begin);
      if (!target) return { why: "ended" as const };
      const why = await this.#ask(flow, await derive(device, "seal"), target);
      if (why !== null) return { why };
      await this.#keep([...this.#replacedBy(flows), flow]);
      return { device, number: String(flow.number) };
    });
  }

  /** The bot that waits for its code to be typed here: its person may still say where. */
  waits(): Promise<{ readonly name: string } | null> {
    return this.#alone(async () => {
      const [flow] = await this.#flows();
      return flow && typable(flow) ? { name: flow.name } : null;
    });
  }

  /**
   * The person typed the bot's code and said which computer. It is asked when the bot is next
   * heard, with a key only the bot's own code makes: until then this object could not even tell
   * the computer what to seal the link's token under. The page's secret, or null when no bot
   * waits here any more.
   */
  choose(to: Target): Promise<string | null> {
    return this.#alone(async () => {
      const flows = await this.#flows();
      const [flow] = flows;
      if (!flow || !typable(flow)) return null;
      // Asked again by a newer page: the question that was open is over.
      if (flow.stands === "asked") await this.#drop(flow);
      const page = randomId(32);
      flow.page = await sha256(page);
      flow.stands = "asking";
      flow.why = undefined;
      flow.to = to;
      flow.until = Date.now() + this.#times.ask;
      await this.#keep(flows);
      return page;
    });
  }

  async #target(begin: Begin, to?: Target): Promise<Target | null> {
    if (begin.resource === "") return to ?? null;
    const host = await this.#held();
    return host === null ? null : { hosts: [host], code: begin.resource };
  }

  /** Puts the question to the computers, with a number none of them was shown lately. */
  async #ask(flow: Flow, key: string, to: Target): Promise<Why | null> {
    const hosts = to.hosts.filter((host) => HOST_ID.test(host)).slice(0, 8);
    if (hosts.length === 0) return to.code === null ? "away" : "ended";
    const until = Date.now() + this.#times.ask;
    for (let turn = 0; turn < 24; turn += 1) {
      const number = drawNumber();
      // Several computers show one number, so it has to be new to all of them before any is asked.
      if (hosts.length > 1 && !(await this.#newToAll(hosts, number))) continue;
      const told = await Promise.all(
        hosts.map(async (host): Promise<"asked" | "number" | Why> => {
          try {
            return await this.#room(host).question({
              id: flow.id,
              at: flow.at,
              code: to.code,
              ...(to.account === undefined ? {} : { account: to.account }),
              number,
              name: flow.name,
              site: flow.site,
              proven: flow.proven,
              byCode: flow.device,
              key,
              until,
            });
          } catch {
            return "away";
          }
        }),
      );
      const rooms = hosts.filter((_, at) => told[at] === "asked");
      if (rooms.length > 0) {
        flow.stands = "asked";
        flow.why = undefined;
        flow.number = number;
        flow.rooms = rooms;
        flow.until = until;
        return null;
      }
      if (told.includes("number")) continue;
      // The one reason that says most: a computer that is on, before those that are not.
      const said = told.find((one) => one !== "away" && one !== "asked" && one !== "number");
      return (said as Why | undefined) ?? "away";
    }
    return "limited";
  }

  async #newToAll(hosts: readonly string[], number: number): Promise<boolean> {
    const known = await Promise.all(
      hosts.map((host) =>
        this.#room(host)
          .shown(number)
          .catch(() => false),
      ),
    );
    return !known.includes(true);
  }

  /** The questions of `flows` that are still open, now that a newer one is asked here. */
  #replacedBy(flows: Flow[]): Flow[] {
    for (const flow of flows)
      if (flow.stands === "asked" || flow.stands === "asking") this.#over(flow, "replaced");
    return flows;
  }

  /**
   * The question of `flow` is over. A bot whose code was typed at the general address still waits:
   * its person may say again where to ask, for as long as that code lives. How it stands now.
   */
  #over(flow: Flow, why: Why): Stands {
    flow.why = why;
    flow.sealed = undefined;
    const now = Date.now();
    const again = typable(flow) && (flow.typed ?? 0) > now;
    flow.stands = again ? "begun" : "over";
    flow.until = again ? (flow.typed ?? now) : now + this.#times.pick;
    return flow.stands;
  }

  /** Tells the computers that were asked, but for `but`, that nobody waits any more. */
  async #drop(flow: Flow, but?: string) {
    await Promise.all(
      flow.rooms
        .filter((host) => host !== but)
        .map((host) =>
          this.#room(host)
            .gone(flow.id)
            .catch(() => {}),
        ),
    );
  }

  // --------------------------------------------------------------------------------- the answer

  /**
   * What a computer answered. The first answer decides, a yes and a no alike, and the account's
   * other computers drop the question. False when nobody waits for it any more.
   */
  answered(said: {
    ask: string;
    host: string;
    yes: { bot: string; sealed: string } | null;
    why: Why | null;
  }): Promise<boolean> {
    return this.#alone(async () => {
      const flows = await this.#flows();
      const flow = flows.find((one) => one.id === said.ask);
      if (!flow?.rooms.includes(said.host)) return false;
      // Said again, because the computer did not hear that it was taken.
      if (
        said.yes &&
        flow.host === said.host &&
        flow.bot === said.yes.bot &&
        flow.stands !== "over"
      )
        return true;
      if (flow.stands !== "asked" || Date.now() > flow.until) return false;
      if (said.yes) {
        flow.stands = "approved";
        flow.host = said.host;
        flow.bot = said.yes.bot;
        flow.sealed = said.yes.sealed;
        flow.until = Date.now() + this.#times.pick;
      } else if (said.why !== null) {
        // Not a no: this computer cannot show it. The account's others still may.
        this.#without(flow, said.host, said.why);
        await this.#keep(flows);
        return true;
      } else {
        flow.stands = "refused";
        flow.until = Date.now() + this.#times.pick;
      }
      await this.#keep(flows);
      await this.#drop(flow, said.host);
      return true;
    });
  }

  /**
   * A computer does not have the question `ask` before its person any more: a newer one took its
   * place there, or Ghost was closed. The question is over once no computer has it.
   */
  close(ask: string, host: string, why: Why): Promise<void> {
    return this.#alone(async () => {
      const flows = await this.#flows();
      const flow = flows.find((one) => one.id === ask);
      if (flow?.stands !== "asked") return;
      this.#without(flow, host, why);
      await this.#keep(flows);
    });
  }

  #without(flow: Flow, host: string, why: Why) {
    flow.rooms = flow.rooms.filter((one) => one !== host);
    if (flow.rooms.length === 0) this.#over(flow, why);
  }

  /**
   * How a page's question stands, for whoever holds its secret. While it stands as `seen` the
   * request is held for a while, so the page hears at once when that changes.
   */
  async wait(page: string, issuer: string, seen: string | null): Promise<Heard | null> {
    const hash = await sha256(page);
    const deadline = Date.now() + this.#times.hold;
    for (;;) {
      const heard = await this.#alone(() => this.#hear(page, hash, issuer));
      const left = deadline - Date.now();
      if (heard === null || heard.now.stands !== seen || left <= 0) return heard;
      if (this.#waiting.size >= MAX_WAITING) return heard;
      await new Promise<void>((resolve) => {
        const done = () => {
          clearTimeout(timer);
          this.#waiting.delete(done);
          resolve();
        };
        const timer = setTimeout(done, left);
        this.#waiting.add(done);
      });
    }
  }

  async #hear(page: string, hash: string, issuer: string): Promise<Heard | null> {
    const flows = await this.#flows();
    const flow = flows.find((one) => one.page !== undefined && same(one.page, hash));
    if (!flow) return null;
    const now = await this.#seen(flow, flows, page, issuer);
    return { now, name: flow.name, site: flow.device ? null : flow.site };
  }

  async #seen(flow: Flow, flows: Flow[], page: string, issuer: string): Promise<Seen> {
    switch (flow.stands) {
      case "asked":
        return { stands: "asked", number: String(flow.number) };
      case "approved":
      case "given":
      case "used": {
        // Once it was exchanged the address is worth nothing, and going there again would look
        // like a stolen code.
        if (flow.device || flow.stands === "used") return { stands: "approved", to: null };
        // From the moment the page has it, the code is good for a minute.
        if (flow.stands === "approved") {
          flow.stands = "given";
          flow.until = Date.now() + this.#times.code;
          await this.#keep(flows);
        }
        const code = await derive(page, "code");
        const value = flow.resource === "" ? `${flow.at.slice(2)}.${code}` : code;
        return { stands: "approved", to: await this.#back(flow, page, issuer, { code: value }) };
      }
      case "refused":
        return {
          stands: "refused",
          to: flow.device ? null : await this.#back(flow, page, issuer, { error: "access_denied" }),
        };
      case "over":
        return { stands: "over", why: flow.why ?? "ended" };
      default:
        // A bot's code whose question came to nothing: its person may ask again.
        return flow.why === undefined ? { stands: "asking" } : { stands: "over", why: flow.why };
    }
  }

  /** The address the page goes back to: the program's own, with what it is told. */
  async #back(
    flow: Flow,
    page: string,
    issuer: string,
    said: Record<string, string>,
  ): Promise<string | null> {
    if (flow.redirect === undefined) return null;
    const state =
      flow.back === undefined ? null : await open(await derive(page, "state"), flow.back, flow.at);
    return returnTo(flow.redirect, {
      ...said,
      ...(state === null ? {} : { state }),
      iss: issuer,
    });
  }

  // ------------------------------------------------------------------------------- the exchange

  /**
   * The page's code for the bot's keys. A code is tried once: whatever is wrong with the try, it
   * is spent, and one that was exchanged before takes back what it gave.
   */
  exchange(given: {
    code: string;
    client: string;
    redirect: string | null;
    verifier: string;
    /** The address the bot names, or null when it names none. */
    resource: string | null;
  }): Promise<Exchanged> {
    return this.#alone(async (): Promise<Exchanged> => {
      const flows = await this.#flows();
      const hash = await sha256(given.code);
      const flow = flows.find((one) => !one.device && same(one.code, hash));
      if (!flow) return { error: "invalid_grant" };
      if (flow.stands === "used") {
        await this.#takeBack(flow, flows);
        return { error: "invalid_grant" };
      }
      if (flow.stands !== "given" || Date.now() > flow.until) return { error: "invalid_grant" };
      const wrongTarget = given.resource !== null && given.resource !== flow.resource;
      const right =
        same(flow.client, given.client) &&
        // A program that follows OAuth 2.1 alone does not say it again.
        (given.redirect === null || flow.redirect === given.redirect) &&
        same(flow.challenge ?? "", await challengeOf(given.verifier)) &&
        !wrongTarget;
      const keys = await this.#use(flow, flows, right ? given.code : null);
      if (keys) return { keys };
      return { error: wrongTarget ? "invalid_target" : "invalid_grant" };
    });
  }

  /** How a bot that signs in with a code stands, and its keys once its person approved. */
  poll(device: string, client: string): Promise<Polled> {
    return this.#alone(async (): Promise<Polled> => {
      const flows = await this.#flows();
      const hash = await sha256(device);
      const flow = flows.find((one) => one.device && same(one.code, hash));
      if (!flow || !same(flow.client, client)) return { error: "invalid_grant" };
      const now = Date.now();
      const soon = flow.heard !== undefined && now - flow.heard < TOO_SOON_MS;
      flow.heard = now;
      switch (flow.stands) {
        case "asking": {
          // Its person said where: now that the bot is heard, its own code makes the key.
          const why = await this.#ask(
            flow,
            await derive(device, "seal"),
            flow.to ?? { hosts: [], code: null },
          );
          const stands = why === null ? "asked" : this.#over(flow, why);
          await this.#keep(flows);
          return { error: stands === "over" ? "expired_token" : "authorization_pending" };
        }
        case "begun":
        case "asked":
          await this.ctx.storage.put("flows", flows);
          return { error: soon ? "slow_down" : "authorization_pending" };
        case "approved": {
          const keys = await this.#use(flow, flows, device);
          return keys ? { keys } : { error: "invalid_grant" };
        }
        case "refused":
          return { error: "access_denied" };
        case "used":
          await this.#takeBack(flow, flows);
          return { error: "invalid_grant" };
        default:
          return { error: "expired_token" };
      }
    });
  }

  /**
   * Spends a flow, and gives its keys when `secret` is right (null: the try was wrong). It is
   * marked and written before anything else, so of two that come together one finds it spent.
   */
  async #use(flow: Flow, flows: Flow[], secret: string | null): Promise<Keys | null> {
    const { host = "", bot = "", sealed = "" } = flow;
    flow.stands = "used";
    flow.sealed = undefined;
    flow.until = Date.now() + this.#times.replay;
    await this.#keep(flows);
    const token =
      secret === null
        ? null
        : await open(await derive(secret, "seal"), sealed, aboutLink(host, bot));
    const signed =
      token === null
        ? null
        : await this.#room(host).sign({
            bot,
            token,
            client: flow.client,
            resource: flow.resource,
          });
    if (!signed) {
      // The link was made for this sign-in and nobody will come for it.
      await this.#room(host).unused(flow.id, bot);
      return null;
    }
    flow.sign = signed.sign;
    await this.#keep(flows);
    return signed.keys;
  }

  /** A code that came twice: somebody else has seen it, so what it gave ends. */
  async #takeBack(flow: Flow, flows: Flow[]) {
    if (flow.sign === undefined || flow.host === undefined || flow.bot === undefined) return;
    const { sign } = flow;
    flow.sign = undefined;
    await this.#keep(flows);
    await this.#room(flow.host).twice(flow.bot, sign);
  }

  // ------------------------------------------------------------------------------- wrong codes

  /** How many seconds this network waits before another code is looked at. */
  resting(): Promise<number> {
    return this.#alone(async () => {
      const wrong = await this.ctx.storage.get<{ rest: number }>("wrong");
      return Math.max(0, Math.ceil(((wrong?.rest ?? 0) - Date.now()) / 1000));
    });
  }

  /**
   * A wrong code was typed. From the third within the hour each costs a wait, twice as long as the
   * last. A right one in between takes nothing back: whoever guesses has right ones of their own.
   */
  wrong(): Promise<number> {
    return this.#alone(async () => {
      const now = Date.now();
      const before = await this.ctx.storage.get<{ tries: number; until: number }>("wrong");
      const tries = (before && before.until > now ? before.tries : 0) + 1;
      const pause =
        tries < FREE_TRIES
          ? 0
          : Math.min(REST_MS * 2 ** Math.min(tries - FREE_TRIES, 8), LONGEST_REST_MS);
      await this.ctx.storage.put("wrong", {
        tries,
        rest: now + pause,
        until: now + this.#times.window,
      });
      await this.#next(await this.#flows());
      return Math.ceil(pause / 1000);
    });
  }

  // ------------------------------------------------------------------------------------- time

  override alarm(): Promise<void> {
    return this.#alone(async () => {
      const now = Date.now();
      const held = await this.ctx.storage.get<{ until: number | null }>("held");
      if (held && held.until !== null && held.until <= now) await this.ctx.storage.delete("held");
      const wrong = await this.ctx.storage.get<{ until: number }>("wrong");
      if (wrong && wrong.until <= now) await this.ctx.storage.delete("wrong");
      const flows = await this.#flows();
      const left: Flow[] = [];
      for (const flow of flows) {
        if (flow.until > now) {
          left.push(flow);
          continue;
        }
        if (flow.stands === "asked" || flow.stands === "asking") {
          this.#over(flow, "expired");
          await this.#drop(flow);
          left.push(flow);
        } else if (flow.stands === "approved" || flow.stands === "given") {
          // Approved, and its bot never came for the keys: the link is of no use to anybody.
          if (flow.host && flow.bot)
            await this.#room(flow.host)
              .unused(flow.id, flow.bot)
              .catch(() => {});
          this.#over(flow, "expired");
          left.push(flow);
        }
      }
      if (
        left.length === 0 &&
        !(await this.ctx.storage.get("held")) &&
        !(await this.ctx.storage.get("wrong"))
      ) {
        await this.ctx.storage.deleteAll();
        for (const wake of [...this.#waiting]) wake();
        return;
      }
      await this.#keep(left);
    });
  }
}

/** Whether a bot's code can still be typed, and its question still be asked anew. */
function typable(flow: Flow): boolean {
  return (
    flow.typed !== undefined &&
    (flow.stands === "begun" || flow.stands === "asking" || flow.stands === "asked")
  );
}

/** PKCE's S256: what the page was opened with, from what the bot now shows. */
async function challengeOf(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return base64url(new Uint8Array(digest));
}

/**
 * `redirect` with `said` added to its query, and nothing else about it changed: an address is
 * compared letter for letter by the program it goes to, so it is never parsed and written again.
 */
export function returnTo(redirect: string, said: Record<string, string>): string {
  const query = new URLSearchParams(said).toString();
  const joint = !redirect.includes("?") ? "?" : /[?&]$/.test(redirect) ? "" : "&";
  return `${redirect}${joint}${query}`;
}
