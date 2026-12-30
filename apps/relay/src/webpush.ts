/**
 * Notifications for the remote page, through the browser makers' push services (RFC 8030).
 *
 * A browser that turned notifications on gave its computer an address at its push service and a
 * key of its own. The computer seals what it says for that key (RFC 8291, in
 * crates/ghost-remote/src/webpush.rs) and asks this relay to send it (`w`). The relay checks where
 * it goes, signs for the push service with the site's one key (VAPID, RFC 8292) and passes the
 * sealed bytes on. Neither this relay nor the push service can read them, and the relay knows the
 * browser's address only while it sends: a room counts what went by a hash of it.
 *
 * Off until the owner sets `VAPID_KEY`. The key's public half goes to each computer
 * (`f{"web":"<key>"}`) and from there to the page: a browser takes notifications from that key
 * alone. Another key in its place ends every address given for the one before; each page gives a
 * new one at its next visit.
 */
import type { Apns, Pushed } from "./index";
import SERVICES from "./push-services.json" with { type: "json" };

export interface WebPushEnv {
  /** The key browsers' notifications are signed with, a PKCS#8 PEM, set by the owner. */
  readonly VAPID_KEY?: string;
  /** The website's origin: whom a push service writes to about what this relay sends. */
  readonly APP_ORIGIN: string;
  /** The class that signs for push services. Its object `vapid` keeps the tokens for these. */
  readonly APNS?: DurableObjectNamespace<Apns>;
}

/** A notification for a browser, as a computer asks for it (`w`), checked. */
export interface WebPush {
  /** The computer's own name for it, said back with the answer. */
  readonly id: string;
  /** The browser's address at its push service. */
  readonly to: string;
  /** What the computer sealed: the whole body, base64url. */
  readonly b: string;
  /** How long the push service keeps trying, in seconds. */
  readonly ttl: number;
  /** `high` wakes a phone that sleeps. */
  readonly urgency: "normal" | "high";
  /** A newer one with the same topic replaces it while it waits at the push service. */
  readonly topic?: string;
}

const ID_CHARS = 64;
/** The longest address a browser may have, as the computer has it (`MAX_ENDPOINT`). */
const ADDRESS_CHARS = 1024;
/** What every push service takes in one body, 4,096 bytes, in base64url. */
const SEALED = /^[A-Za-z0-9_-]{1,5462}$/;
const TOPIC = /^[A-Za-z0-9_-]{1,32}$/;
const TTL_MAX_SECONDS = 86_400;
/** How long a push service has to answer. After that it is unreachable. */
const WAIT_MS = 30_000;
/**
 * How long a token is good for, and how much of that is left when the next one is made. A push
 * service takes no more than 24 hours, and Apple asks for no new one within the hour.
 */
const TOKEN_SECONDS = 12 * 60 * 60;
const TOKEN_LEFT_SECONDS = 60 * 60;
/** Push services whose tokens are kept: Microsoft alone has a few dozen hosts. */
const MAX_TOKENS = 64;
const TOKEN_KEY = "vapid ";

/** Unpadded base64url as bytes. Throws on anything else. */
function bytes(text: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) =>
    char.charCodeAt(0),
  );
}

function base64url(raw: Uint8Array): string {
  return btoa(String.fromCharCode(...raw))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

interface Keys {
  readonly own: CryptoKey;
  /** The public half as browsers and push services write it: an uncompressed point, base64url. */
  readonly shown: string;
}

/** `VAPID_KEY` as it was last read here. */
let kept: { readonly pem: string; readonly keys: Promise<Keys | null> } | undefined;

function keysOf(env: WebPushEnv): Promise<Keys | null> {
  const pem = env.VAPID_KEY?.trim() ?? "";
  if (kept?.pem !== pem) kept = { pem, keys: readKeys(pem) };
  return kept.keys;
}

async function readKeys(pem: string): Promise<Keys | null> {
  if (pem === "") return null;
  try {
    // The base64 between a PEM's two marker lines. One pasted with its line breaks written out as
    // "\n" reads the same.
    const der = atob(pem.replace(/-----[A-Z ]+-----|\\n|\s/g, ""));
    const own = await crypto.subtle.importKey(
      "pkcs8",
      Uint8Array.from(der, (char) => char.charCodeAt(0)),
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign"],
    );
    const { x = "", y = "" } = (await crypto.subtle.exportKey("jwk", own)) as JsonWebKey;
    return { own, shown: base64url(Uint8Array.from([4, ...bytes(x), ...bytes(y)])) };
  } catch {
    // Never any part of it.
    console.error("VAPID_KEY is no P-256 key in PKCS#8. Browsers are sent no notifications.");
    return null;
  }
}

/**
 * The public half of the key this relay signs browsers' notifications with, while it sends them;
 * null without the owner's key, or with one that cannot be read.
 */
export async function webKey(env: WebPushEnv): Promise<string | null> {
  return env.APNS ? ((await keysOf(env))?.shown ?? null) : null;
}

/**
 * Whether `to` is an address at one of the browsers' push services, written as a browser writes
 * it: https on its own port, nobody signed in, no fragment. Any other address is refused, so a
 * computer cannot have this relay ask anything of anybody else. The computer checks the same
 * (`endpoint_ok`), from the same list.
 */
function isAddress(to: string): boolean {
  if (to.length > ADDRESS_CHARS || to.includes("#") || !URL.canParse(to)) return false;
  const url = new URL(to);
  return (
    url.href === to &&
    url.protocol === "https:" &&
    url.port === "" &&
    url.username === "" &&
    url.password === "" &&
    // An exact name, or `*.` and a name under it.
    SERVICES.some(({ host }) =>
      host.startsWith("*.")
        ? url.hostname.length >= host.length && url.hostname.endsWith(host.slice(1))
        : url.hostname === host,
    )
  );
}

/** A `w` frame's notification, or null when any part of it is not one this relay sends. */
export function webPushOf(body: unknown): WebPush | null {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const { id, to, b, ttl, urgency, topic } = body as Record<string, unknown>;
  if (typeof id !== "string" || id.length > ID_CHARS) return null;
  if (typeof to !== "string" || !isAddress(to)) return null;
  if (typeof b !== "string" || !SEALED.test(b)) return null;
  if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < 0 || ttl > TTL_MAX_SECONDS)
    return null;
  if (urgency !== "normal" && urgency !== "high") return null;
  // A part the computer leaves out may also come as null.
  if (topic === undefined || topic === null) return { id, to, b, ttl, urgency };
  return typeof topic === "string" && TOPIC.test(topic) ? { id, to, b, ttl, urgency, topic } : null;
}

/** Why a push service refused, when it says so in a word (`{"reason": ...}`, as Apple does). */
async function reasonIn(response: Response): Promise<string | undefined> {
  try {
    const { reason } = (await response.json()) as { reason?: unknown };
    return typeof reason === "string" && /^[A-Za-z]{1,64}$/.test(reason) ? reason : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Gives `push` to its push service and says how it went. 404 and 410 say that the address reaches
 * nobody any more: the computer forgets it.
 */
export async function sendToBrowser(push: WebPush, env: WebPushEnv): Promise<Pushed> {
  const shown = await webKey(env);
  if (shown === null || !env.APNS) return { ok: false, reason: "off", drop: false };
  const jwt = await env.APNS.get(env.APNS.idFromName("vapid")).vapid(new URL(push.to).origin);
  const response = await fetch(push.to, {
    method: "POST",
    headers: {
      Authorization: `vapid t=${jwt}, k=${shown}`,
      "Content-Encoding": "aes128gcm",
      "Content-Type": "application/octet-stream",
      TTL: String(push.ttl),
      Urgency: push.urgency,
      ...(push.topic === undefined ? {} : { Topic: push.topic }),
    },
    body: bytes(push.b),
    // No push service redirects; the address and the token go nowhere else.
    redirect: "manual",
    signal: AbortSignal.timeout(WAIT_MS),
  });
  const reason = response.ok ? undefined : await reasonIn(response);
  // What was not read is let go, so the connection is free again.
  if (!response.bodyUsed) await response.body?.cancel();
  return {
    ok: response.ok,
    status: response.status,
    ...(reason === undefined ? {} : { reason }),
    drop: response.status === 404 || response.status === 410,
  };
}

/** A token as it is kept: for one push service, until `exp` (seconds), signed with `key`. */
interface Token {
  readonly jwt: string;
  readonly exp: number;
  readonly key: string;
}

/**
 * The tokens browsers' push services are shown: one for each (`aud`), for the whole relay, kept in
 * the storage of the one object that makes them. A token for each computer or each notification
 * would be far more than Apple wants to see.
 */
export class Tokens {
  readonly #storage: DurableObjectStorage;
  readonly #env: WebPushEnv;
  /** Tokens being made: every ask meanwhile waits for the same one. */
  readonly #making = new Map<string, Promise<string>>();

  constructor(storage: DurableObjectStorage, env: WebPushEnv) {
    this.#storage = storage;
    this.#env = env;
  }

  /** The token to show the push service at `origin`. */
  token(origin: string): Promise<string> {
    const making = this.#making.get(origin);
    if (making) return making;
    const made = this.#current(origin).finally(() => this.#making.delete(origin));
    this.#making.set(origin, made);
    return made;
  }

  async #current(origin: string): Promise<string> {
    const keys = await keysOf(this.#env);
    if (!keys) throw new Error("no key to sign with");
    const now = Math.floor(Date.now() / 1000);
    const token = await this.#storage.get<Token>(TOKEN_KEY + origin);
    if (token?.key === keys.shown && token.exp - now > TOKEN_LEFT_SECONDS) return token.jwt;
    const exp = now + TOKEN_SECONDS;
    const jwt = await signed(keys.own, { aud: origin, exp, sub: this.#env.APP_ORIGIN });
    await this.#storage.put(TOKEN_KEY + origin, { jwt, exp, key: keys.shown } satisfies Token);
    await this.#forgetOldest();
    return jwt;
  }

  /** Keeps the tokens that last longest, at most `MAX_TOKENS`. */
  async #forgetOldest() {
    const tokens = [...(await this.#storage.list<Token>({ prefix: TOKEN_KEY }))];
    if (tokens.length <= MAX_TOKENS) return;
    tokens.sort(([, a], [, b]) => b.exp - a.exp);
    await this.#storage.delete(tokens.slice(MAX_TOKENS).map(([name]) => name));
  }
}

/**
 * `claims` as an ES256 JWT. WebCrypto's ECDSA signature is already r and s side by side, as a JWT
 * has it.
 */
async function signed(key: CryptoKey, claims: Record<string, unknown>): Promise<string> {
  const text = new TextEncoder();
  const part = (value: unknown) => base64url(text.encode(JSON.stringify(value)));
  const input = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  const signature = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    text.encode(input),
  );
  return `${input}.${base64url(new Uint8Array(signature))}`;
}
