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
 * In front of the built relay: a test puts records where the relay keeps its own, and asks an
 * account with a time of its choosing (`/test/<binding>/<name>/<method>`).
 */
const HANDS = `
import relay, { Account as BuiltAccount, Apns, Room as BuiltRoom } from "./index.js";
export { Apns };
export class Room extends BuiltRoom {
  async put(values) { await this.ctx.storage.put(values); }
  async forget() { await this.alarm(); }
}
export class Account extends BuiltAccount {
  async put(values) { await this.ctx.storage.put(values); }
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

/** A relay that counts computers: it has the website's public key. */
async function relayWith(bindings = {}, options = {}, entry = undefined) {
  const relay = new Miniflare(
    convertV4MiniflareOptions({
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

before(async () => {
  runtime = await relayWith();
  required = await relayWith({ ENFORCE_FROM: "2020-01-01" });
});

after(async () => {
  await runtime?.dispose();
  await required?.dispose();
});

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
    const late = new Error("no message within 20s");
    return new Promise((resolve, reject) => {
      const item = queue.shift();
      if (item) return resolve(item);
      // Only so that a test that fails ends: a busy computer may need seconds for its disk.
      const timer = setTimeout(() => reject(late), 20_000);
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
    /** The next message that starts with `kind`, as parsed JSON after the letter. */
    async said(kind) {
      for (;;) {
        const text = await this.message();
        if (text.startsWith(kind)) return JSON.parse(text.slice(kind.length));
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
  const opened = await desk.message();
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
  assert.equal(await desk.message(), `c${cid}`, named);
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

test("one whose remote access is turned off gives its place back, and is away to its phones and bots", async () => {
  const aid = account();
  const [home, work] = [computer(), computer()];
  const bot = link();
  const limit = { limit: 1 };
  const list = ["d:phone", `b:${bot.id}`];
  const plan = entitlement(home.hostId, { aid, ...limit });
  const desk = await host(home.hostId, home.key, plan, required);
  assert.equal((await lists(desk, list)).here, true);
  desk.send(links(bot));
  const open = await phone(home.hostId, desk, "d:phone", required);
  const other = await joins(work, aid, ["d:tablet"], limit, required);
  assert.equal(other.claim.here, false);

  // The relay ends its socket: a copy that gave its place back and stayed is not served.
  desk.send('s{"leave":"off"}');
  assert.equal(await desk.closing(), 1000);
  // Its phone is told the computer is away, as when it sleeps, and nothing of a plan.
  assert.equal(await open.page.message(), "h0");
  await open.page.quiet();
  assert.match(await told(home.hostId, bot, required), /remote access is off/);
  assert.equal((await lists(other.desk, ["d:tablet"])).here, true);

  // Back with the entitlement it had, it is not served on the strength of the place it gave back,
  // even if it never sends its list.
  const back = await host(home.hostId, home.key, plan, required);
  assert.match(await told(home.hostId, bot, required), /this link is paused/);
  await ended(open.page, "paused");
  other.desk.send('s{"leave":"off"}');
  await other.desk.closing();
  assert.equal((await lists(back, list)).here, true);
  back.send(links(bot));
  await served(home.hostId, back, bot, required);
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
  // The same computer after a reinstall has a new key, so a new id: its old self is in the way.
  const { desk, claim } = await joins(fresh, aid, ["d:new"], limit);
  assert.deepEqual(claim.over, ["d:new"]);
  assert.equal(claim.others[0].rid, tagOf(old.hostId));
  desk.send(slots(["d:new"], [tagOf(old.hostId)]));
  const freed = await desk.said("s");
  assert.deepEqual([freed.here, freed.allowed, freed.others], [true, ["d:new"], []]);
  // The old self may still run somewhere. Its next entitlement finds its place gone, though the
  // copy never sends its list again.
  const open = await phone(old.hostId, before.desk, "d:phone");
  before.desk.send(`e${entitlement(old.hostId, { aid, limit: 1, exp: now() + 3700 })}`);
  await ended(open.page, "paused");
  assert.equal((await before.desk.said("s")).here, false);
  assert.match(await told(old.hostId, bot), /this link is paused/);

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

  // The subscription ended: the next entitlement says 2. The one that came last has no place any
  // more. The relay claims by itself, so a copy that never sends its list again is no exception.
  shows(third, free);
  await ended(third.open.page, "paused");
  assert.equal(await third.desk.message(), `c${third.open.cid}`);
  const down = await third.desk.said("s");
  assert.deepEqual([down.plan, down.limit, down.here], ["free", 2, false]);
  assert.deepEqual(down.over, ["d:phone"]);
  for (const one of [first, second]) {
    shows(one, free);
    assert.equal((await one.desk.said("s")).here, true);
    await carries(one.desk, one.open);
  }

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
    const one = computer();
    const { hostId } = one;
    const bot = link();
    const list = [`b:${bot.id}`, "d:phone"];
    const ends = now() + 4;
    const { desk, claim } = await joins(one, account(), list, { exp: ends }, strict);
    desk.send(links(bot));
    assert.equal(claim.allowed.length, 2);
    // Asked something meanwhile: a connection left idle for seconds is closed, and the next request
    // on it would fail.
    while (Date.now() <= ends * 1000 + 100) {
      await strict.dispatchFetch(`${BASE}/health`);
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    // The computer stopped asking the website for a new one: nothing of its is served.
    assert.match(await told(hostId, bot, strict), /Ghost account is signed out/);
    await turnedAway(hostId, desk, " d:phone", "signed_out", strict);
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
  const relay = await relayWith({}, {}, HANDS);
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
      async claims(rid, at, list = ["d:phone"]) {
        const response = await relay.dispatchFetch(`${ORIGIN}/test/ACCOUNTS/${name}/claim`, {
          method: "POST",
          body: JSON.stringify({ rid, slots: list, limit, ver, now: at }),
        });
        return response.json();
      },
    };
  };
  try {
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
  } finally {
    await relay.dispose();
  }
});

test("a room that forgets its links after thirty days gives its computer's place back", async () => {
  const relay = await relayWith({}, {}, HANDS);
  try {
    const aid = account();
    const [gone, next] = [computer(), computer()];
    const limit = { limit: 1 };
    const { desk } = await joins(gone, aid, ["d:phone"], limit, relay);
    const waiting = await joins(next, aid, ["d:tablet"], limit, relay);
    assert.equal(waiting.claim.here, false);
    const forgets = () =>
      relay.dispatchFetch(`${ORIGIN}/test/ROOMS/${gone.hostId}/forget`, {
        method: "POST",
        body: "null",
      });
    // Not while the computer is there.
    await forgets();
    assert.equal((await lists(waiting.desk, ["d:tablet"])).here, false);
    desk.close();
    await desk.closing();
    await forgets();
    assert.equal((await lists(waiting.desk, ["d:tablet"])).here, true);
  } finally {
    await relay.dispose();
  }
});

test("what was granted before computers were counted is served, and counts as one computer", async () => {
  const relay = await relayWith({}, {}, HANDS);
  const put = (binding, name, values) =>
    relay.dispatchFetch(`${ORIGIN}/test/${binding}/${name}/put`, {
      method: "POST",
      body: JSON.stringify(values),
    });
  try {
    const aid = account();
    const [old, second, third] = [computer(), computer(), computer()];
    const [granted, over] = [link(), link()];
    // As the relay wrote them: three things of one computer, two of them granted.
    await put("ACCOUNTS", aid, {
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
    await put("ROOMS", old.hostId, {
      host: true,
      id: old.hostId,
      bots: { [granted.id]: hash(granted.token), [over.id]: hash(over.token) },
      plan: {
        entitlement: shown,
        allowed: ["d:phone", `b:${granted.id}`],
        listed: ["d:phone", `b:${granted.id}`, `b:${over.id}`],
      },
    });
    // Its computer connects and has said nothing yet: what it lists is served, all of it.
    const desk = await host(old.hostId, old.key, entitlement(old.hostId, shown), relay);
    await served(old.hostId, desk, granted, relay);
    await served(old.hostId, desk, over, relay);
    // It is one computer of two, so a second one fits and a third does not.
    const two = await joins(second, aid, ["d:a"], {}, relay);
    assert.deepEqual([two.claim.here, two.claim.computers], [true, 2]);
    assert.equal((await joins(third, aid, ["d:b"], {}, relay)).claim.here, false);
    assert.equal((await lists(desk, ["d:phone"])).here, true);
  } finally {
    await relay.dispose();
  }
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
