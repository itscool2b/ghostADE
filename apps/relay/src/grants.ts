/**
 * The keys of the bots that signed in, kept in the computer's room beside the links they belong to.
 *
 * A bot holds two: an access key for an hour, and a refresh key that gets it the next pair. Both
 * name their computer and their link, so a key says itself which room to ask. What is kept here is
 * a hash of each and the link's own token sealed under it (`sealing.ts`): the key opens it, this
 * store does not.
 *
 * A refresh key is turned over when it is used. Bots run several workers at once and lose answers,
 * so the former one stays good until a pair it gave is first used, and two minutes more. Used after
 * that it is a copy somebody kept, and nobody here can tell which of the two is the bot: the whole
 * sign-in ends, and the person's computer is told why.
 */
import { randomId, same, sha256 } from "./common";
import { aboutLink, derive, open, seal } from "./sealing";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** How long everything about a sign-in lasts, in ms. */
export interface Times {
  /** A question waits for its person this long. */
  readonly ask: number;
  /** An answered question waits this long for its page, or for the bot that asks by a code. */
  readonly pick: number;
  /** The code the page takes back to the bot can be exchanged this long. */
  readonly code: number;
  /** An exchanged code is remembered this long, to notice it when it comes again. */
  readonly replay: number;
  /** A person has this long to type a bot's code at the general address. */
  readonly type: number;
  /** An access key. */
  readonly access: number;
  /** How long a refresh key outlives the first use of the pair it gave. */
  readonly grace: number;
  /** A pair nobody used for this long is over, as a link is on the computer. */
  readonly idle: number;
  /** What limits count over. */
  readonly window: number;
  /** How long one request of a waiting page is held before it is told that nothing changed. */
  readonly hold: number;
  /** Tests only: when a room its computer left forgets what it stored (`IDLE_ROOM_MS`). */
  readonly room?: number;
}
const TIMES: Times = {
  ask: 2 * MINUTE,
  pick: 5 * MINUTE,
  code: MINUTE,
  replay: 10 * MINUTE,
  type: 10 * MINUTE,
  access: HOUR,
  grace: 2 * MINUTE,
  idle: 90 * DAY,
  window: HOUR,
  hold: 20_000,
};

/** The times, with what a test shortened (`SIGNIN_TIMES`, JSON; never set where people are). */
export function timesOf(env: { readonly SIGNIN_TIMES?: string }): Times {
  if (!env.SIGNIN_TIMES) return TIMES;
  return { ...TIMES, ...(JSON.parse(env.SIGNIN_TIMES) as Partial<Times>) };
}

/** Access and refresh keys start with a letter, so neither can be taken for the other or a token. */
const ACCESS = /^a[A-Za-z0-9_-]{43}$/;
const REFRESH = /^r[A-Za-z0-9_-]{43}$/;
export const isAccess = (part: string) => ACCESS.test(part);
export const isRefresh = (part: string) => REFRESH.test(part);

/**
 * Pairs one sign-in keeps at once: every worker of a bot may have turned the same key over for
 * itself, and each of those pairs is good. Past it the oldest is forgotten, which ends only it.
 */
const MAX_PAIRS = 48;
/** Refresh keys that are over and still recognised when a copy of one turns up. */
const MAX_SPENT = 64;

interface Pair {
  /** The access key's hash, the link's token sealed under it, and when it ends. */
  readonly access: string;
  readonly accessSealed: string;
  readonly accessEnds: number;
  /** The same for the refresh key. */
  readonly refresh: string;
  readonly refreshSealed: string;
  readonly made: number;
  /** The refresh key it was made with, by its hash. None for a sign-in's first pair. */
  readonly from?: string;
  /** When either of its keys was first used. */
  used?: number;
  /** When its refresh key stops being good: a pair it gave is in use. */
  refreshEnds?: number;
}

/** One link's sign-in. A link has one at a time: signing in again renews the link. */
export interface Grant {
  /** Names this sign-in, so that what ends an earlier one never ends a later one. */
  readonly sign: string;
  /** The hash of the link's token when it was made: a renewed link has another. */
  readonly link: string;
  /** The hash of the program's id. */
  readonly client: string;
  /** The address the keys are good at: a card's code, or "" for the general address. */
  readonly resource: string;
  pairs: Pair[];
  spent: string[];
}

export interface Keys {
  readonly access: string;
  readonly refresh: string;
  /** How long the access key is good for, in seconds. */
  readonly seconds: number;
}

export type Turned =
  | { readonly keys: Keys }
  /** Not a key of this sign-in. `copied`: it was one, and turned up again, so all of it ended. */
  | { readonly error: "invalid_grant"; readonly copied?: boolean };

const keyOf = (bot: string) => `grant:${bot}`;

export class Grants {
  readonly #storage: DurableObjectStorage;
  readonly #times: Times;
  /** The last change under way: one at a time, since each reads, waits on the cipher and writes. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(storage: DurableObjectStorage, times: Times) {
    this.#storage = storage;
    this.#times = times;
  }

  #alone<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#turn.then(work);
    this.#turn = run.catch(() => {});
    return run;
  }

  /** The keys of a sign-in that was just approved. Whatever the link had before is over. */
  make(given: {
    readonly host: string;
    readonly bot: string;
    readonly token: string;
    readonly client: string;
    readonly resource: string;
  }): Promise<{ readonly keys: Keys; readonly sign: string }> {
    return this.#alone(async () => {
      const { pair, keys } = await this.#pair(given.host, given.bot, given.token, undefined);
      const grant: Grant = {
        sign: randomId(9),
        link: await sha256(given.token),
        client: given.client,
        resource: given.resource,
        pairs: [pair],
        spent: [],
      };
      await this.#storage.put(keyOf(given.bot), grant);
      return { keys, sign: grant.sign };
    });
  }

  /**
   * The link's token behind an access key, when the key is good now and for this address. `first`
   * says that this is the first anybody used of the sign-in at all.
   */
  open(
    host: string,
    bot: string,
    part: string,
    resource: string,
  ): Promise<{ readonly token: string; readonly link: string; readonly first: boolean } | null> {
    return this.#alone(async () => {
      if (!isAccess(part)) return null;
      const grant = await this.#storage.get<Grant>(keyOf(bot));
      if (!grant || grant.resource !== resource) return null;
      const hash = await sha256(part);
      const pair = grant.pairs.find((one) => same(one.access, hash));
      const now = Date.now();
      if (!pair || now > pair.accessEnds) return null;
      const token = await open(await derive(part, "seal"), pair.accessSealed, aboutLink(host, bot));
      if (token === null) return null;
      const first = grant.pairs.every((one) => one.used === undefined);
      if (pair.used === undefined) {
        this.#using(grant, pair, now);
        await this.#storage.put(keyOf(bot), grant);
      }
      return { token, link: grant.link, first };
    });
  }

  /** The next pair for a refresh key. `resource` is the address it came to; `client` the program
   * that says it is its own, if it said so. */
  turn(given: {
    readonly host: string;
    readonly bot: string;
    readonly part: string;
    readonly client?: string;
    readonly resource: string;
  }): Promise<Turned> {
    return this.#alone(async (): Promise<Turned> => {
      const { host, bot, part } = given;
      if (!isRefresh(part)) return { error: "invalid_grant" };
      const grant = await this.#storage.get<Grant>(keyOf(bot));
      if (!grant) return { error: "invalid_grant" };
      const hash = await sha256(part);
      const now = Date.now();
      const pair = grant.pairs.find((one) => same(one.refresh, hash));
      const copied = pair
        ? pair.refreshEnds !== undefined && now > pair.refreshEnds
        : grant.spent.some((one) => same(one, hash));
      if (copied) {
        await this.#storage.delete(keyOf(bot));
        return { error: "invalid_grant", copied: true };
      }
      if (!pair || now > pair.made + this.#times.idle) return { error: "invalid_grant" };
      if (given.client !== undefined && !same(given.client, grant.client))
        return { error: "invalid_grant" };
      if (given.resource !== grant.resource) return { error: "invalid_grant" };
      const token = await open(
        await derive(part, "seal"),
        pair.refreshSealed,
        aboutLink(host, bot),
      );
      if (token === null) return { error: "invalid_grant" };
      if (pair.used === undefined) this.#using(grant, pair, now);
      const next = await this.#pair(host, bot, token, pair.refresh);
      grant.pairs.push(next.pair);
      this.#tidy(grant, now);
      await this.#storage.put(keyOf(bot), grant);
      return { keys: next.keys };
    });
  }

  /** Ends a link's sign-in, or only the one named `sign`. Whether there was one. */
  end(bot: string, sign?: string): Promise<boolean> {
    return this.#alone(async () => {
      const grant = await this.#storage.get<Grant>(keyOf(bot));
      if (!grant || (sign !== undefined && grant.sign !== sign)) return false;
      return this.#storage.delete(keyOf(bot));
    });
  }

  /** Ends every sign-in. The links that had one. */
  endAll(): Promise<string[]> {
    return this.#alone(async () => {
      const kept = [...(await this.#storage.list<Grant>({ prefix: "grant:" })).keys()];
      if (kept.length > 0) await this.#storage.delete(kept);
      return kept.map((key) => key.slice("grant:".length));
    });
  }

  /**
   * The computer's links as they are now, each with the hash of its token: a sign-in whose link was
   * removed, renewed or ran out ends here, whether or not the computer was away when that happened.
   */
  keep(links: ReadonlyMap<string, string>): Promise<void> {
    return this.#alone(async () => {
      const kept = await this.#storage.list<Grant>({ prefix: "grant:" });
      const gone = [...kept]
        .filter(([key, grant]) => links.get(key.slice("grant:".length)) !== grant.link)
        .map(([key]) => key);
      if (gone.length > 0) await this.#storage.delete(gone);
    });
  }

  /** Until when the last of these keys is good, if nobody uses any of them again. */
  lasts(): Promise<number> {
    return this.#alone(async () => {
      const kept = await this.#storage.list<Grant>({ prefix: "grant:" });
      const made = [...kept.values()].flatMap((grant) => grant.pairs.map((pair) => pair.made));
      return made.length === 0 ? 0 : Math.max(...made) + this.#times.idle;
    });
  }

  /** Two fresh keys, and what is kept of them. */
  async #pair(
    host: string,
    bot: string,
    token: string,
    from: string | undefined,
  ): Promise<{ pair: Pair; keys: Keys }> {
    const access = `a${randomId(32)}`;
    const refresh = `r${randomId(32)}`;
    const about = aboutLink(host, bot);
    const now = Date.now();
    return {
      pair: {
        access: await sha256(access),
        accessSealed: await seal(await derive(access, "seal"), token, about),
        accessEnds: now + this.#times.access,
        refresh: await sha256(refresh),
        refreshSealed: await seal(await derive(refresh, "seal"), token, about),
        made: now,
        ...(from === undefined ? {} : { from }),
      },
      keys: {
        access: `${host}.${bot}.${access}`,
        refresh: `${host}.${bot}.${refresh}`,
        seconds: Math.floor(this.#times.access / 1000),
      },
    };
  }

  /** A pair's first use. Its bot has it now, so the refresh key it came from runs out. */
  #using(grant: Grant, pair: Pair, now: number) {
    pair.used = now;
    const former = grant.pairs.find((one) => one.refresh === pair.from);
    if (former) former.refreshEnds ??= now + this.#times.grace;
  }

  /** Forgets pairs with nothing left in them, and remembers their refresh keys as spent. */
  #tidy(grant: Grant, now: number) {
    const left: Pair[] = [];
    for (const pair of grant.pairs) {
      const spent = pair.refreshEnds !== undefined && now > pair.refreshEnds;
      if (spent && now > pair.accessEnds) grant.spent.push(pair.refresh);
      else left.push(pair);
    }
    // What was never used goes first, but for the pair just made: it is the answer on its way.
    while (left.length > MAX_PAIRS) {
      const unused = left.findIndex((one, at) => one.used === undefined && at < left.length - 1);
      left.splice(Math.max(unused, 0), 1);
    }
    grant.pairs = left;
    grant.spent = grant.spent.slice(-MAX_SPENT);
  }
}
