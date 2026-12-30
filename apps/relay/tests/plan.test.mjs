// Plans in the Workers runtime: entitlements, an account's places, and what waits without one.
// Real Durable Objects and sockets, no network. The website that signs entitlements is played
// here with a key made for the run.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";

const ORIGIN = "https://auracode.test";
const BASE = `${ORIGIN}/api/remote/v1`;
const id = (bytes) => randomBytes(bytes).toString("base64url");
const idOf = (key) =>
  createHash("sha256")
    .update("auracode remote v1 host id")
    .update(Buffer.from(key, "base64url"))
    .digest()
    .subarray(0, 16)
    .toString("base64url");
const hash = (text) => createHash("sha256").update(text).digest("base64url");
/** How an entitlement names a computer (`roomTag` in src/plan.ts). */
const tagOf = (hostId) =>
  createHash("sha256").update(`ghost plan v1 room ${hostId}`).digest("base64url").slice(0, 22);

/** The website's signing key for this run, and one the relay was never told about. */
const site = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");
const publicKey = (pair) => pair.publicKey.export({ format: "jwk" }).x;
const KEY_ID = "k1";
const now = () => Math.floor(Date.now() / 1000);

/** An entitlement as the website signs one: `v1.<payload>.<signature>`. */
function entitlement(hostId, claims = {}, signer = site) {
  const payload = Buffer.from(
    JSON.stringify({
      env: "test",
      kid: KEY_ID,
      aid: "account-0000000000000001",
      rid: tagOf(hostId),
      plan: "free",
      limit: 2,
      ver: 1,
      iat: now(),
      exp: now() + 3600,
      ...claims,
    }),
  ).toString("base64url");
  const signature = sign(null, Buffer.from(`v1.${payload}`), signer.privateKey).toString(
    "base64url",
  );
  return `v1.${payload}.${signature}`;
}

/** The relay as it is built. With `entry`, a module of the test's own goes in front of it. */
async function built(entry) {
  return [
    ...(entry ? [{ type: "ESModule", path: "entry.js", contents: entry }] : []),
    {
      type: "ESModule",
      path: "index.js",
      contents: await readFile(
        fileURLToPath(new URL("../build/index.js", import.meta.url)),
        "utf8",
      ),
    },
  ];
}

/**
 * In front of the built relay: a test puts records where the relay keeps its own, asks an account
 * with a time of its choosing, sees what was asked of whom and what a room was sent `last`, and
 * makes an account fail (`down`) or hold back the answers it has decided on (`holds`: which of a
 * computer's, by number). `asks` uses it. What it counts is stored, since an object nobody talks
 * to for a while is put away.
 */
const HANDS = `
import relay, { Account as BuiltAccount, Apns, Room as BuiltRoom } from "./index.js";
export { Apns };
export class Room extends BuiltRoom {
  #last = null;
  async put(values) { await this.ctx.storage.put(values); }
  async forget() { await this.alarm(); }
  async seen() {
    const told = (await this.ctx.storage.get("told")) ?? 0;
    return { id: this.ctx.id.toString(), told, last: this.#last };
  }
  async webSocketMessage(socket, message) {
    this.#last = message;
    await super.webSocketMessage(socket, message);
  }
  async lost() {
    await this.ctx.storage.put("told", ((await this.ctx.storage.get("told")) ?? 0) + 1);
    await super.lost();
  }
}
export class Account extends BuiltAccount {
  async put(values) { await this.ctx.storage.put(values); }
  async seen() {
    const { storage } = this.ctx;
    return {
      asked: (await storage.get("asked")) ?? {},
      decided: (await storage.get("decided")) ?? {},
      rooms: (await storage.get("rooms")) ?? {},
    };
  }
  async #count(what, rid) {
    const all = (await this.ctx.storage.get(what)) ?? {};
    await this.ctx.storage.put(what, { ...all, [rid]: (all[rid] ?? 0) + 1 });
    return (all[rid] ?? 0) + 1;
  }
  async claim(input) {
    const nth = await this.#count("asked", input.rid);
    if (await this.ctx.storage.get("down")) throw new Error("not now");
    const answer = await super.claim(input);
    await this.#count("decided", input.rid);
    while (((await this.ctx.storage.get("holds")) ?? {})[input.rid]?.includes(nth))
      await scheduler.wait(10);
    return answer;
  }
}
export default {
  async fetch(request, env, ctx) {
    const [, test, binding, name, method] = new URL(request.url).pathname.split("/");
    if (test !== "test") return relay.fetch(request, env, ctx);
    const stub = env[binding].get(env[binding].idFromName(name));
    return Response.json((await stub[method](await request.json())) ?? null);
  },
};`;
/** In front of the built relay: its accounts are there, and none of them answers. */
const NO_ANSWER = `
import { DurableObject } from "cloudflare:workers";
export { default, Apns, Room } from "./index.js";
export class Account extends DurableObject {
  async claim() { throw new Error("not now"); }
  async release() { throw new Error("not now"); }
}`;

/** In front of the built relay: every account fails the first time it is asked, then answers. */
const SECOND_TRY = `
import { Account as BuiltAccount } from "./index.js";
export { default, Apns, Room } from "./index.js";
export class Account extends BuiltAccount {
  async claim(input) {
    if (!this.woken) { this.woken = true; throw new Error("not now"); }
    return super.claim(input);
  }
}`;

/**
 * A relay that counts computers: it has the website's public key. Its objects are kept in memory
 * unless `options` name a folder: the relay answers once what it stores is safe, and on a busy
 * computer the disk alone may take longer over that than a test waits.
 */
async function relayWith(bindings = {}, options = {}, entry = undefined) {
  const relay = new Miniflare(
    convertV4MiniflareOptions({
      unsafeEphemeralDurableObjects: options.resourcePersistencePath === undefined,
      ...options,
      modules: await built(entry),
      compatibilityDate: "2026-10-26",
      durableObjects: {
        ROOMS: { className: "Room", useSQLite: true },
        APNS: { className: "Apns", useSQLite: true },
        ACCOUNTS: { className: "Account", useSQLite: true },
      },
      bindings: {
        APP_ORIGIN: ORIGIN,
        APNS_TOPIC: "dev.onghost.mobile",
        APNS_KEY_ID: "",
        APNS_TEAM_ID: "",
        PLAN_ENV: "test",
        PLAN_KEYS: `${KEY_ID}:${publicKey(site)}`,
        ...bindings,
      },
    }),
  );
  await relay.ready;
  return relay;
}

let runtime;
/** The same relay once an account is required of every computer. */
let required;
/** The same relay with the test's hands in it. */
let hands;
/** One whose rooms go by no answer of their account's at all: they ask before everything. */
let asking;

before(async () => {
  runtime = await relayWith();
  required = await relayWith({ ENFORCE_FROM: "2020-01-01" });
  hands = await relayWith({}, {}, HANDS);
  asking = await relayWith({ PLAN_ANSWER_MS: "0" }, {}, HANDS);
});

after(async () => {
  for (const relay of [runtime, required, hands, asking]) await relay?.dispose();
});

/** Has one of a relay's objects do something through `HANDS`: what it answers. */
async function asks(relay, binding, name, method, input = null) {
  const response = await relay.dispatchFetch(`${ORIGIN}/test/${binding}/${name}/${method}`, {
    method: "POST",
    body: JSON.stringify(input),
  });
  return response.json();
}

/** Tries again until something another object does by itself has happened. */
async function until(holds) {
  const from = Date.now();
  while (!(await holds())) {
    assert.ok(Date.now() - from < 60_000, "it did not happen within 60s");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

/** A socket with its messages queued, so a test reads them in order. */
function reader(socket) {
  const queue = [];
  const waiting = [];
  const push = (item) => {
    const next = waiting.shift();
    if (next) next(item);
    else queue.push(item);
  };
  socket.addEventListener("message", (event) => push({ data: event.data }));
  socket.addEventListener("close", (event) => {
    push({ closed: { code: event.code } });
    try {
      socket.close(event.code, "closing");
    } catch {
      // Already closed from this side.
    }
  });
  socket.accept();
  const next = () => {
    const late = new Error("no message within 60s");
    return new Promise((resolve, reject) => {
      const item = queue.shift();
      if (item) return resolve(item);
      // Only so that a test that fails ends: a busy computer may need seconds for its disk.
      const timer = setTimeout(() => reject(late), 60_000);
      waiting.push((value) => {
        clearTimeout(timer);
        resolve(value);
      });
    });
  };
  return {
    send: (text) => socket.send(text),
    close: (code = 1000) => socket.close(code, "done"),
    async message() {
      const item = await next();
      assert.ok("data" in item, `socket closed (${item.closed?.code}) instead of a message`);
      return item.data;
    },
    /** The next message that starts with `kind`. */
    async frame(kind) {
      for (;;) {
        const text = await this.message();
        if (text.startsWith(kind)) return text;
      }
    },
    /** The same, as parsed JSON after the letter. */
    async said(kind) {
      return JSON.parse((await this.frame(kind)).slice(kind.length));
    },
    /** What came up to the relay's word that the computer holds no place. */
    async upToRefusal() {
      const heard = [];
      for (;;) {
        const text = await this.message();
        if (text.startsWith("s") && JSON.parse(text.slice(1)).here === false) return heard;
        heard.push(text);
      }
    },
    async closing() {
      for (;;) {
        const item = await next();
        if (item.closed) return item.closed.code;
      }
    },
    async quiet(ms = 150) {
      await new Promise((resolve) => setTimeout(resolve, ms));
      assert.deepEqual(queue, [], "unexpected messages");
    },
  };
}

const upgrade = (path, headers, on) =>
  on.dispatchFetch(`${BASE}/${path}`, { headers: { Upgrade: "websocket", ...headers } });

/** A computer's socket, with the entitlement it shows when it has one. Its `f` is read here. */
async function host(hostId, key, plan, on = runtime) {
  const response = await upgrade(
    `host/${hostId}`,
    { Authorization: `Bearer ${key}`, ...(plan ? { "Ghost-Plan": plan } : {}) },
    on,
  );
  assert.equal(response.status, 101);
  const desk = reader(response.webSocket);
  assert.equal(await desk.message(), 'f{"plan":1}');
  return desk;
}

/** A browser's socket and the id the computer knows it by. */
async function browser(hostId, desk, on = runtime) {
  const response = await upgrade(`client/${hostId}`, { Origin: ORIGIN }, on);
  assert.equal(response.status, 101);
  const page = reader(response.webSocket);
  assert.equal(await page.message(), "h1");
  let opened = await desk.message();
  // A room that asked its account by itself says how that went.
  while (opened.startsWith("s")) opened = await desk.message();
  assert.match(opened, /^o[A-Za-z0-9_-]{16}$/);
  return { page, cid: opened.slice(1) };
}

const call = (hostId, link, body, on = runtime) =>
  on.dispatchFetch(`${BASE}/mcp/${hostId}/${link.id}.${link.token}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
const toolCall = (name = "list_chats") => ({
  jsonrpc: "2.0",
  id: 7,
  method: "tools/call",
  params: { name, arguments: {} },
});
const link = () => ({ id: id(8), token: id(32) });
const links = (...all) =>
  `l${JSON.stringify(all.map((one) => ({ id: one.id, hash: hash(one.token), full: false, v: 1, hook: one.hook === true })))}`;
const slots = (list, free, was) =>
  `s${JSON.stringify({ slots: list, ...(free ? { free } : {}), ...(was ? { was } : {}) })}`;
/** A socket the relay ended for its plan says why, then that it is over. */
async function ended(page, why) {
  assert.equal(await page.message(), `n${why}`);
  assert.equal(await page.message(), "x");
}
/** A new computer: its key and its id. */
const computer = () => {
  const key = id(32);
  return { key, hostId: idOf(key) };
};
const account = () => `account-${id(12)}`;
/** A computer of the account `aid` that connected and listed what it has: its socket, its answer. */
async function joins({ key, hostId }, aid, list, claims = {}, on = runtime) {
  const desk = await host(hostId, key, entitlement(hostId, { aid, ...claims }), on);
  desk.send(slots(list));
  return { desk, claim: await desk.said("s") };
}
/** What a computer is answered when it sends its list again. */
async function lists(desk, list) {
  desk.send(slots(list));
  return desk.said("s");
}
/** A bot's call that reaches the computer and is answered there. */
async function served(hostId, desk, bot, on = runtime) {
  const answer = call(hostId, bot, toolCall(), on);
  const asked = await desk.said("b");
  assert.equal(asked.bot, bot.id);
  assert.equal(asked.tool, "list_chats");
  desk.send(`b${JSON.stringify({ rid: asked.rid, text: "No chats.", error: false })}`);
  const { result } = await (await answer).json();
  assert.equal(result.isError, false);
  assert.equal(result.content[0].text, "No chats.");
}
/** A bot's call the relay answers itself, as an error: what it says. */
async function told(hostId, bot, on = runtime) {
  const { result } = await (await call(hostId, bot, toolCall(), on)).json();
  assert.equal(result.isError, true);
  return result.content[0].text;
}
/** What a service sends an automation. */
const fires = (hostId, hook, on = runtime) =>
  on.dispatchFetch(`${BASE}/hook/${hostId}/${hook.id}.${hook.token}`, {
    method: "POST",
    body: "{}",
  });
/** A phone the computer accepted as `slot`: it gets what the computer seals for it. */
async function phone(hostId, desk, slot, on = runtime) {
  const opened = await browser(hostId, desk, on);
  desk.send(`a${opened.cid} ${slot}`);
  await carries(desk, opened);
  return opened;
}
/** What the computer seals still arrives on a phone's socket. */
async function carries(desk, { page, cid }) {
  desk.send(`m${cid} sealed`);
  assert.equal(await page.message(), "msealed");
}
/** A phone the relay turns away, whatever the computer accepted it as. */
async function turnedAway(hostId, desk, named, why = "paused", on = runtime) {
  const { page, cid } = await browser(hostId, desk, on);
  desk.send(`a${cid}${named}`);
  await ended(page, why);
  assert.equal(await desk.frame("c"), `c${cid}`, named);
}

test("health says whether computers are counted, and whether an account is required", async () => {
  const counted = await (await runtime.dispatchFetch(`${BASE}/health`)).json();
  assert.equal(counted.plans, true);
  assert.equal(counted.enforcing, false);
  const needed = await (await required.dispatchFetch(`${BASE}/health`)).json();
  assert.equal(needed.plans, true);
  assert.equal(needed.enforcing, true);
});

test("a computer that shows no entitlement is served as before, until one is required", async () => {
  const { key, hostId } = computer();
  const desk = await host(hostId, key);
  // Its browsers are accepted as they always were, with no slot named.
  const { page, cid } = await browser(hostId, desk);
  desk.send(`a${cid}`);
  desk.send(`m${cid} sealed`);
  assert.equal(await page.message(), "msealed");
  // Its bot links are served.
  const bot = link();
  desk.send(links(bot));
  await desk.quiet(100);
  await served(hostId, desk, bot);
  // It has nothing to claim with.
  desk.send(slots(["d:one"]));
  assert.deepEqual(await desk.said("s"), { error: "no_entitlement" });
});

test("an entitlement that does not check out counts for nothing", async () => {
  const { key, hostId } = computer();
  const other = computer();
  const refused = {
    "signed by a key the relay was never given": entitlement(hostId, {}, stranger),
    "made for another deployment": entitlement(hostId, { env: "production" }),
    "under a key id the relay does not know": entitlement(hostId, { kid: "k9" }),
    "made for another computer": entitlement(other.hostId),
    "past its end by more than the grace": entitlement(hostId, { exp: now() - 73 * 3600 }),
    "with a limit that is no count": entitlement(hostId, { limit: -1 }),
    "with a limit that is not whole": entitlement(hostId, { limit: 2.5 }),
    "with no account": entitlement(hostId, { aid: "" }),
    "changed after it was signed": entitlement(hostId).replace(/\.[^.]+$/, `.${id(64)}`),
    "not a token": "v1.e30",
    empty: "",
  };
  for (const [why, plan] of Object.entries(refused)) {
    // Where an account is required, the computer is turned away before any room wakes.
    const turned = await upgrade(
      `host/${hostId}`,
      { Authorization: `Bearer ${key}`, ...(plan ? { "Ghost-Plan": plan } : {}) },
      required,
    );
    // The status is the answer here: its body says "account_required", which the app reads.
    assert.equal(turned.status, 426, why);
  }
  // Where none is required yet it connects, uncounted, and a bad one sent later changes nothing.
  const desk = await host(hostId, key, refused["made for another deployment"]);
  desk.send(slots(["d:one"]));
  assert.deepEqual(await desk.said("s"), { error: "no_entitlement" });
  desk.send(`e${refused["signed by a key the relay was never given"]}`);
  assert.deepEqual(await desk.said("s"), { error: "entitlement" });
  // One a little past its end still counts: the website may be down, and the person paid.
  const late = await upgrade(
    `host/${hostId}`,
    { Authorization: `Bearer ${key}`, "Ghost-Plan": entitlement(hostId, { exp: now() - 3600 }) },
    required,
  );
  assert.equal(late.status, 101);
  reader(late.webSocket).close();
  // The wrong key for the id is still the first refusal, whatever entitlement comes with it.
  const taken = await upgrade(
    `host/${hostId}`,
    { Authorization: `Bearer ${id(32)}`, "Ghost-Plan": entitlement(hostId) },
    required,
  );
  assert.equal(taken.status, 401);
});

test("a connection is a computer: two are served with all their phones and bots, a third is not", async () => {
  const aid = account();
  /** More phones, bots and automations on one computer than a plan ever has room for computers. */
  const plenty = () => {
    const bots = Array.from({ length: 10 }, link);
    const hooks = Array.from({ length: 3 }, () => ({ ...link(), hook: true }));
    const phones = Array.from({ length: 10 }, (_, at) => `d:phone-${at}`);
    const list = [...phones, "p:next", ...[...bots, ...hooks].map((one) => `b:${one.id}`)];
    return { ...computer(), bots, hooks, phones, list };
  };
  const [home, work, spare] = [plenty(), plenty(), plenty()];
  for (const [at, one] of [home, work].entries()) {
    const { desk, claim } = await joins(one, aid, one.list);
    one.desk = desk;
    assert.equal(claim.plan, "free");
    assert.equal(claim.limit, 2);
    assert.equal(claim.here, true);
    assert.equal(claim.computers, at + 1);
    assert.deepEqual(claim.allowed, one.list);
    assert.deepEqual(claim.over, []);
    desk.send(links(...one.bots, ...one.hooks));
    // Every phone is accepted, all of them open at once, and every bot's call gets through.
    one.open = [];
    for (const slot of one.phones) one.open.push(await phone(one.hostId, desk, slot));
    await phone(one.hostId, desk, "p:next");
    for (const bot of one.bots) await served(one.hostId, desk, bot);
    for (const hook of one.hooks) {
      const fired = fires(one.hostId, hook);
      const asked = await desk.said("b");
      assert.equal(asked.tool, "trigger");
      desk.send(`b${JSON.stringify({ rid: asked.rid, text: "Started.", error: false })}`);
      assert.equal((await fired).status, 202);
    }
  }

  // The third computer of the account finds no place, whatever it has.
  const { desk, claim } = await joins(spare, aid, spare.list);
  desk.send(links(...spare.bots, ...spare.hooks));
  assert.equal(claim.here, false);
  assert.equal(claim.limit, 2);
  assert.equal(claim.computers, 2);
  assert.deepEqual(claim.allowed, []);
  assert.deepEqual(claim.over, spare.list);
  assert.deepEqual(
    claim.others.map(({ rid }) => rid),
    [tagOf(home.hostId), tagOf(work.hostId)],
  );
  await turnedAway(spare.hostId, desk, " d:phone-0");
  await turnedAway(spare.hostId, desk, " p:next");
  // Its bots still hear what they are linked to, and are told why nothing is done.
  const [bot] = spare.bots;
  const hello = await call(spare.hostId, bot, { jsonrpc: "2.0", id: 1, method: "initialize" });
  assert.equal(hello.status, 200);
  assert.equal((await hello.json()).result.serverInfo.name, "ghost");
  const tools = await call(spare.hostId, bot, { jsonrpc: "2.0", id: 2, method: "tools/list" });
  assert.ok((await tools.json()).result.tools.length > 0);
  assert.equal(
    await told(spare.hostId, bot),
    "Nothing was done: this link is paused. Its computer's Ghost plan has room for 2 computers at once, and this one is over that. Tell your person: in Ghost, under Settings, Remote access, they can sign out on another computer, or get Ghost Plus.",
  );
  // An automation starts nothing: 409, with why. None of it reached the computer.
  const fired = await fires(spare.hostId, spare.hooks[0]);
  assert.equal(fired.status, 409);
  assert.match((await fired.json()).text, /this link is paused/);
  await desk.quiet();

  // The two that hold a place noticed nothing.
  for (const one of [home, work]) {
    for (const opened of one.open) await carries(one.desk, opened);
    await served(one.hostId, one.desk, one.bots[9]);
  }
});

test("what is added to a computer costs no place, its own or another's", async () => {
  const aid = account();
  const [home, work, spare] = [computer(), computer(), computer()];
  const one = await joins(home, aid, ["d:phone"]);
  const two = await joins(work, aid, ["d:tablet"]);
  assert.equal(two.claim.computers, 2);
  const open = await phone(home.hostId, one.desk, "d:phone");
  // Another phone, a bot and a pairing link: the same place, and all of it is served.
  const list = ["d:phone", "d:second", "b:helper-0001", "p:waiting"];
  const more = await lists(one.desk, list);
  assert.deepEqual([more.here, more.computers, more.allowed], [true, 2, list]);
  await phone(home.hostId, one.desk, "d:second");
  await carries(one.desk, open);
  // The other computer kept its own, though it claims after them.
  assert.equal((await lists(two.desk, ["d:tablet"])).here, true);
  // And one that is over stays over, however little it has.
  const three = await joins(spare, aid, ["d:other"]);
  assert.equal(three.claim.here, false);
  assert.equal((await lists(one.desk, ["d:phone"])).here, true);
});

test("a copy of Ghost from before computers were counted can go on pairing", async () => {
  // It reads four things of the answer: plan, limit, used and over. It pairs and links nothing
  // more once used has reached the limit, and shows whatever is in over as paused.
  const list = Array.from({ length: 30 }, (_, at) => `d:phone-${at}`);
  for (const [limit, computers] of [
    [25, 1],
    [2, 2],
    [2, 1],
    [1, 1],
  ]) {
    const aid = account();
    for (let at = 1; at <= computers; at += 1) {
      const { claim } = await joins(computer(), aid, list, { limit });
      assert.equal(claim.limit, limit);
      assert.ok(claim.used < claim.limit, `${claim.used} of ${limit}, computer ${at}`);
      assert.deepEqual(claim.over, []);
    }
  }
  // Over the limit it hears that everything is in use, and that all it has is paused.
  const aid = account();
  await joins(computer(), aid, ["d:a"], { limit: 1 });
  const { claim } = await joins(computer(), aid, ["d:b", "d:c"], { limit: 1 });
  assert.equal(claim.used, 1);
  assert.equal(claim.limit, 1);
  assert.deepEqual(claim.over, ["d:b", "d:c"]);
});

test("a browser is served only as a device its computer lists", async () => {
  const one = computer();
  const { desk } = await joins(one, account(), ["d:phone", "d:tablet"]);
  const kept = await phone(one.hostId, desk, "d:phone");
  const removed = await phone(one.hostId, desk, "d:tablet");
  // One the computer never listed, and no device's name at all: each ends.
  for (const named of [" d:stranger", "", " b:not-a-socket", " nonsense"])
    await turnedAway(one.hostId, desk, named);
  await carries(desk, kept);
  await carries(desk, removed);

  // A device that was removed is told so: its socket ends, on a line nobody would answer.
  desk.send(slots(["d:phone"]));
  await ended(removed.page, "paused");
  // The computer hears which socket went, and how its list fared.
  const heard = [await desk.message(), await desk.message()].sort();
  assert.equal(heard[0], `c${removed.cid}`);
  assert.deepEqual(JSON.parse(heard[1].slice(1)).allowed, ["d:phone"]);
  await carries(desk, kept);
});

test("the socket a pairing link was opened on goes with the device it becomes", async () => {
  const one = computer();
  const { hostId } = one;
  const { desk } = await joins(one, account(), ["d:phone", "p:link"]);
  const pairing = await phone(hostId, desk, "p:link");
  // Paired: the computer lists the new device in the link's place and says which link it was,
  // so the socket the link was opened on is the device's from here on.
  desk.send(slots(["d:phone", "d:new"], undefined, { "p:link": "d:new" }));
  assert.deepEqual((await desk.said("s")).allowed, ["d:phone", "d:new"]);
  await carries(desk, pairing);
  await desk.quiet(100);
  // A list that drops a link without saying what it became ends the link's socket.
  await lists(desk, ["d:phone", "d:new", "p:other"]);
  const other = await phone(hostId, desk, "p:other");
  desk.send(slots(["d:phone", "d:new"]));
  await ended(other.page, "paused");
  assert.equal(await desk.message(), `c${other.cid}`);
  await desk.said("s");
  // Only a pairing link can be said to have become a device: nothing else is carried over.
  desk.send(slots(["d:phone"], undefined, { "d:new": "d:phone" }));
  await ended(pairing.page, "paused");
  assert.equal(await desk.message(), `c${pairing.cid}`);
  await desk.said("s");
});

test("one device is served two sockets and no more", async () => {
  const { key, hostId } = computer();
  const desk = await host(hostId, key, entitlement(hostId, { aid: account() }));
  desk.send(slots(["d:phone"]));
  await desk.said("s");
  const first = await browser(hostId, desk);
  desk.send(`a${first.cid} d:phone`);
  // Opened a moment apart, so which is oldest is not in doubt.
  await new Promise((resolve) => setTimeout(resolve, 10));
  const second = await browser(hostId, desk);
  desk.send(`a${second.cid} d:phone`);
  await desk.quiet(100);
  await new Promise((resolve) => setTimeout(resolve, 10));
  // A third takes the oldest one's place, whoever holds the key.
  const third = await browser(hostId, desk);
  desk.send(`a${third.cid} d:phone`);
  await ended(first.page, "replaced");
  assert.equal(await desk.message(), `c${first.cid}`);
  desk.send(`m${second.cid} two`);
  desk.send(`m${third.cid} three`);
  assert.equal(await second.page.message(), "mtwo");
  assert.equal(await third.page.message(), "mthree");
});

test("the last place goes to one of two computers that reach for it, and each account has its own", async () => {
  const aid = account();
  const [one, two] = [computer(), computer()];
  const desks = await Promise.all(
    [one, two].map(({ hostId, key }) => host(hostId, key, entitlement(hostId, { aid, limit: 1 }))),
  );
  for (const desk of desks) desk.send(slots(["d:a"]));
  const claims = await Promise.all(desks.map((desk) => desk.said("s")));
  assert.deepEqual(claims.map((claim) => claim.here).sort(), [false, true]);
  // Another account has places of its own.
  const elsewhere = await joins(computer(), account(), ["d:x"], { limit: 1 });
  assert.equal(elsewhere.claim.here, true);
  assert.equal(elsewhere.claim.computers, 1);
  assert.deepEqual(elsewhere.claim.others, []);
});

test("a computer that is off keeps its place, and gives it back at once when it signs out", async () => {
  const aid = account();
  const [home, work] = [computer(), computer()];
  const bot = link();
  const limit = { limit: 1 };
  const first = await joins(home, aid, ["d:phone", `b:${bot.id}`], limit, required);
  assert.equal(first.claim.here, true);
  first.desk.send(links(bot));
  // Off for the night: its place is still its own.
  first.desk.close();
  await first.desk.closing();
  const second = await joins(work, aid, ["d:tablet"], limit, required);
  assert.equal(second.claim.here, false);
  const back = await joins(home, aid, ["d:phone", `b:${bot.id}`], limit, required);
  assert.equal(back.claim.here, true);
  const open = await phone(home.hostId, back.desk, "d:phone", required);
  await served(home.hostId, back.desk, bot, required);

  // Signed out there. Its phone and its bot are told, and the place is free.
  back.desk.send(`s{"leave":"signed_out"}`);
  await ended(open.page, "signed_out");
  assert.equal(await back.desk.message(), `c${open.cid}`);
  assert.deepEqual(await back.desk.said("s"), { error: "no_entitlement" });
  assert.match(
    await told(home.hostId, bot, required),
    /this computer's Ghost account is signed out/,
  );
  await turnedAway(home.hostId, back.desk, " d:phone", "signed_out", required);
  // The one that waited gets it by itself, with the entitlement it asks for twice an hour.
  second.desk.send(`e${entitlement(work.hostId, { aid, limit: 1, exp: now() + 3700 })}`);
  const taken = await second.desk.said("s");
  assert.deepEqual([taken.here, taken.computers, taken.allowed], [true, 1, ["d:tablet"]]);
  // Signed in again there, it is the one that waits.
  back.desk.send(`e${entitlement(home.hostId, { aid, limit: 1 })}`);
  assert.equal((await back.desk.said("s")).here, false);
});

test("one whose remote access is turned off gives its place back, and nothing is served on the strength of it", async () => {
  const aid = account();
  const [home, work] = [computer(), computer()];
  const [bot, hook] = [link(), { ...link(), hook: true }];
  const limit = { limit: 1 };
  const list = ["d:phone", `b:${bot.id}`, `b:${hook.id}`];
  const plan = entitlement(home.hostId, { aid, ...limit });
  const desk = await host(home.hostId, home.key, plan, required);
  assert.equal((await lists(desk, list)).here, true);
  desk.send(links(bot, hook));
  const open = await phone(home.hostId, desk, "d:phone", required);
  const other = await joins(work, aid, ["d:tablet"], limit, required);
  assert.equal(other.claim.here, false);

  // The relay ends its socket: a copy that gave its place back and stayed is not served.
  desk.send('s{"leave":"off"}');
  assert.equal(await desk.closing(), 1000);
  // Its phone is told the computer is away, as when it sleeps, and nothing of a plan.
  assert.equal(await open.page.message(), "h0");
  await open.page.quiet();
  /** What its links are told. A service that tries again gets there once it is on again. */
  const saysOff = async () => {
    const off = /remote access is turned off on this computer/;
    assert.match(await told(home.hostId, bot, required), off);
    const fired = await fires(home.hostId, hook, required);
    assert.equal(fired.status, 503);
    assert.match((await fired.json()).text, off);
  };
  await saysOff();
  await until(async () => (await lists(other.desk, ["d:tablet"])).here);

  // Back without an entitlement, it is turned away, and its links go on hearing the same.
  const bare = await upgrade(
    `host/${home.hostId}`,
    { Authorization: `Bearer ${home.key}` },
    required,
  );
  assert.equal(bare.status, 426);
  await saysOff();

  // Back with the entitlement it had, it is not served on the strength of the place it gave back
  // either, though it never sends its list.
  const back = await host(home.hostId, home.key, plan, required);
  assert.equal(await open.page.message(), "h1");
  assert.match(await told(home.hostId, bot, required), /this link is paused/);
  await ended(open.page, "paused");
  assert.equal((await fires(home.hostId, hook, required)).status, 409);
  assert.deepEqual(await back.upToRefusal(), [`o${open.cid}`, `c${open.cid}`]);
  await back.quiet();
  other.desk.send('s{"leave":"off"}');
  await other.desk.closing();
  await until(async () => (await lists(back, list)).here);
  await served(home.hostId, back, bot, required);
});

test("one that gave its place back needs an entitlement to be served, also where none is required", async () => {
  const aid = account();
  const one = computer();
  const bot = link();
  const { desk } = await joins(one, aid, ["d:phone", `b:${bot.id}`]);
  desk.send(links(bot));
  const open = await phone(one.hostId, desk, "d:phone");
  desk.send('s{"leave":"off"}');
  await desk.closing();
  assert.equal(await open.page.message(), "h0");

  // This relay lets it connect without one. Its phone that waited, its bot and a phone that tries
  // are told that nobody is signed in there, and its list gets it no place.
  const back = await host(one.hostId, one.key);
  await ended(open.page, "signed_out");
  const list = ["d:phone", "d:new", `b:${bot.id}`];
  for (let tries = 0; tries < 2; tries += 1) {
    assert.match(await told(one.hostId, bot), /this computer's Ghost account is signed out/);
    await turnedAway(one.hostId, back, " d:phone", "signed_out");
    assert.deepEqual(await lists(back, list), { error: "no_entitlement" });
  }
  // Nothing of that reached the computer.
  await back.quiet();

  // With an entitlement it is back, with all it listed meanwhile.
  back.send(`e${entitlement(one.hostId, { aid })}`);
  const claim = await back.said("s");
  assert.deepEqual([claim.here, claim.allowed], [true, list]);
  await phone(one.hostId, back, "d:new");
  await served(one.hostId, back, bot);
});

test("where no account is required, one that signs out is served as before", async () => {
  const one = computer();
  const bot = link();
  const { desk } = await joins(one, account(), ["d:phone", `b:${bot.id}`]);
  desk.send(links(bot));
  const open = await phone(one.hostId, desk, "d:phone");
  desk.send(`s{"leave":"signed_out"}`);
  assert.deepEqual(await desk.said("s"), { error: "no_entitlement" });
  await carries(desk, open);
  await served(one.hostId, desk, bot);
});

test("a computer with nothing to serve gives way to one that has something", async () => {
  const aid = account();
  const [idle, busy, late] = [computer(), computer(), computer()];
  const limit = { limit: 1 };
  // Signed in, with nothing paired yet: it counts, and it may pair.
  const first = await joins(idle, aid, [], limit);
  assert.deepEqual([first.claim.here, first.claim.computers], [true, 1]);
  // A second one with nothing to serve has no claim to that place.
  const waiting = await joins(late, aid, [], limit);
  assert.equal(waiting.claim.here, false);
  // One with a phone has.
  const second = await joins(busy, aid, ["d:phone"], limit);
  assert.deepEqual([second.claim.here, second.claim.computers], [true, 1]);
  // The first one hears of it by itself.
  assert.equal((await first.desk.said("s")).here, false);
  assert.equal((await lists(first.desk, [])).here, false);
  // Nothing paired is no reason to lose a place nobody else needs.
  second.desk.send(`s{"leave":"signed_out"}`);
  await second.desk.said("s");
  assert.equal((await lists(first.desk, [])).here, true);
});

test("a computer taken off the account gives its place back, and stops being served", async () => {
  const aid = account();
  const [old, fresh] = [computer(), computer()];
  const limit = { limit: 1 };
  const bot = link();
  const before = await joins(old, aid, ["d:phone", `b:${bot.id}`], limit);
  before.desk.send(links(bot));
  const open = await phone(old.hostId, before.desk, "d:phone");
  // The same computer after a reinstall has a new key, so a new id: its old self is in the way.
  const { desk, claim } = await joins(fresh, aid, ["d:new"], limit);
  assert.deepEqual(claim.over, ["d:new"]);
  assert.equal(claim.others[0].rid, tagOf(old.hostId));
  desk.send(slots(["d:new"], [tagOf(old.hostId)]));
  const freed = await desk.said("s");
  assert.deepEqual([freed.here, freed.allowed, freed.others], [true, ["d:new"], []]);
  // The old self still runs somewhere, and says nothing. Its phone ends all the same, it is told
  // itself, and nothing of it is served any more.
  await ended(open.page, "paused");
  assert.deepEqual(await before.desk.upToRefusal(), [`c${open.cid}`]);
  assert.match(await told(old.hostId, bot), /this link is paused/);
  await turnedAway(old.hostId, before.desk, " d:phone");
  await before.desk.quiet();

  // Only a computer of the same account can do that: another account's tag names nothing.
  const outsider = await joins(computer(), account(), ["d:x"], limit);
  outsider.desk.send(slots(["d:x"], [tagOf(fresh.hostId)]));
  await outsider.desk.said("s");
  assert.equal((await lists(desk, ["d:new"])).here, true);
});

test("a change of plan reaches every computer, and an old entitlement cannot undo it", async () => {
  const aid = account();
  const plus = { plan: "plus", limit: 25, ver: 1 };
  const free = { plan: "free", limit: 2, ver: 2 };
  const all = [computer(), computer(), computer()];
  for (const one of all) {
    const { desk, claim } = await joins(one, aid, ["d:phone"], plus);
    assert.equal(claim.here, true);
    one.desk = desk;
    one.open = await phone(one.hostId, desk, "d:phone");
    // A moment apart, so which has held its place longest is not in doubt.
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  const [first, second, third] = all;
  /** The website's next entitlement for a computer, on its open socket. */
  const shows = (one, claims) => one.desk.send(`e${entitlement(one.hostId, { aid, ...claims })}`);

  // The subscription ended: the next entitlement says 2. The first computer that shows it is
  // enough. The one that came last has no place any more, and need not say anything for that: a
  // copy that never shows a newer entitlement is no exception.
  shows(first, free);
  assert.equal((await first.desk.said("s")).here, true);
  await ended(third.open.page, "paused");
  assert.equal(await third.desk.message(), `c${third.open.cid}`);
  const heard = await third.desk.said("s");
  assert.deepEqual([heard.stale, heard.limit, heard.here], [true, 2, false]);
  assert.deepEqual(heard.over, ["d:phone"]);
  // It shows the new one too: the same, and it knows its plan by name.
  shows(third, free);
  const down = await third.desk.said("s");
  assert.deepEqual([down.plan, down.stale, down.limit, down.here], ["free", false, 2, false]);
  shows(second, free);
  assert.equal((await second.desk.said("s")).here, true);
  for (const one of [first, second]) await carries(one.desk, one.open);

  // Showing the old entitlement again, which is still within its hour, changes nothing: the
  // account has seen a newer one.
  shows(third, plus);
  const replayed = await third.desk.said("s");
  assert.deepEqual([replayed.stale, replayed.limit, replayed.here], [true, 2, false]);
  // And on a new socket.
  third.desk.close();
  await third.desk.closing();
  const back = await joins(third, aid, ["d:phone"], plus);
  assert.deepEqual([back.claim.stale, back.claim.here], [true, false]);
  // A bot is told what the account has room for now, not what the old entitlement says.
  const bot = link();
  back.desk.send(links(bot));
  await back.desk.quiet(100);
  assert.match(await told(third.hostId, bot), /has room for 2 computers at once/);
  // Upgrading again is a newer entitlement, and everything resumes.
  back.desk.send(`e${entitlement(third.hostId, { aid, ...plus, ver: 3 })}`);
  assert.equal((await back.desk.said("s")).here, true);
  await phone(third.hostId, back.desk, "d:phone");
});

test("signing in to another account moves the computer to it, with all it has", async () => {
  const [first, second] = [account(), account()];
  const one = computer();
  const bot = link();
  const list = ["d:phone", `b:${bot.id}`];
  const { desk } = await joins(one, first, list, { limit: 1 });
  desk.send(links(bot));
  const open = await phone(one.hostId, desk, "d:phone");
  // It has a place in the other account at once, and its phone never noticed.
  desk.send(`e${entitlement(one.hostId, { aid: second, limit: 1 })}`);
  const moved = await desk.said("s");
  assert.deepEqual([moved.here, moved.computers, moved.allowed], [true, 1, list]);
  await carries(desk, open);
  await served(one.hostId, desk, bot);
  // The place it held in the first account is free for that account's other computers.
  const next = await joins(computer(), first, ["d:x"], { limit: 1 });
  assert.equal(next.claim.here, true);
  // An account with no place left takes it in, and it waits there like any other.
  desk.send(`e${entitlement(one.hostId, { aid: first, limit: 1 })}`);
  await ended(open.page, "paused");
  assert.equal((await desk.said("s")).here, false);
});

test("once an account is required, a computer whose entitlement lapsed has its links paused", async () => {
  // No grace here, so an entitlement has lapsed the moment it ends.
  const strict = await relayWith({ ENFORCE_FROM: "2020-01-01", PLAN_GRACE_MS: "0" });
  try {
    const [one, gone] = [computer(), computer()];
    const { hostId } = one;
    const [bot, theirs] = [link(), link()];
    const hook = { ...link(), hook: true };
    const list = [`b:${bot.id}`, "d:phone"];
    const ends = now() + 4;
    const { desk, claim } = await joins(one, account(), list, { exp: ends }, strict);
    desk.send(links(bot));
    assert.equal(claim.allowed.length, 2);
    const open = await phone(hostId, desk, "d:phone", strict);
    // Another one is off meanwhile.
    const away = await joins(gone, account(), [`b:${theirs.id}`], { exp: ends }, strict);
    away.desk.send(links(theirs, hook));
    away.desk.close();
    await away.desk.closing();
    // Asked something meanwhile: a connection left idle for seconds is closed, and the next request
    // on it would fail.
    while (Date.now() <= ends * 1000 + 100) {
      await strict.dispatchFetch(`${BASE}/health`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    // The computer stopped asking the website for a new one: nothing of its is served, on a phone
    // that was open all along either.
    open.page.send("mhello");
    await ended(open.page, "signed_out");
    assert.equal(await desk.message(), `c${open.cid}`);
    assert.match(await told(hostId, bot, strict), /Ghost account is signed out/);
    await turnedAway(hostId, desk, " d:phone", "signed_out", strict);
    // Of the one that is off, nobody knows whether it is signed in: it is off, and that is said.
    assert.match(await told(gone.hostId, theirs, strict), /the computer is not reachable/);
    assert.equal((await fires(gone.hostId, hook, strict)).status, 503);
    // A new entitlement, and it is all back.
    desk.send(`e${entitlement(hostId, { aid: account() })}`);
    assert.equal((await desk.said("s")).allowed.length, 2);
    await served(hostId, desk, bot, strict);
  } finally {
    await strict.dispose();
  }
});

/** Runs `work` with relays that keep their storage in one folder: `again(entry)` starts one. */
async function kept(work) {
  const folder = await mkdtemp(join(tmpdir(), "ghost-relay-plan-"));
  const again = async (entry, part) => {
    const relay = await relayWith({}, { resourcePersistencePath: folder }, entry);
    try {
      return await part(relay);
    } finally {
      await relay.dispose();
    }
  };
  try {
    await work(again);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

test("a room that starts again, as after it slept, still knows whether it holds a place", async () => {
  const aid = account();
  const [home, work] = [computer(), computer()];
  const [mine, theirs] = [link(), link()];
  await kept(async (again) => {
    await again(undefined, async (relay) => {
      const limit = { limit: 1 };
      const one = await joins(home, aid, [`b:${mine.id}`], limit, relay);
      const two = await joins(work, aid, [`b:${theirs.id}`], limit, relay);
      assert.deepEqual([one.claim.here, two.claim.here], [true, false]);
      one.desk.send(links(mine));
      two.desk.send(links(theirs));
      for (const { desk } of [one, two]) {
        desk.close();
        await desk.closing();
      }
    });
    await again(undefined, async (relay) => {
      // Both computers are away. What the rooms and the account stored still decides.
      assert.match(await told(work.hostId, theirs, relay), /this link is paused/);
      assert.match(await told(home.hostId, mine, relay), /the computer is not reachable/);
      const other = await joins(computer(), aid, ["d:a"], { limit: 1 }, relay);
      assert.equal(other.claim.here, false);
      assert.equal(other.claim.others[0].rid, tagOf(home.hostId));
    });
  });
});

test("a computer that is gone keeps its place for thirty days, and those that are here come first", async () => {
  const DAY = 24 * 60 * 60 * 1000;
  /** One account, asked at times of the test's choosing. */
  const places = (limit) => {
    const name = account();
    let ver = 1;
    return {
      changes(to) {
        limit = to;
        ver += 1;
      },
      claims: (rid, at, list = ["d:phone"]) =>
        asks(hands, "ACCOUNTS", name, "claim", { rid, slots: list, limit, ver, now: at }),
    };
  };
  const one = places(1);
  assert.equal((await one.claims("old", 0)).here, true);
  // However often another computer asks, and right up to the thirtieth day.
  for (const at of [DAY, 29 * DAY, 30 * DAY]) {
    const asked = await one.claims("new", at);
    assert.deepEqual([asked.here, asked.computers], [false, 1], `day ${at / DAY}`);
    assert.deepEqual(asked.others, [{ rid: "old", at: 0 }]);
  }
  assert.equal((await one.claims("new", 30 * DAY + 1)).here, true);
  // Being here once starts the thirty days again.
  const two = places(1);
  await two.claims("old", 0);
  await two.claims("old", 20 * DAY);
  assert.equal((await two.claims("new", 49 * DAY)).here, false);
  assert.equal((await two.claims("new", 51 * DAY)).here, true);

  // The limit falls below the places held. One that is away gives way to those that are here,
  // though it has held its place longest; between those, whoever has held it longest keeps it.
  const three = places(25);
  const HOUR = DAY / 24;
  await three.claims("away", 0);
  for (const [at, rid] of ["first", "second", "third"].entries())
    await three.claims(rid, 5 * HOUR + at);
  three.changes(2);
  const later = 5 * HOUR + 10;
  assert.equal((await three.claims("third", later)).here, false);
  assert.equal((await three.claims("second", later)).here, true);
  assert.equal((await three.claims("first", later)).here, true);
  assert.equal((await three.claims("away", later)).here, false);
});

test("a room that forgets its links after thirty days gives its computer's place back", async () => {
  const aid = account();
  const [gone, next] = [computer(), computer()];
  const limit = { limit: 1 };
  const { desk } = await joins(gone, aid, ["d:phone"], limit, hands);
  const waiting = await joins(next, aid, ["d:tablet"], limit, hands);
  assert.equal(waiting.claim.here, false);
  const forgets = () => asks(hands, "ROOMS", gone.hostId, "forget");
  // Not while the computer is there.
  await forgets();
  assert.equal((await lists(waiting.desk, ["d:tablet"])).here, false);
  desk.close();
  await desk.closing();
  await forgets();
  assert.equal((await lists(waiting.desk, ["d:tablet"])).here, true);
});

test("what was granted before computers were counted is served, and counts as one computer", async () => {
  const aid = account();
  const [old, second, third] = [computer(), computer(), computer()];
  const [granted, over] = [link(), link()];
  // As the relay wrote them: three things of one computer, two of them granted.
  await asks(hands, "ACCOUNTS", aid, "put", {
    rooms: { [tagOf(old.hostId)]: { slots: ["d:phone", `b:${granted.id}`], at: Date.now() } },
    plan: { ver: 1, limit: 2 },
  });
  const shown = {
    aid,
    rid: tagOf(old.hostId),
    plan: "free",
    limit: 2,
    ver: 1,
    exp: now() + 3600,
  };
  await asks(hands, "ROOMS", old.hostId, "put", {
    host: true,
    id: old.hostId,
    bots: { [granted.id]: hash(granted.token), [over.id]: hash(over.token) },
    plan: {
      entitlement: shown,
      allowed: ["d:phone", `b:${granted.id}`],
      listed: ["d:phone", `b:${granted.id}`, `b:${over.id}`],
    },
  });
  // Its computer connects and has said nothing yet: what it lists is served, all of it. Also
  // while its account does not answer, though the record does not say when it last did.
  await asks(hands, "ACCOUNTS", aid, "put", { down: true });
  const desk = await host(old.hostId, old.key, entitlement(old.hostId, shown), hands);
  await served(old.hostId, desk, granted, hands);
  await asks(hands, "ACCOUNTS", aid, "put", { down: false });
  await served(old.hostId, desk, over, hands);
  assert.equal((await lists(desk, ["d:phone"])).computers, 1);
  // It is one computer of two, so a second one fits and a third does not.
  const two = await joins(second, aid, ["d:a"], {}, hands);
  assert.deepEqual([two.claim.here, two.claim.computers], [true, 2]);
  assert.equal((await joins(third, aid, ["d:b"], {}, hands)).claim.here, false);
  assert.equal((await lists(desk, ["d:phone"])).here, true);
});

test("an account that fails once is asked again", async () => {
  const relay = await relayWith({}, {}, SECOND_TRY);
  try {
    const one = computer();
    const { desk, claim } = await joins(one, account(), ["d:phone"], {}, relay);
    assert.deepEqual([claim.here, claim.computers], [true, 1]);
    await phone(one.hostId, desk, "d:phone", relay);
  } finally {
    await relay.dispose();
  }
});

test("while the account does not answer, a computer keeps the place it held and a new one waits", async () => {
  const aid = account();
  const [home, fresh] = [computer(), computer()];
  const [mine, theirs] = [link(), link()];
  await kept(async (again) => {
    await again(undefined, async (relay) => {
      const { desk, claim } = await joins(home, aid, ["d:phone"], {}, relay);
      assert.equal(claim.here, true);
      desk.close();
      await desk.closing();
    });
    await again(NO_ANSWER, async (relay) => {
      // It goes on as it was, with the bot linked since: nobody is cut off by our own fault.
      const list = ["d:phone", `b:${mine.id}`];
      const one = await joins(home, aid, list, {}, relay);
      assert.deepEqual([one.claim.here, one.claim.allowed], [true, list]);
      // How many computers there are is not known, and is not made up.
      assert.equal(one.claim.computers, undefined);
      assert.ok(one.claim.used < one.claim.limit);
      one.desk.send(links(mine));
      await phone(home.hostId, one.desk, "d:phone", relay);
      await served(home.hostId, one.desk, mine, relay);
      // One that never held a place cannot be given one. It is told that nothing could be checked,
      // not that the plan is full.
      const two = await joins(fresh, aid, [`b:${theirs.id}`], {}, relay);
      assert.deepEqual([two.claim.here, two.claim.computers], [false, undefined]);
      two.desk.send(links(theirs));
      await two.desk.quiet(100);
      assert.match(await told(fresh.hostId, theirs, relay), /could not check this computer's plan/);
      await turnedAway(fresh.hostId, two.desk, " d:phone", "paused", relay);
      for (const { desk } of [one, two]) {
        desk.close();
        await desk.closing();
      }
    });
    // The account answers again: the new one has its place with its next entitlement.
    await again(undefined, async (relay) => {
      const plan = entitlement(fresh.hostId, { aid, exp: now() + 3700 });
      const desk = await host(fresh.hostId, fresh.key, plan, relay);
      await served(fresh.hostId, desk, theirs, relay);
    });
  });
});

/** One computer of an account with room for one: a bot, an automation and an open phone. */
async function alone(aid, relay) {
  const one = computer();
  const [bot, hook] = [link(), { ...link(), hook: true }];
  const list = ["d:phone", `b:${bot.id}`, `b:${hook.id}`];
  const plan = entitlement(one.hostId, { aid, limit: 1 });
  const desk = await host(one.hostId, one.key, plan, relay);
  assert.equal((await lists(desk, list)).here, true);
  desk.send(links(bot, hook));
  const open = await phone(one.hostId, desk, "d:phone", relay);
  return { ...one, tag: tagOf(one.hostId), bot, hook, list, plan, desk, open };
}
/** Another computer takes the place of `one`, as when somebody takes that off the account. */
async function takes(aid, one, relay) {
  const { desk } = await joins(computer(), aid, ["d:x"], { limit: 1 }, relay);
  desk.send(slots(["d:x"], [one.tag]));
  assert.equal((await desk.said("s")).here, true);
  return desk;
}
/** How often an account was asked for the place of `one`. */
const asked = async (aid, one, relay) =>
  (await asks(relay, "ACCOUNTS", aid, "seen")).asked[one.tag] ?? 0;

test("a room that was not told that its place went asks before it serves anything more", async () => {
  // Every way something of a computer is served, from outside and from the computer.
  const uses = {
    "a bot's call": async ({ hostId, bot }) =>
      assert.match(await told(hostId, bot, asking), /this link is paused/),
    "a webhook": async ({ hostId, hook }) =>
      assert.equal((await fires(hostId, hook, asking)).status, 409),
    "what a phone says": ({ open }) => open.page.send("mhello"),
    "what the computer tells a phone": ({ desk, open }) => desk.send(`m${open.cid} sealed`),
    "a phone that is accepted": async ({ hostId, desk }) => {
      const { page, cid } = await browser(hostId, desk, asking);
      desk.send(`a${cid} d:phone`);
      await ended(page, "paused");
    },
  };
  for (const [use, happens] of Object.entries(uses)) {
    const aid = account();
    const one = await alone(aid, asking);
    await takes(aid, one, asking);
    // Here an answer stands for no time at all, so an account has nobody to tell.
    assert.equal((await asks(asking, "ROOMS", one.hostId, "seen")).told, 0, use);
    await happens(one);
    // Its open phone ends, having heard nothing more, and the computer heard nothing of it either.
    await ended(one.open.page, "paused");
    const heard = await one.desk.upToRefusal();
    assert.deepEqual(
      heard.filter((text) => /^[mb]/.test(text)),
      [],
      use,
    );
  }
});

test("while an account's answer stands, nothing that is served costs it a question", async () => {
  const aid = account();
  const one = await alone(aid, hands);
  assert.equal(await asked(aid, one, hands), 1);
  const uses = async (desk) => {
    for (let times = 0; times < 5; times += 1) {
      await served(one.hostId, desk, one.bot, hands);
      await carries(desk, one.open);
      one.open.page.send("mhello");
      assert.equal(await desk.message(), `m${one.open.cid} hello`);
    }
  };
  await uses(one.desk);
  assert.equal(await asked(aid, one, hands), 1);
  // It is asked once more when the computer connects, also with the entitlement the room knows,
  // and not once for that and once for the list.
  one.desk.close();
  await one.desk.closing();
  assert.equal(await one.open.page.message(), "h0");
  const back = await host(one.hostId, one.key, one.plan, hands);
  assert.equal(await one.open.page.message(), "h1");
  assert.equal(await back.message(), `o${one.open.cid}`);
  assert.equal((await lists(back, one.list)).here, true);
  back.send(`a${one.open.cid} d:phone`);
  await uses(back);
  assert.equal(await asked(aid, one, hands), 2);
});

test("no account is asked for a computer that is away, and none wakes a room without need", async () => {
  // Here every use asks. Bots that call a computer that is away ask nothing: it would keep a place
  // for a computer that is not there.
  const aid = account();
  const one = await alone(aid, asking);
  one.desk.close();
  await one.desk.closing();
  const before = await asked(aid, one, asking);
  for (let times = 0; times < 3; times += 1)
    assert.match(await told(one.hostId, one.bot, asking), /the computer is not reachable/);
  assert.equal(await asked(aid, one, asking), before);

  // A computer that last claimed as long ago as an answer stands asks by itself before anything
  // of it is served. One that claimed since is told that its place went.
  const MINUTE = 60 * 1000;
  const { hostId } = computer();
  const { id: room } = await asks(hands, "ROOMS", hostId, "seen");
  const name = account();
  const claims = (rid, minutes, more) =>
    asks(hands, "ACCOUNTS", name, "claim", {
      rid,
      slots: ["d:phone"],
      limit: 1,
      ver: 1,
      now: minutes * MINUTE,
      ...more,
    });
  const wasTold = async () => (await asks(hands, "ROOMS", hostId, "seen")).told;
  await claims("mine", 0, { room });
  assert.equal((await claims("other", 45, { free: ["mine"] })).here, true);
  assert.equal((await claims("mine", 100, { room, free: ["other"] })).here, true);
  assert.equal((await claims("other", 144, { free: ["mine"] })).here, true);
  await until(async () => (await wasTold()) > 0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await wasTold(), 1);
});

test("a computer that lost its place while it was away is not served when it comes back", async () => {
  const aid = account();
  const one = await alone(aid, hands);
  one.desk.close();
  await one.desk.closing();
  assert.equal(await one.open.page.message(), "h0");
  // Its place is somebody else's, and nobody could tell this room.
  const other = tagOf(computer().hostId);
  await asks(hands, "ACCOUNTS", aid, "put", {
    rooms: { [other]: { slots: [other], at: Date.now() } },
  });
  assert.match(await told(one.hostId, one.bot, hands), /the computer is not reachable/);
  // It is back with the very entitlement it had, and never sends its list. Its phone, which
  // waited, is not served on its first word, and neither is its bot.
  const back = await host(one.hostId, one.key, one.plan, hands);
  assert.equal(await one.open.page.message(), "h1");
  one.open.page.send("mhello");
  await ended(one.open.page, "paused");
  assert.match(await told(one.hostId, one.bot, hands), /this link is paused/);
  // What the phone said never got to the computer.
  assert.deepEqual(await back.upToRefusal(), [`o${one.open.cid}`, `c${one.open.cid}`]);
  await turnedAway(one.hostId, back, " d:phone", "paused", hands);
  // The same goes for one that shows no entitlement, where that is allowed: the room knows it as
  // a computer of the account.
  const second = account();
  const bare = await alone(second, hands);
  bare.desk.close();
  await bare.desk.closing();
  await asks(hands, "ACCOUNTS", second, "put", {
    rooms: { [other]: { slots: [other], at: Date.now() } },
  });
  await host(bare.hostId, bare.key, undefined, hands);
  assert.match(await told(bare.hostId, bare.bot, hands), /this link is paused/);

  // Told while it is away, a room serves nothing either, and its links hear that it is away.
  const gone = await alone(account(), hands);
  gone.desk.close();
  await gone.desk.closing();
  await asks(hands, "ROOMS", gone.hostId, "lost");
  assert.match(await told(gone.hostId, gone.bot, hands), /the computer is not reachable/);
  // Nobody took its place after all: it has it again as it comes back.
  const again = await host(gone.hostId, gone.key, gone.plan, hands);
  await served(gone.hostId, again, gone.bot, hands);
});

test("while an account does not answer its last word stands, for three days at most", async () => {
  // Here every use asks, so each finds the account as it is.
  const sets = (aid, values) => asks(asking, "ACCOUNTS", aid, "put", values);
  const aid = account();
  const one = await alone(aid, asking);
  await sets(aid, { down: true });
  await served(one.hostId, one.desk, one.bot, asking);
  await carries(one.desk, one.open);
  // Meanwhile the place goes to another computer. Once the account answers, that is what counts.
  const other = tagOf(computer().hostId);
  await sets(aid, { down: false, rooms: { [other]: { slots: [other], at: Date.now() } } });
  assert.match(await told(one.hostId, one.bot, asking), /this link is paused/);
  await ended(one.open.page, "paused");

  const unchecked = /could not check this computer's plan just now/;
  for (const [hours, stands] of [
    [71, true],
    [73, false],
  ]) {
    // A computer that held its place when the account last answered, that long ago.
    const mine = account();
    const { key, hostId } = computer();
    const bot = link();
    const list = ["d:phone", `b:${bot.id}`];
    const shown = { aid: mine, rid: tagOf(hostId), plan: "free", limit: 1, ver: 1 };
    await sets(mine, { down: true });
    await asks(asking, "ROOMS", hostId, "put", {
      host: true,
      id: hostId,
      bots: { [bot.id]: hash(bot.token) },
      plan: {
        entitlement: { ...shown, exp: now() + 3600 },
        allowed: list,
        listed: list,
        place: true,
        limit: 1,
        answered: Date.now() - hours * 60 * 60 * 1000,
      },
    });
    const desk = await host(hostId, key, entitlement(hostId, shown), asking);
    if (stands) {
      await served(hostId, desk, bot, asking);
      // However often it is asked in vain, that is no answer: the three days do not begin again.
      await served(hostId, desk, bot, asking);
    } else {
      for (let times = 0; times < 2; times += 1)
        assert.match(await told(hostId, bot, asking), unchecked);
      // It answers again, and the computer is served again without having done anything.
      await sets(mine, { down: false });
      await served(hostId, desk, bot, asking);
    }
  }

  // Signed in to an account that does not answer, a computer waits: the place it held was one of
  // another account.
  const [mine, silent] = [account(), account()];
  const moves = await alone(mine, asking);
  await sets(silent, { down: true });
  moves.desk.send(`e${entitlement(moves.hostId, { aid: silent, limit: 1 })}`);
  await ended(moves.open.page, "paused");
  assert.match(await told(moves.hostId, moves.bot, asking), unchecked);
});

test("an account that does not answer is asked again once a minute, and listened to at once", async () => {
  const sets = (aid, values) => asks(hands, "ACCOUNTS", aid, "put", values);
  const aid = account();
  const one = await alone(aid, hands);
  await sets(aid, { down: true });
  one.desk.close();
  await one.desk.closing();
  const back = await host(one.hostId, one.key, one.plan, hands);
  assert.deepEqual([await one.open.page.message(), await one.open.page.message()], ["h0", "h1"]);
  for (let times = 0; times < 5; times += 1) await served(one.hostId, back, one.bot, hands);
  // Asked for its list, and then twice in the one question that got no answer.
  assert.equal(await asked(aid, one, hands), 1 + 2);
  await sets(aid, { down: false });
  // It gives the place away, and says so: within that minute too, nothing is served any more.
  await takes(aid, one, hands);
  await ended(one.open.page, "paused");
  assert.match(await told(one.hostId, one.bot, hands), /this link is paused/);

  // One that says so and cannot be asked after that leaves nothing served.
  const second = account();
  const two = await alone(second, hands);
  await sets(second, { down: true });
  await asks(hands, "ROOMS", two.hostId, "lost");
  await ended(two.open.page, "paused");
  assert.match(await told(two.hostId, two.bot, hands), /could not check this computer's plan/);
  assert.deepEqual(await two.desk.upToRefusal(), [`c${two.open.cid}`]);
  // What the computer asks for by itself is asked at once.
  await sets(second, { down: false });
  assert.equal((await lists(two.desk, two.list)).here, true);
  await served(two.hostId, two.desk, two.bot, hands);
});

test("the news that a place went is not undone by an answer from before", async () => {
  const aid = account();
  const one = await alone(aid, hands);
  // The answer to its next claim is on its way for a while.
  await asks(hands, "ACCOUNTS", aid, "put", { holds: { [one.tag]: [2] } });
  one.desk.send(slots(one.list));
  await until(async () => (await asks(hands, "ACCOUNTS", aid, "seen")).decided[one.tag] === 2);
  await takes(aid, one, hands);
  await until(async () => (await asks(hands, "ROOMS", one.hostId, "seen")).told === 1);
  await asks(hands, "ACCOUNTS", aid, "put", { holds: {} });
  assert.equal((await one.desk.said("s")).here, true);
  assert.equal((await one.desk.said("s")).here, false);
  await ended(one.open.page, "paused");
  assert.match(await told(one.hostId, one.bot, hands), /this link is paused/);
});

test("a computer that connects while its last claim is on its way is counted where it signed in", async () => {
  const [first, second] = [account(), account()];
  const one = await alone(first, hands);
  await asks(hands, "ACCOUNTS", first, "put", { holds: { [one.tag]: [2] } });
  one.desk.send(slots(one.list));
  await until(async () => (await asks(hands, "ACCOUNTS", first, "seen")).decided[one.tag] === 2);
  // It signs in to another account meanwhile, on a new socket.
  const connects = host(one.hostId, one.key, entitlement(one.hostId, { aid: second }), hands);
  await new Promise((resolve) => setTimeout(resolve, 200));
  await asks(hands, "ACCOUNTS", first, "put", { holds: {} });
  const desk = await connects;
  assert.equal((await lists(desk, one.list)).here, true);
  const places = async (aid) => Object.keys((await asks(hands, "ACCOUNTS", aid, "seen")).rooms);
  assert.deepEqual(await places(second), [one.tag]);
  assert.deepEqual(await places(first), []);
});

test("what a phone says keeps its order while the account is asked", async () => {
  const aid = account();
  const one = await alone(aid, hands);
  one.desk.close();
  await one.desk.closing();
  assert.equal(await one.open.page.message(), "h0");
  const { page, cid } = one.open;
  await asks(hands, "ACCOUNTS", aid, "put", { holds: { [one.tag]: [2, 3] } });
  const back = await host(one.hostId, one.key, one.plan, hands);
  assert.equal(await page.message(), "h1");
  /** Until the room was given it. What it does without waiting for anything is done by then. */
  const says = async (from, text) => {
    from.send(text);
    await until(async () => (await asks(hands, "ROOMS", one.hostId, "seen")).last === text);
  };
  // Its first word waits for the account. The computer's list, which waits too, comes behind it,
  // and then the phone's second.
  await says(page, "mone");
  await until(async () => (await asks(hands, "ACCOUNTS", aid, "seen")).decided[one.tag] === 2);
  await says(back, slots(one.list));
  await says(page, "mtwo");
  await asks(hands, "ACCOUNTS", aid, "put", { holds: { [one.tag]: [3] } });
  const heard = [await back.frame("m")];
  // The third has nothing to wait for any more.
  await says(page, "mthree");
  await asks(hands, "ACCOUNTS", aid, "put", { holds: {} });
  heard.push(await back.frame("m"), await back.frame("m"));
  assert.deepEqual(heard, [`m${cid} one`, `m${cid} two`, `m${cid} three`]);
});

test("a phone from before its computer signed in ends when the account has no place for it", async () => {
  const aid = account();
  await joins(computer(), aid, ["d:x"], { limit: 1 });
  const { key, hostId } = computer();
  const desk = await host(hostId, key);
  const old = await browser(hostId, desk);
  desk.send(`a${old.cid}`);
  await carries(desk, old);
  const waiting = await browser(hostId, desk);
  desk.send(`e${entitlement(hostId, { aid, limit: 1 })}`);
  await ended(old.page, "paused");
  assert.deepEqual(await desk.upToRefusal(), [`c${old.cid}`]);
  // One that is still in its handshake is left to it: it is told when it is accepted.
  await carries(desk, waiting);
  desk.send(`a${waiting.cid} d:phone`);
  await ended(waiting.page, "paused");
});
