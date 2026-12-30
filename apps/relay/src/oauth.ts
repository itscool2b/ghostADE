/**
 * Signing a bot in (docs/remote-sessions.md, "Signing a bot in"): the addresses a bot is given, what
 * they say about themselves, the page its person sees and the keys it gets. A small OAuth server of
 * our own, because the one who decides is not here: every sign-in is approved on the person's own
 * computer, in Ghost, and this Worker only carries the question there and the answer back.
 *
 * - `/mcp/<code>` is the address of a card that is open in Ghost, and of the link made through it.
 *   It says which computer is meant and grants nothing. Each is an issuer of its own, so a bot that
 *   says nothing more than where it came from still reaches the right computer.
 * - `/mcp` is everybody's. There the page asks which computer is meant.
 *
 * What a bot is told about itself or an address is the same for every well-formed one: nothing is
 * looked up before somebody asks for something, so an address says nothing to whoever guesses it.
 *
 * Held to by `tests/oauth.test.mjs`. Nothing here is ever logged, because everything here is a key,
 * a code or an address.
 */
import LETTERS from "../../../packages/ui/src/fonts/timeless-sans/timeless-sans-latin.woff2";
import {
  type Client,
  clientOf,
  isProven,
  MAX_REDIRECT,
  type Place,
  placeOf,
  register,
  upTo,
} from "./clients";
import {
  BOT_ID,
  bytesOf,
  HEADERS,
  HOST_ID,
  json,
  network,
  notFound,
  PREFIX,
  randomId,
  SECRET,
  sha256,
} from "./common";
import { isAccess, isRefresh, type Keys } from "./grants";
import type { Env } from "./index";
import { plansOn, verifyStatement } from "./plan";
import {
  type Begin,
  CODE,
  INTERVAL_SECONDS,
  returnTo,
  type SignIn,
  type Target,
  type Why,
} from "./signin";
import { type Asker, draw, FACE, type Page, type View } from "./signin-page";

/** The one thing a sign-in is for. */
const SCOPE = "ghost";
const DEVICE_GRANT = "urn:ietf:params:oauth:grant-type:device_code";
/** The largest body of a sign-in's own requests. What a bot calls has its own limit (`Room`). */
const BODY_BYTES = 16 * 1024;
/** The most a page's address may say after its question mark. */
const MAX_QUERY = 12 * 1024;
/** Our own addresses, past and present: never asked for a program's document. */
const OURS = ["onghost.dev", "o7.codes", "auracode.si"];
/** Characters of a code, for drawing one (`CODE`). */
const LETTERS_OF_CODES = "23456789abcdefghjkmnpqrstuvwxyz";
/** The site, as it is asked about an account. */
const ACCOUNT_API = "/api/account/v1/";
/** Its answer to a right code for an address that has no account. */
const NO_ACCOUNT = 403;

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers":
    "Authorization, Content-Type, Accept, Mcp-Protocol-Version, Mcp-Session-Id, Mcp-Method, Mcp-Name, Last-Event-Id",
  // A bot in a browser has to read where to sign in.
  "Access-Control-Expose-Headers": "WWW-Authenticate",
  "Access-Control-Max-Age": "86400",
};

// ----------------------------------------------------------------------------------- addresses

/** An address of ours: a card's, or everybody's. */
interface Address {
  /** The card's code as it is kept, or "" at everybody's address. */
  readonly code: string;
  /** The address as the bot spells it: standards compare addresses letter for letter. */
  readonly path: string;
}

/** A code without what is there for the eye: its dash, its spaces and its case. */
export function codeOf(spelled: string): string | null {
  const plain = spelled.toLowerCase().replace(/[\s\u2010-\u2015\u2212-]/g, "");
  return CODE.test(plain) ? plain : null;
}

/** Which address a path is at, and what comes after it. */
function addressOf(path: string): { at: Address; word: string } | null {
  const [, first, second, ...rest] = path.split("/");
  if (first !== "mcp") return null;
  if (second !== undefined) {
    const code = codeOf(second);
    if (code !== null) return { at: { code, path: `/mcp/${second}` }, word: rest.join("/") };
    return { at: { code: "", path: "/mcp" }, word: [second, ...rest].join("/") };
  }
  return { at: { code: "", path: "/mcp" }, word: "" };
}

const WELL_KNOWN =
  /^\/\.well-known\/oauth-(protected-resource|authorization-server)(\/mcp(?:\/.*)?)$/;

/** Whether a path belongs to signing in, and not to the rest of the relay. */
export const isSignIn = (path: string) =>
  path === "/mcp" || path.startsWith("/mcp/") || path.startsWith("/.well-known/oauth-");

/** The issuer: what a bot signs in at, and what an answer says it comes from. */
const issuerOf = (env: Env, at: Address) => `${env.APP_ORIGIN}${at.path}`;

/** Whether `named` (a `resource`) is the address `at`, in any spelling of its code. */
function names(env: Env, at: Address, named: string): boolean {
  let url: URL;
  try {
    url = new URL(named);
  } catch {
    return false;
  }
  if (url.origin !== env.APP_ORIGIN || url.search !== "" || url.hash !== "") return false;
  const other = addressOf(url.pathname);
  return other !== null && other.word === "" && other.at.code === at.code;
}

/** The object behind a card's address, a question at everybody's, a bot's code or a network. */
function object(env: Env, name: string): DurableObjectStub<SignIn> {
  const all = env.SIGNINS;
  if (!all) throw new Error("signing in is off");
  return all.get(all.idFromName(name));
}

const room = (env: Env, host: string) => env.ROOMS.get(env.ROOMS.idFromName(host));

// -------------------------------------------------------------------------------------- limits

/** Whether one more request may count against `key`. Without the binding there is no limit. */
async function within(limit: RateLimit | undefined, key: string): Promise<boolean> {
  return limit === undefined || (await limit.limit({ key })).success;
}

/** Registering, asking and exchanging: a few in a minute from one network and at one address. */
async function few(env: Env, what: string, from: string, at: string): Promise<boolean> {
  return (
    (await within(env.SIGNIN_FEW, `${what} from ${from}`)) &&
    (at === "" || (await within(env.SIGNIN_FEW, `${what} at ${at}`)))
  );
}

/** Reading what is the same for everybody, drawing a page, and waiting on one. */
const many = (env: Env, from: string) => within(env.SIGNIN_MANY, `from ${from}`);

const tooMany = () =>
  json(
    429,
    { error: "slow_down", error_description: "Too many requests. Wait a minute, then try again." },
    { ...CORS, "Retry-After": "60" },
  );

// -------------------------------------------------------------------------------------- reading

/** One value of a request. Empty counts as left out, as the standard has it. */
const one = (from: URLSearchParams, name: string) => from.get(name) || null;

/** Whether any of a request's values is there twice, which no part of the standard allows. */
const twice = (from: URLSearchParams, said: readonly string[]) =>
  said.some((name) => from.getAll(name).length > 1);

/** What a form posted, or null when it is no form or a larger one than any of ours. */
async function formOf(request: Request): Promise<URLSearchParams | null> {
  const type = request.headers.get("Content-Type") ?? "";
  if (!/^application\/x-www-form-urlencoded\b/i.test(type)) return null;
  const text = await upTo(request.body, BODY_BYTES);
  return text === null ? null : new URLSearchParams(text);
}

/**
 * Whether a request comes from a page of ours, as far as a browser says. A page that tells nobody
 * where it is (ours does not, `no-referrer`) sends its forms with the origin "null"; which page it
 * was is then said by `Sec-Fetch-Site`. What a page of somebody else's could reach by getting past
 * this is a question on the person's own screen, with a number that page cannot read.
 */
function ourPage(request: Request, env: Env): boolean {
  const site = request.headers.get("Sec-Fetch-Site");
  if (site !== null && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("Origin");
  return origin === null || origin === "null" || origin === env.APP_ORIGIN;
}

/** Whether a person's browser asks, for a page. */
const forPage = (request: Request) =>
  (request.method === "GET" || request.method === "HEAD") &&
  !request.headers.has("Authorization") &&
  (request.headers.get("Accept") ?? "").includes("text/html");

// ------------------------------------------------------------------------------------ the router

/** Everything at the addresses of `isSignIn`. */
export async function signIn(request: Request, env: Env, url: URL): Promise<Response> {
  let response: Response;
  try {
    response = await answer(request, env, url);
  } catch {
    // Not said anywhere what failed: it may have a key in it.
    const page = (request.headers.get("Accept") ?? "").includes("text/html");
    response = page
      ? draw({ view: { at: "over", why: "trouble", again: false } }, 503)
      : json(
          503,
          { error: "temporarily_unavailable", error_description: "Try again in a moment." },
          { ...CORS, "Retry-After": "5" },
        );
  }
  return request.method === "HEAD" ? new Response(null, response) : response;
}

async function answer(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname;
  if (path === FACE) return letters(request);
  const from = network(request.headers.get("CF-Connecting-IP") ?? "");
  const reading = request.method === "GET" || request.method === "HEAD";
  const known = WELL_KNOWN.exec(path);
  if (known) {
    const [, what, where = ""] = known;
    const found = addressOf(where);
    if (found?.word !== "") return notFound(CORS);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (!reading) return notAllowed("GET, OPTIONS");
    if (!(await many(env, from))) return tooMany();
    return what === "protected-resource"
      ? json(200, resource(env, where, found.at), CORS)
      : json(200, server(env, found.at), CORS);
  }
  const found = addressOf(path);
  if (!found) return notFound(CORS);
  const { at, word } = found;
  // The pages a person sees. No other site may post to them, so they answer no preflight.
  if (word === "authorize" || word === "wait" || word === "device") {
    if (!reading && request.method !== "POST") return notAllowed("GET, POST");
    if (word === "authorize") return authorize(request, env, url, at, from);
    if (word === "wait") return wait(request, env, url, at, from);
    return device(request, env, at, from);
  }
  if (word === "token" || word === "register" || word === "device_authorization") {
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
    if (request.method !== "POST") return notAllowed("POST, OPTIONS");
    if (word === "token") return token(request, env, at, from);
    if (word === "register") return registers(request, env, at, from);
    return startByCode(request, env, at, from);
  }
  if (word === "") return speak(request, env, url, at, from);
  return forPage(request) ? aboutAddress(env, 404) : notFound(CORS);
}

const notAllowed = (allow: string) =>
  json(405, { error: "method_not_allowed" }, { ...CORS, Allow: allow });

/** The page for whoever opens a bot's address in a browser. */
const aboutAddress = (env: Env, status = 200) =>
  draw({ view: { at: "address", site: env.APP_ORIGIN } }, status);

/** The letters the page is set in, under a name that does not change. */
function letters(request: Request): Response {
  if (request.method !== "GET" && request.method !== "HEAD") return notAllowed("GET");
  return new Response(LETTERS, {
    headers: {
      ...HEADERS,
      "Content-Type": "font/woff2",
      "Cache-Control": "public, max-age=604800",
      "Cross-Origin-Resource-Policy": "same-origin",
    },
  });
}

// ------------------------------------------------------------------------------ what is said of it

/** What is at the address (RFC 9728). `spelled` is the address as it was asked for. */
const resource = (env: Env, spelled: string, at: Address) => ({
  resource: `${env.APP_ORIGIN}${spelled}`,
  authorization_servers: [issuerOf(env, at)],
  bearer_methods_supported: ["header"],
  scopes_supported: [SCOPE],
  resource_name: "Ghost",
});

/** How a bot signs in there (RFC 8414). */
function server(env: Env, at: Address) {
  const issuer = issuerOf(env, at);
  return {
    issuer,
    authorization_endpoint: `${issuer}/authorize`,
    token_endpoint: `${issuer}/token`,
    registration_endpoint: `${issuer}/register`,
    device_authorization_endpoint: `${issuer}/device_authorization`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token", DEVICE_GRANT],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
  };
}

// ----------------------------------------------------------------------------------- a bot's calls

/** Says where to sign in (RFC 6750, RFC 9728). `wrong`: a key came, and it is none or over. */
function challenge(env: Env, spelled: string, wrong: boolean): Response {
  const metadata = `${env.APP_ORIGIN}/.well-known/oauth-protected-resource${spelled}`;
  const said = wrong
    ? ['error="invalid_token"', 'error_description="This key is wrong, or its sign-in has ended."']
    : [];
  return json(
    401,
    wrong
      ? {
          error: "invalid_token",
          error_description:
            "This key is wrong, or its sign-in has ended. Sign in again at the same address.",
        }
      : {
          error: "unauthorized",
          error_description:
            "Sign in first. An MCP client does that by itself (OAuth), and its person approves it in Ghost.",
        },
    {
      ...CORS,
      "WWW-Authenticate": `Bearer ${[...said, `resource_metadata="${metadata}"`, `scope="${SCOPE}"`].join(", ")}`,
    },
  );
}

/** A request at the address itself: a bot's, with its key, or a person's who opened it. */
async function speak(
  request: Request,
  env: Env,
  url: URL,
  at: Address,
  from: string,
): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (url.searchParams.has("access_token"))
    return refuse(
      "invalid_request",
      "A key goes in the Authorization header, never in an address.",
    );
  if (forPage(request)) return (await many(env, from)) ? aboutAddress(env) : tooMany();
  if (!(await within(env.SIGNIN_CALLS, `from ${from}`))) return tooMany();
  const said = request.headers.get("Authorization");
  const key = /^Bearer +([\w-]+)\.([\w-]+)\.([\w-]+) *$/i.exec(said ?? "");
  if (!key) return challenge(env, url.pathname, said !== null);
  const [, host = "", bot = "", part = ""] = key;
  if (!HOST_ID.test(host) || !BOT_ID.test(bot) || !(isAccess(part) || SECRET.test(part)))
    return challenge(env, url.pathname, true);
  if (!(await within(env.SIGNIN_CALLS, `by ${bot}`))) return tooMany();
  // The computer's room knows its links and their keys. This path is the room's alone: the
  // Worker's own router has no such word, so nobody outside can speak to a room this way.
  const headers = new Headers({ Authorization: `Bearer ${part}` });
  for (const name of ["Content-Type", "Mcp-Protocol-Version", "Mcp-Method", "Mcp-Name"]) {
    const value = request.headers.get(name);
    if (value !== null) headers.set(name, value);
  }
  const heard = await room(env, host).fetch(
    new Request(`https://relay${PREFIX}signed/${host}/${bot}/${at.code || "-"}`, {
      method: request.method,
      headers,
      ...(request.method === "POST" ? { body: request.body } : {}),
    }),
  );
  return heard.status === 401 ? challenge(env, url.pathname, true) : heard;
}

// ------------------------------------------------------------------------------ who asks

/** A request that cannot be served, as the standards have it said. */
const refuse = (error: string, description: string, status = 400) =>
  json(status, { error, error_description: description }, CORS);

/** Registers a program that has no document of its own (`register`). */
async function registers(request: Request, env: Env, at: Address, from: string): Promise<Response> {
  if (!(await few(env, "register", from, at.code))) return tooMany();
  const text = await upTo(request.body, BODY_BYTES);
  if (text === null) return refuse("invalid_client_metadata", "That is too long to register.", 413);
  let said: unknown;
  try {
    said = JSON.parse(text);
  } catch {
    return refuse("invalid_client_metadata", "Send a JSON object.");
  }
  const made = await register(said);
  return "error" in made ? refuse(made.error, made.description) : json(201, made.answer, CORS);
}

/** The hosts whose own documents a program can never name. */
const own = (env: Env) => [...OURS, new URL(env.APP_ORIGIN).hostname];

/**
 * The id a program gives with a form: in it, or in the header a program with a secret uses. Nothing
 * rests on that secret (`register`), so it is not looked at. Undefined when it gives two.
 */
function idIn(request: Request, form: URLSearchParams): string | null | undefined {
  const inForm = one(form, "client_id");
  const basic = /^Basic +([A-Za-z0-9+/_=-]+) *$/i.exec(request.headers.get("Authorization") ?? "");
  if (!basic) return inForm;
  const raw = bytesOf(
    (basic[1] ?? "").replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", ""),
  );
  const [spelled = ""] = (raw === null ? "" : new TextDecoder().decode(raw)).split(":");
  let id = spelled;
  try {
    id = decodeURIComponent(spelled.replaceAll("+", " "));
  } catch {
    // Not encoded, as some programs send it: taken as it is.
  }
  if (id === "") return inForm;
  return inForm === null || inForm === id ? id : undefined;
}

// ------------------------------------------------------------------------------------- the page

const OVER_STATUS: Partial<Record<Extract<View, { at: "over" }>["why"], number>> = {
  ended: 410,
  broken: 400,
  unknown: 400,
  refused: 400,
  limited: 429,
  slow: 429,
};

/** A page that says why it is over. Asking again helps unless the address is gone for good. */
function over(
  why: Extract<View, { at: "over" }>["why"],
  page: Omit<Page, "view"> & { readonly again?: boolean } = {},
): Response {
  const { again = false, ...rest } = page;
  return draw({ ...rest, view: { at: "over", why, again } }, OVER_STATUS[why] ?? 200);
}

/** What a page is asked for, once it is known to be in order. */
interface Request_ {
  readonly client: Client;
  readonly place: Place;
  readonly asker: Asker;
  readonly begin: Omit<Begin, "at">;
}

/**
 * What the bot asked for in the page's address, or the page that says what is wrong with it. An
 * error the bot has to hear about goes back to it by a link the person presses: anybody can
 * register any address, and a page of ours must not send people anywhere by itself.
 */
async function asked(env: Env, query: URLSearchParams, at: Address): Promise<Request_ | Response> {
  const id = one(query, "client_id");
  const redirect = one(query, "redirect_uri");
  if (id === null || redirect === null || twice(query, ["client_id", "redirect_uri"]))
    return over("broken");
  const place = redirect.length > MAX_REDIRECT ? null : placeOf(redirect);
  const client = place === null ? null : await clientOf(id, own(env));
  if (place === null || client === null || !(await client.names(redirect, place)))
    return over("unknown");
  const asker: Asker = { name: client.name, site: place.site };
  const state = one(query, "state");
  const challenge = one(query, "code_challenge");
  const wrong = twice(query, ["response_type", "state", "code_challenge", "code_challenge_method"])
    ? "invalid_request"
    : one(query, "response_type") !== "code"
      ? "unsupported_response_type"
      : challenge === null ||
          !SECRET.test(challenge) ||
          // Left out, it means "plain", which this does not take.
          one(query, "code_challenge_method") !== "S256"
        ? "invalid_request"
        : query.getAll("resource").some((named) => named !== "" && !names(env, at, named))
          ? "invalid_target"
          : null;
  if (wrong !== null)
    return draw(
      {
        view: {
          at: "over",
          why: "refused",
          again: false,
          to: returnTo(redirect, {
            error: wrong,
            ...(state === null ? {} : { state }),
            iss: issuerOf(env, at),
          }),
        },
        asker,
      },
      400,
    );
  return {
    client,
    place,
    asker,
    begin: {
      device: false,
      name: client.name,
      site: place.site,
      proven: isProven(client, place),
      client: await sha256(id),
      resource: at.code,
      redirect,
      ...(state === null ? {} : { state }),
      challenge: challenge ?? "",
    },
  };
}

/**
 * The page a bot sends its person to. Opening it draws it and does nothing else: whoever looks a
 * link up asks nobody anything. Its form, sent by its script or by the person, asks.
 */
async function authorize(
  request: Request,
  env: Env,
  url: URL,
  at: Address,
  from: string,
): Promise<Response> {
  const query = url.searchParams;
  const action = `${at.path}/authorize${url.search}`;
  if (url.search.length > MAX_QUERY) return over("broken");
  if (request.method !== "POST") {
    if (!(await many(env, from))) return over("slow");
    if (one(query, "client_id") === null || one(query, "redirect_uri") === null)
      return over("broken");
    const view: View = at.code === "" ? { at: "code", account: byAccount(env) } : { at: "start" };
    return draw({ view, action });
  }
  if (!ourPage(request, env)) return over("broken");
  if (!(await few(env, "ask", from, at.code))) return over("slow", { action, again: true });
  const form = await formOf(request);
  if (form === null) return over("broken");
  const ready = await asked(env, query, at);
  if (ready instanceof Response) return ready;
  const { asker, begin } = ready;
  let to: Target | undefined;
  let kept: Record<string, string> = {};
  let name = `c:${at.code}`;
  if (at.code === "") {
    const chosen = await whichGhost(env, form, from, await sha256(`ghost sign-in ${action}`));
    if ("view" in chosen) return draw({ view: chosen.view, asker, action, hidden: chosen.kept });
    to = chosen.to;
    kept = chosen.kept;
    name = `g:${randomId(16)}`;
  }
  const got = await object(env, name).ask({ ...begin, at: name }, to);
  if ("why" in got)
    return over(got.why, { asker, action, hidden: kept, again: mayAgain(got.why, at) });
  return draw({
    view: { at: "asked", number: got.number },
    asker,
    action: `${at.path}/wait${url.search}`,
    hidden: { ...kept, page: got.page, ...(at.code === "" ? { at: name.slice(2) } : {}) },
  });
}

/** Whether asking again from the same page can help. */
const mayAgain = (why: Why, at: Address) =>
  why !== "limited" && (why !== "ended" || at.code === "");

/**
 * How a question stands, for the page that asked it: words for its script, and a page for its form,
 * which is also what a browser without scripts sends. Only the page's own secret is answered.
 */
async function wait(
  request: Request,
  env: Env,
  url: URL,
  at: Address,
  from: string,
): Promise<Response> {
  const back = `${at.path}/authorize${url.search}`;
  // Opened by its address, or gone back to: the sign-in is where it began.
  if (request.method !== "POST")
    return new Response(null, { status: 303, headers: { ...HEADERS, Location: back } });
  const forScript = !(request.headers.get("Accept") ?? "").includes("text/html");
  const no = (why: "broken" | "slow", status: number) =>
    forScript ? json(status, { error: why }) : over(why);
  if (!ourPage(request, env)) return no("broken", 403);
  if (!(await many(env, from))) return no("slow", 429);
  const form = await formOf(request);
  const page = form?.get("page") ?? "";
  const where = form?.get("at") ?? "";
  // At everybody's address the page says which question is its own: one asked by a page, or a
  // bot's code that was typed.
  const typed = codeOf(where);
  const name =
    at.code !== ""
      ? `c:${at.code}`
      : typed !== null
        ? `u:${typed}`
        : HOST_ID.test(where)
          ? `g:${where}`
          : null;
  if (form === null || name === null || !SECRET.test(page)) return no("broken", 400);
  const heard = await object(env, name).wait(
    page,
    issuerOf(env, at),
    forScript ? one(form, "seen") : null,
  );
  if (forScript) return json(200, heard?.now ?? { stands: "over", why: "ended" });
  // What "Ask again" says once more: how the person named their computer.
  const kept = Object.fromEntries(
    ["bot", "card", "account"].flatMap((field) => {
      const value = one(form, field);
      return value === null ? [] : [[field, value]];
    }),
  );
  const action = typed === null || at.code !== "" ? back : "/mcp/device";
  if (heard === null) return over("ended", { action, hidden: kept, again: at.code === "" });
  const { now, ...asker } = heard;
  switch (now.stands) {
    case "asking":
    case "asked":
      return draw({
        view: { at: "asked", number: now.stands === "asked" ? now.number : null },
        asker,
        action: `${at.path}/wait${url.search}`,
        hidden: { ...kept, page, ...(at.code === "" ? { at: where } : {}) },
      });
    case "approved":
    case "refused":
      return draw({ view: { at: now.stands, to: now.to } });
    case "over":
      return over(now.why, { asker, action, hidden: kept, again: mayAgain(now.why, at) });
  }
}

// ---------------------------------------------------------------------- which computer is meant

/** Whether a person may say which computers by their account: only where the site is at hand. */
const byAccount = (env: Env) => env.SITE !== undefined && plansOn(env);

type Chosen =
  | { readonly to: Target; readonly kept: Record<string, string> }
  | { readonly view: View; readonly kept: Record<string, string> };

/** The text for a network that typed too many wrong codes. */
const rests = (seconds: number) =>
  `Too many wrong codes. Wait ${seconds > 90 ? `${Math.ceil(seconds / 60)} minutes` : "a minute"}, then try again.`;

/**
 * Which computers a person means at everybody's address, from what they typed: the code a card
 * shows, or their account's address and the code it was mailed. Else the page that asks. What it
 * says never tells whose computer a code belongs to, or whether anybody has an account.
 *
 * `about` names the one request an account's word is good for.
 */
async function whichGhost(
  env: Env,
  form: URLSearchParams,
  from: string,
  about: string,
): Promise<Chosen> {
  const account = byAccount(env);
  const none = {};
  const typed = one(form, "card");
  if (typed !== null) {
    const again = (wrong: string): Chosen => ({ view: { at: "code", account, wrong }, kept: none });
    const tries = object(env, `w:${from}`);
    const rest = await tries.resting();
    if (rest > 0) return again(rests(rest));
    // The whole address is understood too: it is what the card gives to copy.
    const code = codeOf(typed.trim().replace(/^.*\/mcp\//i, ""));
    if (code === null) return again("A code has eight letters and numbers, like k7m2-9qd4.");
    const host = await object(env, `c:${code}`).holder();
    if (host === null) {
      const more = await tries.wrong();
      return again(
        more > 0 ? rests(more) : "No Ghost shows this code now. Check it, or make a new one there.",
      );
    }
    return { to: { hosts: [host], code }, kept: { card: code } };
  }
  if (!account) return { view: { at: "code", account }, kept: none };
  const word = one(form, "account");
  const email = one(form, "email");
  const mailed = one(form, "mailed");
  if (word !== null) {
    const aid = await verifyStatement(env, word, about);
    // Its ten minutes are over: from the beginning.
    if (aid === null) return { view: { at: "email" }, kept: none };
    return { to: await computersOf(env, aid), kept: { account: word } };
  }
  if (email === null)
    return {
      view: one(form, "by") === "account" ? { at: "email" } : { at: "code", account },
      kept: none,
    };
  if (mailed === null) {
    const sent = await askSite(env, "start", { email, for: "bot" }, from);
    return sent.wrong === undefined
      ? { view: { at: "mailed", email }, kept: { email } }
      : { view: { at: "email", wrong: sent.wrong }, kept: none };
  }
  const who = await askSite(env, "who", { email, code: mailed, for: about }, from);
  if (who.wrong !== undefined)
    return who.status === NO_ACCOUNT
      ? { view: { at: "email", wrong: who.wrong }, kept: none }
      : { view: { at: "mailed", email, wrong: who.wrong }, kept: { email } };
  const aid =
    typeof who.said.who === "string" ? await verifyStatement(env, who.said.who, about) : null;
  if (aid === null) throw new Error("the site answered with nothing that can be read");
  return { to: await computersOf(env, aid), kept: { account: String(who.said.who) } };
}

/** The computers of an account. Which of them are on is for their rooms to say. */
async function computersOf(env: Env, aid: string): Promise<Target> {
  if (!env.ACCOUNTS) throw new Error("accounts are off");
  const hosts = await env.ACCOUNTS.get(env.ACCOUNTS.idFromName(aid)).hosts();
  return { hosts, code: null, account: aid };
}

/** Asks the site about an account, for a person on a page here: what it said, or its refusal. */
async function askSite(
  env: Env,
  action: "start" | "who",
  body: Record<string, string>,
  from: string,
): Promise<{
  readonly said: Record<string, unknown>;
  readonly status: number;
  readonly wrong?: string;
}> {
  if (!env.SITE) throw new Error("the site is not at hand");
  const response = await env.SITE.fetch(
    new Request(`${env.APP_ORIGIN}${ACCOUNT_API}${action}`, {
      method: "POST",
      // The site counts what one address asks for, whoever carries it there. It reads the second
      // name when the platform keeps the first to itself.
      headers: {
        "Content-Type": "application/json",
        "CF-Connecting-IP": from,
        "Ghost-From": from,
      },
      body: JSON.stringify(body),
    }),
  );
  const said = (await response.json()) as Record<string, unknown>;
  const { status } = response;
  if (response.ok) return { said, status };
  // Its own refusals are sentences for a person. Anything else is trouble.
  if (status < 500 && status !== 404 && typeof said.error === "string")
    return { said, status, wrong: said.error };
  throw new Error("the site did not answer");
}

// ------------------------------------------------------------------- a bot without a browser

/** A code as it is read and typed. */
const spelledOut = (code: string) => `${code.slice(0, 4)}-${code.slice(4)}`.toUpperCase();

/** A code drawn at random, every one as likely as the next. */
function drawCode(): string {
  let code = "";
  while (code.length < 8)
    // 248 is the last whole multiple of 31 a byte holds.
    for (const byte of crypto.getRandomValues(new Uint8Array(16)))
      if (byte < 248 && code.length < 8) code += LETTERS_OF_CODES[byte % 31];
  return code;
}

/**
 * A bot that has no browser to open asks for a code to show its person (RFC 8628). At a card's
 * address the computer is known, so it is asked at once and the code is the number the person
 * compares. At everybody's address the person types the code on a page first.
 */
async function startByCode(
  request: Request,
  env: Env,
  at: Address,
  from: string,
): Promise<Response> {
  if (!(await few(env, "ask", from, at.code))) return tooMany();
  const form = await formOf(request);
  if (form === null || twice(form, ["client_id", "scope"]))
    return refuse("invalid_request", "Send a form that names your client_id once.");
  const id = idIn(request, form);
  if (id === undefined || id === null) return refuse("invalid_request", "Name your client_id.");
  const client = await clientOf(id, own(env));
  if (client === null)
    return refuse("invalid_client", "Register first, then use that client_id.", 401);
  if (form.getAll("resource").some((named) => named !== "" && !names(env, at, named)))
    return refuse("invalid_target", "Name the address you were given.");
  const begin: Omit<Begin, "at"> = {
    device: true,
    name: client.name,
    site: "",
    // Its answer goes to whoever asks for it with the code, so nothing says that it is the
    // program it names.
    proven: false,
    client: await sha256(id),
    resource: at.code,
  };
  if (at.code !== "") {
    const name = `c:${at.code}`;
    const begun = await object(env, name).begin({ ...begin, at: name });
    if (begun === null || "why" in begun) return cannotAsk(begun?.why ?? "ended");
    return json(
      200,
      {
        device_code: begun.device,
        user_code: begun.number ?? "",
        verification_uri: `${issuerOf(env, at)}/device`,
        expires_in: 120,
        interval: INTERVAL_SECONDS,
      },
      CORS,
    );
  }
  for (let turn = 0; turn < 8; turn += 1) {
    const code = drawCode();
    const name = `u:${code}`;
    const begun = await object(env, name).begin({ ...begin, at: name });
    // Another bot has this one just now.
    if (begun === null || "why" in begun) continue;
    return json(
      200,
      {
        device_code: `${code}.${begun.device}`,
        user_code: spelledOut(code),
        verification_uri: `${issuerOf(env, at)}/device`,
        expires_in: 600,
        interval: INTERVAL_SECONDS,
      },
      CORS,
    );
  }
  throw new Error("no code is free");
}

/** Why a bot's question reaches nobody, in words it can pass on. */
function cannotAsk(why: Why): Response {
  const said: Record<Why, string> = {
    ended: "This link has ended. Your person opens Ghost and makes a new one.",
    expired: "Nobody answered in Ghost. Try again.",
    replaced: "Another question took its place. Try again.",
    away: "Ghost is not open on that computer, or remote access is off. Try again once it is.",
    old: "Ghost on that computer is too old for this. Your person updates it there.",
    busy: "Ghost is linking another bot just now. Try again in a few minutes.",
    elsewhere: "Another workspace is open in Ghost. Your person opens the one this link is of.",
    limited: "Asked too often. Try again in an hour.",
  };
  if (why === "limited")
    return json(
      429,
      { error: "slow_down", error_description: said[why] },
      { ...CORS, "Retry-After": "3600" },
    );
  return refuse(why === "ended" ? "access_denied" : "temporarily_unavailable", said[why]);
}

/** Where a bot that signs in with a code sends its person. */
async function device(request: Request, env: Env, at: Address, from: string): Promise<Response> {
  if (!(await many(env, from))) return over("slow");
  // At a card's address the computer was asked already: there is nothing to type.
  if (at.code !== "") return draw({ view: { at: "elsewhere" } });
  const action = "/mcp/device";
  if (request.method !== "POST") return draw({ view: { at: "bot" }, action });
  if (!ourPage(request, env)) return over("broken");
  if (!(await few(env, "ask", from, ""))) return over("slow", { action });
  const form = await formOf(request);
  if (form === null) return over("broken");
  const tries = object(env, `w:${from}`);
  const rest = await tries.resting();
  const wrong = (text: string) => draw({ view: { at: "bot", wrong: text }, action });
  if (rest > 0) return wrong(rests(rest));
  const code = codeOf(form.get("bot") ?? "");
  if (code === null) return wrong("A code has eight letters and numbers.");
  const bot = await object(env, `u:${code}`).waits();
  if (bot === null) {
    const more = await tries.wrong();
    return wrong(
      more > 0 ? rests(more) : "No bot shows this code now. Check it, or start again there.",
    );
  }
  const asker: Asker = { name: bot.name, site: null };
  const chosen = await whichGhost(env, form, from, await sha256(`ghost sign-in by code ${code}`));
  if ("view" in chosen)
    return draw({ view: chosen.view, asker, action, hidden: { ...chosen.kept, bot: code } });
  const page = await object(env, `u:${code}`).choose(chosen.to);
  if (page === null) return wrong("That code has ended. Start again from your bot.");
  return draw({
    view: { at: "asked", number: null },
    asker,
    action: "/mcp/wait",
    hidden: { ...chosen.kept, bot: code, at: code, page },
  });
}

// ------------------------------------------------------------------------------------- the keys

const granted = (keys: Keys) =>
  json(
    200,
    {
      access_token: keys.access,
      token_type: "Bearer",
      expires_in: keys.seconds,
      refresh_token: keys.refresh,
      scope: SCOPE,
    },
    { ...CORS, Pragma: "no-cache" },
  );

const OVER_AND_DONE = "This sign-in has ended. Sign in again at the same address.";

/** The page's code, a bot's own code or a refresh key, for the next keys (RFC 6749, RFC 8628). */
async function token(request: Request, env: Env, at: Address, from: string): Promise<Response> {
  if (!(await many(env, from))) return tooMany();
  const form = await formOf(request);
  if (
    form === null ||
    twice(form, [
      ...["grant_type", "code", "redirect_uri", "client_id", "client_secret", "code_verifier"],
      ...["refresh_token", "device_code", "scope"],
    ])
  )
    return refuse("invalid_request", "Send a form, and each of its values once.");
  const id = idIn(request, form);
  if (id === undefined) return refuse("invalid_request", "Name one client_id.");
  // Another address than this one: the keys would be good there and not here.
  const elsewhere = form.getAll("resource").some((named) => named !== "" && !names(env, at, named));
  switch (one(form, "grant_type")) {
    case "authorization_code": {
      const said = one(form, "code");
      const verifier = one(form, "code_verifier");
      if (said === null || id === null || verifier === null)
        return refuse("invalid_request", "Send code, client_id and code_verifier.");
      const [first = "", second] = said.split(".");
      // At everybody's address the code says which question it answers.
      const [name, code] =
        at.code === ""
          ? [`g:${first}`, second ?? ""]
          : [`c:${at.code}`, second === undefined ? first : ""];
      if (!SECRET.test(code) || (at.code === "" && !HOST_ID.test(first)))
        return refuse("invalid_grant", "This code is wrong. Start the sign-in again.");
      if (!(await few(env, "exchange", from, at.code || first))) return tooMany();
      const got = await object(env, name).exchange({
        code,
        client: await sha256(id),
        redirect: one(form, "redirect_uri"),
        verifier,
        // Compared there, so that a wrong try spends the code.
        resource: elsewhere ? "?" : null,
      });
      if ("keys" in got) return granted(got.keys);
      return refuse(
        got.error,
        got.error === "invalid_target"
          ? "Name the address you signed in at."
          : "This code is wrong, used or older than a minute. Start the sign-in again.",
      );
    }
    case "refresh_token": {
      const [host = "", bot = "", part = "", ...more] = (one(form, "refresh_token") ?? "").split(
        ".",
      );
      if (!HOST_ID.test(host) || !BOT_ID.test(bot) || !isRefresh(part) || more.length > 0)
        return refuse("invalid_grant", OVER_AND_DONE);
      if (elsewhere) return refuse("invalid_target", "Name the address you signed in at.");
      if (!(await within(env.SIGNIN_FEW, `refresh of ${bot}`))) return tooMany();
      const got = await room(env, host).refresh({
        bot,
        part,
        // A program that leaves its name out is let through: the key says who it is.
        ...(id === null ? {} : { client: await sha256(id) }),
        resource: at.code,
      });
      return "keys" in got ? granted(got.keys) : refuse("invalid_grant", OVER_AND_DONE);
    }
    case DEVICE_GRANT: {
      const said = one(form, "device_code");
      if (said === null || id === null)
        return refuse("invalid_request", "Send device_code and client_id.");
      if (elsewhere) return refuse("invalid_target", "Name the address you were given.");
      const [first = "", second] = said.split(".");
      const [name, code] =
        at.code === ""
          ? [`u:${first}`, second ?? ""]
          : [`c:${at.code}`, second === undefined ? first : ""];
      if (!SECRET.test(code) || (at.code === "" && !CODE.test(first)))
        return refuse("invalid_grant", "This code is wrong. Start the sign-in again.");
      const got = await object(env, name).poll(code, await sha256(id));
      if ("keys" in got) return granted(got.keys);
      const words: Record<typeof got.error, string> = {
        authorization_pending: "Your person has not approved it in Ghost yet.",
        slow_down: `Ask every ${INTERVAL_SECONDS} seconds.`,
        access_denied: "Your person refused it in Ghost.",
        expired_token: "Nobody approved it in time. Start the sign-in again.",
        invalid_grant: "This code is wrong or used. Start the sign-in again.",
      };
      return refuse(got.error, words[got.error]);
    }
    case null:
      return refuse("invalid_request", "Name a grant_type.");
    default:
      return refuse(
        "unsupported_grant_type",
        "This takes authorization_code, refresh_token and device_code.",
      );
  }
}
