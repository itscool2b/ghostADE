/**
 * Plans: how many computers of a Ghost account this relay serves at once.
 *
 * **A connection is a computer.** What is paired with it or linked to it (browsers, iPhones, bots,
 * automations) never counts: it is served while its computer is, however much of it there is. An
 * account has a limit, and that many places. A computer that shows its entitlement takes one and
 * keeps it until it gives it back: it signs out, its remote access is turned off, another computer
 * of the account takes it off the account, or it has not been here for thirty days (`PLACE_MS`).
 * A newcomer never takes a place that is in use, and nothing a computer adds costs it its own.
 *
 * What a computer has is still listed, each thing by a name of its own (a "slot"): `d:<device
 * id>`, `b:<link id>`, and `p:<pairing id>` for a pairing link still waiting to be opened. The
 * list says what exists, so the socket of a device that was removed ends. It is no count.
 *
 * Who decides what:
 * - The website's Worker says what an account's limit is, in an **entitlement**: a short token it
 *   signs (Ed25519) for one account and one computer, good for an hour. This relay holds only the
 *   public keys, so it needs nothing from the website to check one, and cannot make one.
 * - The `Account` object here, one per account, says which of its computers hold a place. One that
 *   holds none is paused with everything it lists. A computer's room only remembers what the
 *   account last said, and not for long (`ANSWER_MS`): it asks again when the computer connects,
 *   and it is told when the account gives the computer's place away.
 * - The computer is never trusted to count. The app is open source: a limit kept only there is a
 *   limit anyone can patch out. What a patched copy can still do is hand one device's key to
 *   several phones; the relay then serves two sockets for that slot and no more.
 *
 * All of it is off until `PLAN_KEYS` is set. With keys set, a computer that sends an entitlement
 * is counted, and one that sends none is served as before until `ENFORCE_FROM`.
 */
import { DurableObject } from "cloudflare:workers";
import { base64url, bytesOf as bytes, HOST_ID } from "./common";

/** What an account says to a computer's room (`Room` in index.ts). */
interface Told extends Rpc.DurableObjectBranded {
  /** The computer's place was given away: nothing of it is served until the account was asked again. */
  lost(): Promise<void>;
}

export interface PlanEnv {
  readonly ACCOUNTS?: DurableObjectNamespace<Account>;
  /** The computers' rooms, for an account that gives one's place away. */
  readonly ROOMS?: DurableObjectNamespace<Told>;
  /**
   * The keys entitlements are signed with, separated by spaces: `<key id>:<Ed25519 public key,
   * base64url>`. More than one while a key is being replaced. Unset: plans are off.
   */
  readonly PLAN_KEYS?: string;
  /** The deployment an entitlement must be made for (`production`, `preview`): its `env`. */
  readonly PLAN_ENV?: string;
  /** From when a computer needs an entitlement to connect at all, as a date. Unset: never. */
  readonly ENFORCE_FROM?: string;
  /** Tests only: how long past its end an entitlement still counts, in ms (`GRACE_MS`). */
  readonly PLAN_GRACE_MS?: string;
  /** Tests only: how long a room goes by its account's last answer, in ms (`ANSWER_MS`). */
  readonly PLAN_ANSWER_MS?: string;
}

/** What the website signed: this account may have `limit` computers here at once, this one too. */
export interface Entitlement {
  /** The account, by an id that says nothing about its owner. */
  readonly aid: string;
  /** The computer it was made for, as `roomTag` names it. */
  readonly rid: string;
  /** The plan's name, for words only (`free`, `plus`). The limit is what counts. */
  readonly plan: string;
  readonly limit: number;
  /**
   * Raised by the website whenever the account's limit changes. An entitlement with a lower
   * number than the account last showed is from before a change, and its limit is not used.
   */
  readonly ver: number;
  /** When it ends, in seconds. */
  readonly exp: number;
}

/**
 * How long past its end an entitlement still counts. The website being down for a while must
 * not cut off a paying person, and the relay cannot tell that from a copy that stopped asking,
 * so the grace is the same for both: three days. An account that cannot be reached gets as long:
 * its last answer stands for three days, and then its computers wait.
 */
export const GRACE_MS = 72 * 60 * 60 * 1000;
/**
 * How long a room goes by what its account last said. After that it asks again before anything
 * more is served, so a place that was given away is not served on for longer than this, even by a
 * room that could not be told. A computer that is here shows a new entitlement twice an hour, and
 * its room asks with each: with more than half an hour here, ordinary use adds no question.
 */
export const ANSWER_MS = 45 * 60 * 1000;
/** An account that did not answer is not asked again by itself before this long. */
export const RETRY_MS = 60 * 1000;
/**
 * How long a computer that is away keeps its place. Thirty days, the time after which its room
 * forgets its links too (`IDLE_ROOM_MS` in index.ts): a place is never given to another computer
 * while the one that held it could come back to phones and bots that still know it. A holiday or a
 * repair fits in it, and nobody has to wait for it: signing out there, or taking the computer off
 * the account from any other one, gives its place back at once.
 */
export const PLACE_MS = 30 * 24 * 60 * 60 * 1000;
/**
 * A computer that is here claims with every new entitlement, twice an hour. One that has not for
 * this long is away, which matters only when an account's limit falls below the places it holds:
 * the computers that are here keep theirs first.
 */
const AWAY_MS = 2 * 60 * 60 * 1000;
/** Sockets one device's slot is served at once: two tabs, or a page reloading over its old self. */
export const SOCKETS_PER_SLOT = 2;
/** The most slots one computer may list: every device and link of several profiles. */
export const MAX_SLOTS = 256;
const MAX_LIMIT = 1024;
const TOKEN_CHARS = 2048;
const SLOT = /^[dbp]:[A-Za-z0-9_-]{1,64}$/;
const ACCOUNT_ID = /^[A-Za-z0-9_-]{16,64}$/;
const ROOM_TAG = /^[A-Za-z0-9_-]{22}$/;
const ROOM_LABEL = "ghost plan v1 room ";

/** The signing keys this deployment names, by key id. */
function keys(env: PlanEnv): Map<string, Uint8Array> {
  const found = new Map<string, Uint8Array>();
  for (const entry of (env.PLAN_KEYS ?? "").split(" ")) {
    const at = entry.indexOf(":");
    if (at <= 0) continue;
    const raw = bytes(entry.slice(at + 1));
    if (raw?.length === 32) found.set(entry.slice(0, at), raw);
  }
  return found;
}

/** Whether this relay counts computers at all: only once it has a key to check with. */
export function plansOn(env: PlanEnv): boolean {
  return !!env.ACCOUNTS && !!env.PLAN_ENV && keys(env).size > 0;
}

/** Whether a computer needs an entitlement to connect, now. Never without keys. */
export function enforcing(env: PlanEnv, now = Date.now()): boolean {
  if (!plansOn(env) || !env.ENFORCE_FROM) return false;
  const from = Date.parse(env.ENFORCE_FROM);
  return Number.isFinite(from) && now >= from;
}

/** A time a test set, or the one that holds. */
function lasting(set: string | undefined, usual: number): number {
  const given = Number(set);
  return set !== undefined && Number.isFinite(given) && given >= 0 ? given : usual;
}

export function graceMs(env: PlanEnv): number {
  return lasting(env.PLAN_GRACE_MS, GRACE_MS);
}

export function answerMs(env: PlanEnv): number {
  return lasting(env.PLAN_ANSWER_MS, ANSWER_MS);
}

/**
 * How an entitlement names a computer: a hash of its id, so the website, which makes
 * entitlements, never has to store the id a browser pairs with.
 */
export async function roomTag(hostId: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(ROOM_LABEL + hostId),
  );
  return base64url(new Uint8Array(digest)).slice(0, 22);
}

/**
 * What the website signed: `<kind>.<payload>.<signature>`, by one of this deployment's keys and
 * for this deployment. The kind is part of what is signed, so one thing it says can never be shown
 * as another. `null` for anything else, whatever is wrong with it.
 */
async function signedClaims(
  env: PlanEnv,
  token: string,
  kind: "v1" | "w1",
): Promise<Record<string, unknown> | null> {
  if (!plansOn(env) || token.length > TOKEN_CHARS) return null;
  const parts = token.split(".");
  if (parts.length !== 3 || parts[0] !== kind) return null;
  const [, payload = "", signature = ""] = parts;
  const body = bytes(payload);
  const signed = bytes(signature);
  if (!body || signed?.length !== 64) return null;
  let claims: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(body));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    claims = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  const { env: made, kid } = claims;
  if (made !== env.PLAN_ENV || typeof kid !== "string") return null;
  const key = keys(env).get(kid);
  if (!key) return null;
  try {
    const verifier = await crypto.subtle.importKey("raw", key, { name: "Ed25519" }, false, [
      "verify",
    ]);
    const said = new TextEncoder().encode(`${kind}.${payload}`);
    return (await crypto.subtle.verify("Ed25519", verifier, signed, said)) ? claims : null;
  } catch {
    return null;
  }
}

/**
 * Whose account a person at everybody's address signed in to (`w1`, made by the website for ten
 * minutes): its id, when it was said for this very request (`about`), and nothing else.
 */
export async function verifyStatement(
  env: PlanEnv,
  token: string,
  about: string,
  now = Date.now(),
): Promise<string | null> {
  const claims = await signedClaims(env, token, "w1");
  if (!claims) return null;
  const { aid, use, for: said, exp } = claims;
  if (use !== "bot" || said !== about) return null;
  if (typeof aid !== "string" || !ACCOUNT_ID.test(aid)) return null;
  if (typeof exp !== "number" || !Number.isFinite(exp) || now > exp * 1000) return null;
  return aid;
}

/**
 * Checks an entitlement for the computer `hostId` (`v1`): made for this computer, and not past its
 * end by more than the grace. `null` for anything else.
 */
export async function verifyEntitlement(
  env: PlanEnv,
  token: string,
  hostId: string,
  now = Date.now(),
): Promise<Entitlement | null> {
  const claims = await signedClaims(env, token, "v1");
  if (!claims) return null;
  const { aid, rid, plan, limit, ver, exp } = claims;
  if (typeof aid !== "string" || !ACCOUNT_ID.test(aid)) return null;
  if (typeof rid !== "string" || !ROOM_TAG.test(rid)) return null;
  if (typeof plan !== "string" || plan.length > 32) return null;
  if (typeof limit !== "number" || !Number.isInteger(limit) || limit < 0 || limit > MAX_LIMIT)
    return null;
  if (typeof ver !== "number" || !Number.isInteger(ver) || ver < 0) return null;
  if (typeof exp !== "number" || !Number.isFinite(exp)) return null;
  if (now > exp * 1000 + graceMs(env)) return null;
  if (rid !== (await roomTag(hostId))) return null;
  return { aid, rid, plan, limit, ver, exp };
}

/** A computer's list of slots, as it sent it: only well-formed names, each once, in order. */
export function slotsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  for (const entry of value.slice(0, MAX_SLOTS))
    if (typeof entry === "string" && SLOT.test(entry)) seen.add(entry);
  return [...seen];
}

/** What a claim answers: the account's limit, and whether this computer holds one of its places. */
export interface Claim {
  readonly limit: number;
  /** This computer holds a place: everything it lists is served. */
  readonly here: boolean;
  /**
   * How many of the account's computers hold a place, this one with them when it does. Left out
   * when the account could not be asked.
   */
  readonly computers?: number;
  /** This computer's list while it holds a place, in the order it came. */
  readonly allowed: readonly string[];
  /** The same list while it holds none: kept by the computer, paused here. */
  readonly over: readonly string[];
  /** The account's other computers that hold a place, and when each last claimed. */
  readonly others: readonly { readonly rid: string; readonly at: number }[];
  /** The entitlement was from before a change of plan: the account's newer limit was used. */
  readonly stale: boolean;
}

/**
 * What a copy of Ghost from before computers were counted reads as "`used` of `limit` connections":
 * it lets nothing new be paired or linked once the two are the same. So it hears one less than the
 * limit at most while its computer is served, and the limit while it is not.
 */
export function used(claim: Claim): number {
  return claim.here ? Math.min(claim.computers ?? 1, Math.max(0, claim.limit - 1)) : claim.limit;
}

/** A computer's place in its account, as it is stored. */
interface Place {
  /**
   * One entry. A relay from before computers were counted adds up the lengths of these lists, and
   * finds this record if it ever runs again: the computer is one connection to it too.
   */
  readonly slots: readonly string[];
  /** When this computer last claimed. */
  readonly at: number;
  /** Since when it has held its place. Not on a record from before computers were counted. */
  readonly since?: number;
  /** Nothing is paired with it or linked to it. */
  readonly idle?: boolean;
  /** Its room's id here, to tell it that its place is gone. It says nothing about the computer. */
  readonly room?: string;
}

/** One of an account's computers, while its places are given out. */
interface Standing {
  readonly rid: string;
  readonly place: Place;
  /** It holds its place already: not the one that asks for its first. */
  readonly holds: boolean;
}

/**
 * Who comes first when an account has more computers than places. One that something hangs on
 * comes before one with nothing to serve, which loses nothing by waiting. Then one that holds its
 * place before one that asks for its first. The rest decides only when the limit fell below the
 * places held: one that is here before one that is away, then whoever has held it longest.
 */
function first(now: number): (a: Standing, b: Standing) => number {
  const away = ({ place }: Standing) => Number(now - place.at > AWAY_MS);
  const since = ({ place }: Standing) => place.since ?? place.at;
  return (a, b) =>
    Number(a.place.idle === true) - Number(b.place.idle === true) ||
    Number(b.holds) - Number(a.holds) ||
    away(a) - away(b) ||
    since(a) - since(b);
}

/**
 * One account's places, by computer. Every claim is one call, and a Durable Object runs its calls
 * one at a time, so two computers cannot both take the last place.
 */
export class Account extends DurableObject<PlanEnv> {
  /**
   * A place for the computer `rid`, which lists what it has (`slots`). It keeps the one it holds,
   * takes a free one, or takes the place of a computer with nothing to serve; else it holds none.
   *
   * `free` names other computers of the account whose places are given up first: one that was
   * taken off the account, or the old self of a copy of Ghost that was installed again and has a
   * new id. Whoever loses a place is told so (`#tell`).
   */
  async claim(input: {
    rid: string;
    slots: readonly string[];
    limit: number;
    ver: number;
    now: number;
    free?: readonly string[];
    room?: string;
  }): Promise<Claim> {
    const rooms = (await this.ctx.storage.get<Record<string, Place>>("rooms")) ?? {};
    const last = (await this.ctx.storage.get<{ ver: number; limit: number }>("plan")) ?? null;
    // The newest entitlement any computer has shown decides the limit.
    const stale = last !== null && input.ver < last.ver;
    const limit = stale ? last.limit : input.limit;
    const hosts = await this.#hosts();
    for (const rid of input.free ?? [])
      if (rid !== input.rid) {
        delete rooms[rid];
        delete hosts[rid];
      }
    if (input.host !== undefined && HOST_ID.test(input.host)) hosts[input.rid] = input.host;
    const held = Object.hasOwn(rooms, input.rid) ? rooms[input.rid] : undefined;
    const me: Standing = {
      rid: input.rid,
      holds: held !== undefined,
      place: {
        slots: [input.rid],
        at: input.now,
        since: held ? (held.since ?? held.at) : input.now,
        ...(input.slots.length === 0 ? { idle: true } : {}),
        ...(input.room === undefined ? {} : { room: input.room }),
      },
    };
    const others = Object.entries(rooms)
      .filter(([rid, place]) => rid !== input.rid && input.now - place.at <= PLACE_MS)
      .filter(([rid]) => !input.free?.includes(rid))
      .map(([rid, place]) => ({ rid, place, holds: true }));
    const holders = [...others, me].sort(first(input.now)).slice(0, limit);
    const here = holders.includes(me);
    const kept = Object.fromEntries(holders.map(({ rid, place }) => [rid, place]));
    await this.ctx.storage.put({
      rooms: kept,
      hosts,
      plan: stale ? last : { ver: input.ver, limit: input.limit },
    });
    for (const [rid, place] of Object.entries(rooms))
      if (rid !== input.rid && !Object.hasOwn(kept, rid)) this.#tell(place, input.now);
    return {
      limit,
      here,
      computers: holders.length,
      allowed: here ? input.slots : [],
      over: here ? [] : input.slots,
      others: holders
        .filter((holder) => holder !== me)
        .map(({ rid, place }) => ({ rid, at: place.at })),
      stale,
    };
  }

  /**
   * Tells the room of a computer that lost its place, so that it stops serving at once. Only one
   * that may still go by what it was told last: any other asks before it serves anything
   * (`ANSWER_MS`), so no sleeping room is woken for this. One that cannot be told finds out the
   * same way.
   */
  #tell({ room, at }: Place, now: number) {
    const rooms = this.env.ROOMS;
    if (!rooms || room === undefined || now - at >= answerMs(this.env)) return;
    const told = async () => rooms.get(rooms.idFromString(room)).lost();
    this.ctx.waitUntil(told().catch(() => {}));
  }

  #hosts(): Promise<Record<string, string>> {
    return this.ctx.storage.get<Record<string, string>>("hosts").then((kept) => kept ?? {});
  }

  /**
   * The ids of this account's computers, all or those named: where a question goes when its person
   * signed in with the account. Never said to anybody but this relay's own rooms.
   */
  async hosts(rids?: readonly string[]): Promise<string[]> {
    return Object.entries(await this.#hosts())
      .filter(([rid]) => rids === undefined || rids.includes(rid))
      .map(([, host]) => host);
  }

  /** A computer's room forgot everything, or its account changed: what it held is free. */
  async release(rid: string): Promise<void> {
    const hosts = await this.#hosts();
    if (Object.hasOwn(hosts, rid)) {
      delete hosts[rid];
      if (Object.keys(hosts).length === 0) await this.ctx.storage.delete("hosts");
      else await this.ctx.storage.put("hosts", hosts);
    }
    const rooms = (await this.ctx.storage.get<Record<string, Place>>("rooms")) ?? {};
    if (!Object.hasOwn(rooms, rid)) return;
    delete rooms[rid];
    if (Object.keys(rooms).length === 0) await this.ctx.storage.delete("rooms");
    else await this.ctx.storage.put("rooms", rooms);
  }
}

/**
 * What a link is told in place of an answer while its computer holds no place. Nothing was done on
 * the computer.
 */
export function pausedText(limit: number, plan: string): string {
  const room = limit === 1 ? "1 computer" : `${limit} computers`;
  const more = plan === "plus" ? "" : ", or get Ghost Plus";
  return `Nothing was done: this link is paused. Its computer's Ghost plan has room for ${room} at once, and this one is over that. Tell your person: in Ghost, under Settings, Remote access, they can sign out on another computer${more}.`;
}

/** What a link is told while the relay could not ask the account, and its computer held no place. */
export const UNCHECKED_TEXT =
  "Nothing was done: Ghost's relay could not check this computer's plan just now, so its links wait. It checks again by itself: try again in a few minutes.";

/** What a link is told while its computer is away because its remote access was turned off. */
export const OFF_TEXT =
  "Nothing was done: remote access is turned off on this computer. Tell your person: in Ghost, under Settings, Remote access, they can turn it on again.";

/** What a link is told while its computer's Ghost account is not signed in. */
export const SIGNED_OUT_TEXT =
  "Nothing was done: this computer's Ghost account is signed out, so its links are paused. Tell your person to sign in to Ghost, under Settings, Remote access.";
