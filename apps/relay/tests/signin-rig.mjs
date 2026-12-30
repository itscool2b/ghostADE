// What the tests of signing in play against the relay: a computer with Ghost on it, a bot, a person's
// browser and the website. Everything a bot or a browser does goes over HTTP, as it would.
import assert from "node:assert/strict";
import {
  createCipheriv,
  createHash,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
} from "node:crypto";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { built } from "./built.mjs";

export const ORIGIN = "https://ghost.test";
export const id = (bytes) => randomBytes(bytes).toString("base64url");
export const hash = (text) => createHash("sha256").update(text).digest("base64url");
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
/**
 * How long anything here is waited for before it counts as lost. Every write of the relay waits for
 * the disk, which a computer that builds something at the same time keeps busy for half a minute.
 */
const LOST_MS = 90_000;

/** A computer's id is the start of a hash of its key. */
const idOf = (key) =>
  createHash("sha256")
    .update("auracode remote v1 host id")
    .update(Buffer.from(key, "base64url"))
    .digest()
    .subarray(0, 16)
    .toString("base64url");
/** How an entitlement names a computer (`roomTag` in src/plan.ts). */
export const tagOf = (host) => hash(`ghost plan v1 room ${host}`).slice(0, 22);

const LETTERS = "23456789abcdefghjkmnpqrstuvwxyz";
/** A card's code, as a computer draws one. */
export const drawCode = () =>
  [...randomBytes(8)].map((byte) => LETTERS[byte % LETTERS.length]).join("");
/** A code as it is written: with its dash. */
export const dashed = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;

// ------------------------------------------------------------------------------------ the website

const site = generateKeyPairSync("ed25519");
const KEY_ID = "k1";
const publicKey = site.publicKey.export({ format: "jwk" }).x;
const seconds = () => Math.floor(Date.now() / 1000);

/** Something the website signs: `<kind>.<payload>.<signature>`. */
export function signed(kind, claims) {
  const payload = Buffer.from(
    JSON.stringify({ env: "test", kid: KEY_ID, iat: seconds(), ...claims }),
  ).toString("base64url");
  const text = `${kind}.${payload}`;
  return `${text}.${sign(null, Buffer.from(text), site.privateKey).toString("base64url")}`;
}

/** A computer's entitlement in an account. */
export const entitlement = (host, aid, claims = {}) =>
  signed("v1", {
    aid,
    rid: tagOf(host),
    plan: "free",
    limit: 25,
    ver: 1,
    exp: seconds() + 3600,
    ...claims,
  });

/**
 * The website as the relay asks it (`apps/web-worker/src/web_account.rs`): one account, one code.
 * `asked` is every request it got.
 */
export function website({ email = "person@example.com", code = "123456", aid = id(16) } = {}) {
  /** An address that can be mailed to and has no account. */
  const nobody = "nobody@example.com";
  const asked = [];
  return {
    aid,
    email,
    code,
    nobody,
    asked,
    async fetch(request) {
      const url = new URL(request.url);
      const body = await request.json();
      asked.push({
        url: request.url,
        from: request.headers.get("CF-Connecting-IP"),
        said: request.headers.get("Ghost-From"),
        origin: request.headers.get("Origin"),
        body,
      });
      const say = (status, said) => Response.json(said, { status });
      if (url.pathname === "/api/account/v1/start")
        return body.email.includes("@")
          ? say(200, { sent: true, minutes: 10 })
          : say(400, { error: "That does not look like an email address." });
      if (url.pathname !== "/api/account/v1/who") return say(404, { error: "Not found" });
      if (body.email === nobody && body.code === code)
        return say(403, { error: "That address has no Ghost account." });
      if (body.email !== email || body.code !== code)
        return say(401, {
          error: "That code is not right, or it has run out. Ask for a new one.",
        });
      return say(200, {
        who: signed("w1", { aid, use: "bot", for: body.for, exp: seconds() + 600 }),
      });
    },
  };
}

// -------------------------------------------------------------------------------------- the relay

/** A relay bots can sign in at. `times` shortens what a test waits for (`Times`, src/grants.ts). */
export async function relayWith({
  times = {},
  bindings = {},
  options = {},
  web = null,
  outside = () => new Response("nothing here", { status: 502 }),
  accounts = web !== null,
} = {}) {
  const relay = new Miniflare(
    convertV4MiniflareOptions({
      modules: await built(),
      compatibilityDate: "2026-10-26",
      compatibilityFlags: ["global_fetch_strictly_public"],
      durableObjects: {
        ROOMS: { className: "Room", useSQLite: true },
        SIGNINS: { className: "SignIn", useSQLite: true },
        ACCOUNTS: { className: "Account", useSQLite: true },
      },
      bindings: {
        APP_ORIGIN: ORIGIN,
        ...(accounts ? { PLAN_ENV: "test", PLAN_KEYS: `${KEY_ID}:${publicKey}` } : {}),
        SIGNIN_TIMES: JSON.stringify(times),
        ...bindings,
      },
      ...(web === null ? {} : { serviceBindings: { SITE: web.fetch } }),
      outboundService: outside,
      ...options,
    }),
  );
  await relay.ready;
  return relay;
}

// ----------------------------------------------------------------------------------- the computer

/** Seals a link's token as Ghost does (`crates/ghost-remote/src/card.rs`). */
export function seal(key, token, host, bot) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", Buffer.from(key, "base64url"), nonce);
  cipher.setAAD(Buffer.from(`ghost sign-in v1 link ${host} ${bot}`));
  return Buffer.concat([nonce, cipher.update(token), cipher.final(), cipher.getAuthTag()]).toString(
    "base64url",
  );
}

/** What a secret is made into (`derive` in src/sealing.ts). */
export const derive = (secret, use) =>
  Buffer.from(hkdfSync("sha256", secret, Buffer.alloc(0), `ghost sign-in v1 ${use}`, 32)).toString(
    "base64url",
  );

/** A computer with Ghost open: its links, the card on its screen, and what it was told. */
export class Computer {
  constructor(relay, { aid = null, key = id(32) } = {}) {
    this.relay = relay;
    this.key = key;
    this.host = idOf(key);
    this.aid = aid;
    /** Its links by id: `{ token, full, read, code, away }` (`away`: of another workspace). */
    this.links = new Map();
    this.card = null;
    /** What came in `q` frames and no test took yet, and the calls of its bots. */
    this.told = [];
    this.calls = [];
    this.asked = null;
    this.waiting = [];
  }

  /** Connects, and says what a computer says first. `quiet`: a copy from before all this. */
  async connect({ quiet = false } = {}) {
    const response = await this.relay.dispatchFetch(`${ORIGIN}/api/remote/v1/host/${this.host}`, {
      headers: {
        Upgrade: "websocket",
        Authorization: `Bearer ${this.key}`,
        ...(this.aid === null ? {} : { "Ghost-Plan": entitlement(this.host, this.aid) }),
      },
    });
    assert.equal(response.status, 101);
    this.socket = response.webSocket;
    this.does = null;
    const does = new Promise((resolve) => {
      this.socket.addEventListener("message", (event) => this.#hear(event.data, resolve));
    });
    this.socket.accept();
    this.does = await within(does, "the relay did not say what it does");
    if (!quiet) await this.say();
    return this;
  }

  #hear(text, does) {
    const body = () => JSON.parse(text.slice(1));
    if (text[0] === "f") return does(body());
    if (text[0] === "s") {
      this.told.push({ slots: body() });
      for (const wake of this.waiting.splice(0)) wake();
      return;
    }
    if (text[0] === "b") {
      const call = body();
      this.calls.push(call);
      const known = this.links.get(call.bot);
      const right = known !== undefined && known.token === call.token;
      const reply = right
        ? { rid: call.rid, text: `${call.tool} done`, error: false }
        : { rid: call.rid, text: "wrong token", error: true };
      return this.socket.send(`b${JSON.stringify(reply)}`);
    }
    if (text[0] !== "q") return;
    this.told.push(body());
    for (const wake of this.waiting.splice(0)) wake();
  }

  /** The next thing it is told of one kind: `ask`, `gone`, `taken`, `used`, `ended`, `card`. */
  async hears(kind, is = () => true) {
    const deadline = Date.now() + LOST_MS;
    for (;;) {
      const at = this.told.findIndex((one) => kind in one && is(one[kind]));
      if (at >= 0) return this.told.splice(at, 1)[0][kind];
      const left = deadline - Date.now();
      assert.ok(left > 0, `the computer was not told "${kind}": ${JSON.stringify(this.told)}`);
      await Promise.race([new Promise((resolve) => this.waiting.push(resolve)), pause(left)]);
    }
  }

  /** Whether it was told something of this kind, after a moment. */
  async heard(kind, ms = 120) {
    await pause(ms);
    return this.told.some((one) => kind in one);
  }

  /** Says its links and the card on its screen, as it does at every change. */
  declare() {
    const links = [...this.links];
    const marks = ({ full, read }) => (read ? { read: true } : full ? { full: true } : {});
    const here = links.filter(([, link]) => !link.away);
    this.socket.send(
      `l${JSON.stringify(here.map(([id, link]) => ({ id, hash: hash(link.token), ...marks(link), v: 6 })))}`,
    );
    if (this.does.plan)
      this.socket.send(`s${JSON.stringify({ slots: links.map(([id]) => `b:${id}`) })}`);
    this.socket.send(
      `q${JSON.stringify({
        state: {
          links: links.map(([id, link]) => ({
            id,
            hash: hash(link.token),
            ...marks(link),
            v: 6,
            ...(link.code ? { code: link.code } : {}),
          })),
          card:
            this.card === null
              ? null
              : { code: this.card.code, ms: Math.max(1, this.card.until - Date.now()) },
          ask: this.asked,
        },
      })}`,
    );
  }

  /** Says what is so now, and waits until the relay took it in: it answers frames in turn. */
  async say() {
    this.declare();
    await this.refuse({ id: id(12), at: `c:${drawCode()}` });
  }

  /** Opens a card and waits until the relay has its code. */
  async open(ms = 600_000) {
    this.card = { code: drawCode(), until: Date.now() + ms };
    this.declare();
    const { code } = this.card;
    const card = await this.hears("card", (one) => one.code === code);
    assert.deepEqual(card, { code, ok: true });
    return code;
  }

  close() {
    this.card = null;
    return this.say();
  }

  /** The question on its screen. */
  async question() {
    const ask = await this.hears("ask");
    this.asked = ask.id;
    return ask;
  }

  /** The person approves: a link is made, or `renews` made new, and its token sent back sealed. */
  async approve(ask, { full = false, read = false, renews = null, taken = true } = {}) {
    const bot = renews ?? id(8);
    const token = id(32);
    // The link keeps the address its bot signed in at, when that is a card's own.
    const code = ask.at.startsWith("c:") ? ask.code : null;
    this.links.set(bot, { ...this.links.get(bot), token, full, read, code });
    if (this.card !== null) this.card = null;
    this.asked = null;
    this.declare();
    this.socket.send(
      `q${JSON.stringify({ answer: { ask: ask.id, at: ask.at, ok: true, bot, sealed: seal(ask.key, token, this.host, bot) } })}`,
    );
    if (taken)
      assert.deepEqual(await this.hears("taken", (one) => one.ask === ask.id), {
        ask: ask.id,
        ok: true,
      });
    return { bot, token };
  }

  async refuse(ask, why = undefined) {
    if (this.asked === ask.id) this.asked = null;
    this.socket.send(
      `q${JSON.stringify({ answer: { ask: ask.id, at: ask.at, ok: false, ...(why ? { why } : {}) } })}`,
    );
    return this.hears("taken", (one) => one.ask === ask.id);
  }

  /** The computer sleeps, or its lid is closed. */
  async sleep() {
    const closed = new Promise((resolve) => this.socket.addEventListener("close", resolve));
    this.socket.close(1000, "asleep");
    await within(closed, "the relay did not let the computer go");
    this.told = [];
  }
}

export function within(promise, late, ms = LOST_MS) {
  const error = new Error(late);
  let timer;
  const over = new Promise((_, reject) => {
    timer = setTimeout(() => reject(error), ms);
  });
  return Promise.race([promise, over]).finally(() => clearTimeout(timer));
}

// ------------------------------------------------------------------------------------- the browser

const plain = (text) =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replaceAll("&amp;", "&");

/** A page as a person's browser has it: its words, its form, and where its link goes. */
export async function pageOf(response, url) {
  const html = await response.text();
  const forms = [
    ...html.matchAll(/<form method="post" action="([^"]*)"([^>]*)>(.*?)<\/form>/gs),
  ].map(([, action, more, inside]) => ({
    action: new URL(plain(action), url).href,
    waits: more.includes("data-wait"),
    starts: more.includes("data-start"),
    fields: Object.fromEntries(
      [...inside.matchAll(/<input type="hidden" name="([^"]*)" value="([^"]*)">/g)].map(
        ([, name, value]) => [name, plain(value)],
      ),
    ),
    button: inside,
  }));
  const body = html.slice(html.indexOf("<main>"), html.indexOf("</main>"));
  return {
    url,
    status: response.status,
    headers: response.headers,
    html,
    forms,
    form: forms[0],
    title: plain(/<title>(.*?)<\/title>/.exec(html)?.[1] ?? ""),
    heading: plain(/<h1[^>]*>(.*?)<\/h1>/.exec(html)?.[1] ?? ""),
    words: plain(body.replace(/<svg.*?<\/svg>/s, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " "),
    number: /<p class="number" data-number>(\d+)<\/p>/.exec(html)?.[1] ?? null,
    link: plain(/<a class="act" href="([^"]*)"/.exec(html)?.[1] ?? "") || null,
  };
}

/** A person's browser at one address of the Internet. */
export class Browser {
  constructor(relay, { from = "203.0.113.7" } = {}) {
    this.relay = relay;
    this.from = from;
  }

  async open(url, headers = {}) {
    const response = await this.relay.dispatchFetch(url, {
      redirect: "manual",
      headers: { Accept: "text/html", "CF-Connecting-IP": this.from, ...headers },
    });
    return pageOf(response, url);
  }

  /** Sends a page's form, as its button does, with what the person typed. */
  async press(page, typed = {}, { form = page.form, headers = {} } = {}) {
    assert.ok(form, `no form to press on: ${page.words}`);
    const response = await this.relay.dispatchFetch(form.action, {
      method: "POST",
      redirect: "manual",
      headers: {
        Accept: "text/html",
        "Content-Type": "application/x-www-form-urlencoded",
        // What a browser says of a form on a page that tells nobody where it is.
        Origin: "null",
        "Sec-Fetch-Site": "same-origin",
        "CF-Connecting-IP": this.from,
        ...headers,
      },
      body: new URLSearchParams({ ...form.fields, ...typed }).toString(),
    });
    return pageOf(response, form.action);
  }

  /** Asks how a page's question stands, as its script does. */
  async listen(page, seen = "", headers = {}) {
    const response = await this.relay.dispatchFetch(page.form.action, {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/x-www-form-urlencoded",
        Origin: ORIGIN,
        "Sec-Fetch-Site": "same-origin",
        "CF-Connecting-IP": this.from,
        ...headers,
      },
      body: new URLSearchParams({ ...page.form.fields, seen }).toString(),
    });
    return { status: response.status, ...(await response.json()) };
  }
}

// ----------------------------------------------------------------------------------------- the bot

/** A bot that was given an address, as an MCP client goes about it. */
export class Bot {
  constructor(
    relay,
    address,
    { name = "Kiwi", redirect = "https://kiwi.example/callback", from = "198.51.100.4" } = {},
  ) {
    this.relay = relay;
    this.address = address;
    this.name = name;
    this.redirect = redirect;
    this.from = from;
    this.verifier = id(32);
    this.state = id(9);
    this.key = null;
  }

  fetch(url, init = {}) {
    return this.relay.dispatchFetch(url, {
      redirect: "manual",
      ...init,
      headers: { "CF-Connecting-IP": this.from, ...init.headers },
    });
  }

  /** One message at the address it was given. */
  say(method, params = {}, key = this.key) {
    return this.fetch(this.address, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(key === null ? {} : { Authorization: `Bearer ${key}` }),
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    });
  }

  /** Calls a tool, and its text. */
  async call(tool = "chats", key = this.key) {
    const response = await this.say("tools/call", { name: tool, arguments: {} }, key);
    if (response.status !== 200) return { status: response.status, body: await response.json() };
    const { result, error } = await response.json();
    return { status: 200, text: result?.content[0].text, isError: result?.isError, error };
  }

  /** Reads where to sign in, from the 401 on. */
  async discover() {
    const refused = await this.say("initialize", {}, null);
    assert.equal(refused.status, 401);
    const where = /resource_metadata="([^"]+)"/.exec(refused.headers.get("WWW-Authenticate"))[1];
    this.resource = await (await this.fetch(where)).json();
    assert.equal(this.resource.resource, this.address);
    const issuer = new URL(this.resource.authorization_servers[0]);
    this.server = await (
      await this.fetch(`${issuer.origin}/.well-known/oauth-authorization-server${issuer.pathname}`)
    ).json();
    assert.equal(this.server.issuer, issuer.href);
    return this;
  }

  async register(more = {}) {
    const response = await this.fetch(this.server.registration_endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        client_name: this.name,
        redirect_uris: [this.redirect],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
        ...more,
      }),
    });
    assert.equal(response.status, 201, await response.clone().text());
    this.registration = await response.json();
    this.client = this.registration.client_id;
    return this;
  }

  /** The address it opens in the person's browser. `over` replaces values; null leaves one out. */
  page(over = {}) {
    const url = new URL(this.server.authorization_endpoint);
    const query = {
      response_type: "code",
      client_id: this.client,
      redirect_uri: this.redirect,
      state: this.state,
      code_challenge: hash(this.verifier),
      code_challenge_method: "S256",
      resource: this.address,
      ...over,
    };
    for (const [name, value] of Object.entries(query))
      if (value !== null) url.searchParams.append(name, value);
    return url.href;
  }

  /** A form at the token endpoint: the status and what it said. */
  async token(form, headers = {}, at = this.server.token_endpoint) {
    const response = await this.fetch(at, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(
        Object.entries(form).filter(([, value]) => value !== null),
      ).toString(),
    });
    return { status: response.status, headers: response.headers, ...(await response.json()) };
  }

  /** Exchanges the code the page came back with, and keeps the keys. */
  async exchange(code, over = {}) {
    const said = await this.token({
      grant_type: "authorization_code",
      code,
      client_id: this.client,
      redirect_uri: this.redirect,
      code_verifier: this.verifier,
      resource: this.address,
      ...over,
    });
    if (said.status === 200) this.keep(said);
    return said;
  }

  /** The next keys for a refresh key, its own when none is given. It keeps them only when told. */
  refresh(key = this.refreshKey, over = {}) {
    return this.token({
      grant_type: "refresh_token",
      refresh_token: key,
      client_id: this.client,
      resource: this.address,
      ...over,
    });
  }

  keep(said) {
    this.key = said.access_token;
    this.refreshKey = said.refresh_token;
    return said;
  }

  /** What the page came back with, checked as a careful bot does. */
  back(to) {
    const url = new URL(to);
    assert.equal(to.split("?")[0], this.redirect.split("?")[0]);
    assert.equal(url.searchParams.get("state"), this.state);
    assert.equal(url.searchParams.get("iss"), this.server.issuer);
    return Object.fromEntries(url.searchParams);
  }
}

/** A computer with a card open, and a bot that was given its address and said who it is. */
export async function atCard(relay, computer, options = {}) {
  const code = await computer.open();
  const bot = new Bot(relay, `${ORIGIN}/mcp/${dashed(code)}`, options);
  await bot.discover();
  await bot.register();
  return { bot, code, browser: new Browser(relay) };
}

/** The page it opens, once it has asked: the page that waits, and the question in Ghost. */
export async function askedBy(bot, browser, computer, over = {}) {
  const page = await browser.press(await browser.open(bot.page(over)));
  assert.equal(page.heading, "Open Ghost and approve", page.words);
  const ask = await computer.question();
  assert.equal(page.number, ask.number);
  return { page, ask };
}

/** Goes back to the bot once Ghost approved, and takes the bot's keys. */
export async function finish(bot, browser, page) {
  const now = await browser.listen(page, "asked");
  assert.equal(now.stands, "approved", JSON.stringify(now));
  const got = await bot.exchange(bot.back(now.to).code);
  assert.equal(got.status, 200, JSON.stringify(got));
  return got;
}

/** The whole walk at a card's address: a bot that signed in, and its link. */
export async function linked(relay, computer, options = {}) {
  const { bot, code, browser } = await atCard(relay, computer, options);
  const { page, ask } = await askedBy(bot, browser, computer);
  const link = await computer.approve(ask, options);
  await finish(bot, browser, page);
  return { bot, browser, code, link, ask, page };
}
