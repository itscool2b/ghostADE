// Notifications for browsers in the Workers runtime: what a push service is given, what it is
// never given, and what the computer is told. The push services are played here, so nothing
// leaves the machine.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, verify } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, mock, test } from "node:test";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { Tokens, webKey, webPushOf } from "../src/webpush.ts";

const ORIGIN = "https://ghost.test";
const BASE = `${ORIGIN}/api/remote/v1`;
const APPLE = "https://web.push.apple.com";
const id = (bytes) => randomBytes(bytes).toString("base64url");
const idOf = (key) =>
  createHash("sha256")
    .update("auracode remote v1 host id")
    .update(Buffer.from(key, "base64url"))
    .digest()
    .subarray(0, 16)
    .toString("base64url");

/** A key as the owner gives the relay one, a PKCS#8 PEM, and its public half as it is shown. */
function vapid() {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const { x, y } = publicKey.export({ format: "jwk" });
  const point = [Buffer.from([4]), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")];
  return {
    pem: privateKey.export({ type: "pkcs8", format: "pem" }),
    shown: Buffer.concat(point).toString("base64url"),
    publicKey,
  };
}
const own = vapid();

/** Every push service, played: what it was asked, and the answers a test gave it (201 else). */
const asked = [];
const answers = [];
async function service(request) {
  asked.push({
    method: request.method,
    url: request.url,
    headers: Object.fromEntries(request.headers),
    body: Buffer.from(await request.arrayBuffer()),
  });
  const { status = 201, body = null, headers = {} } = answers.shift() ?? {};
  return new Response(body, { status, headers });
}

async function relayWith(bindings, options = {}, outboundService = service) {
  const relay = new Miniflare(
    convertV4MiniflareOptions({
      ...options,
      modules: [
        {
          type: "ESModule",
          path: "index.js",
          contents: await readFile(
            fileURLToPath(new URL("../build/index.js", import.meta.url)),
            "utf8",
          ),
        },
      ],
      compatibilityDate: "2026-10-26",
      durableObjects: {
        ROOMS: { className: "Room", useSQLite: true },
        APNS: { className: "Apns", useSQLite: true },
        ACCOUNTS: { className: "Account", useSQLite: true },
      },
      bindings: { APP_ORIGIN: ORIGIN, ...bindings },
      outboundService,
    }),
  );
  await relay.ready;
  return relay;
}

let relay;
before(async () => {
  relay = await relayWith({ VAPID_KEY: own.pem });
});
after(async () => {
  await relay?.dispose();
});

/** A computer's socket, its messages read in order. */
async function computer(on = relay, key = id(32)) {
  const response = await on.dispatchFetch(`${BASE}/host/${idOf(key)}`, {
    headers: { Upgrade: "websocket", Authorization: `Bearer ${key}` },
  });
  assert.equal(response.status, 101);
  const socket = response.webSocket;
  const queue = [];
  const waiting = [];
  const push = (item) => (waiting.length > 0 ? waiting.shift()(item) : queue.push(item));
  socket.addEventListener("message", (event) => push(event.data));
  socket.addEventListener("close", (event) => push({ closed: event.code }));
  socket.accept();
  return {
    key,
    send: (text) => socket.send(text),
    ask: (frame) => socket.send(`w${typeof frame === "string" ? frame : JSON.stringify(frame)}`),
    close: () => socket.close(1000, "done"),
    async next() {
      // Long, for a computer busy with something else: only a failing test waits it out.
      const late = new Error("nothing within 30s");
      if (queue.length > 0) return queue.shift();
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(late), 30_000);
        waiting.push((item) => {
          clearTimeout(timer);
          resolve(item);
        });
      });
    },
    /** The relay's next answer to a notification. */
    async answer() {
      const frame = await this.next();
      assert.equal(frame[0], "P", String(frame));
      return JSON.parse(frame.slice(1));
    },
    async quiet() {
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.deepEqual(queue, []);
    },
  };
}

/** One that heard that this relay sends browsers notifications, and with which key. */
async function told(on = relay, key = undefined, shown = own.shown) {
  const desk = await computer(on, key);
  assert.equal(await desk.next(), `f${JSON.stringify({ web: shown })}`);
  return desk;
}

const notification = (fields = {}) => ({
  id: id(9),
  to: `${APPLE}/${id(24)}`,
  b: id(300),
  ttl: 900,
  urgency: "high",
  ...fields,
});

/** What a push service was shown (\`vapid t=<JWT>, k=<key>\`), its signature checked. */
function signedFor(request, keys = own) {
  const [, jwt, shown] = /^vapid t=([\w.-]+), k=([\w-]+)$/.exec(request.headers.authorization);
  assert.equal(shown, keys.shown);
  const [header, claims, signature, ...more] = jwt.split(".");
  assert.equal(more.length, 0);
  assert.ok(
    verify(
      "sha256",
      Buffer.from(`${header}.${claims}`),
      { key: keys.publicKey, dsaEncoding: "ieee-p1363" },
      Buffer.from(signature, "base64url"),
    ),
    "the token does not verify with the key it names",
  );
  const read = (part) => JSON.parse(Buffer.from(part, "base64url").toString());
  assert.deepEqual(read(header), { typ: "JWT", alg: "ES256" });
  return { jwt, ...read(claims) };
}

test("a computer hears the key browsers' notifications are signed with, and health says they go", async () => {
  const health = await (await relay.dispatchFetch(`${BASE}/health`)).json();
  assert.equal(health.web_push, true);
  assert.equal(health.push, false, "phones have a key of their own");
  assert.ok(!JSON.stringify(health).includes(own.shown));
  const desk = await told();
  await desk.quiet();
  desk.close();
});

test("without a key, or with one that is none, no computer hears of it and nothing goes", async () => {
  const p384 = generateKeyPairSync("ec", { namedCurve: "P-384" }).privateKey;
  for (const VAPID_KEY of [
    undefined,
    "",
    " ",
    "not a key",
    own.pem.slice(0, 90),
    p384.export({ type: "pkcs8", format: "pem" }),
  ]) {
    const off = await relayWith(VAPID_KEY === undefined ? {} : { VAPID_KEY });
    try {
      assert.equal((await (await off.dispatchFetch(`${BASE}/health`)).json()).web_push, false);
      const desk = await computer(off);
      await desk.quiet();
      const push = notification();
      desk.ask(push);
      assert.deepEqual(await desk.answer(), {
        id: push.id,
        ok: false,
        reason: "off",
        drop: false,
      });
      desk.send("ping");
      assert.equal(await desk.next(), "pong");
      desk.close();
    } finally {
      await off.dispose();
    }
  }
  assert.deepEqual(asked, []);
});

test("a key pasted with its line breaks written out reads the same", async () => {
  const pasted = own.pem.trim().replaceAll("\n", "\\n");
  assert.equal(await webKey({ APP_ORIGIN: ORIGIN, VAPID_KEY: pasted, APNS: {} }), own.shown);
  // Without what keeps the tokens, nothing goes.
  assert.equal(await webKey({ APP_ORIGIN: ORIGIN, VAPID_KEY: own.pem }), null);
});

test("the push service gets the sealed bytes, signed, and nothing else", async () => {
  const desk = await told();
  const services = [
    `${APPLE}/${id(24)}`,
    `https://fcm.googleapis.com/fcm/send/${id(12)}:${id(24)}`,
    `https://updates.push.services.mozilla.com/wpush/v2/${id(24)}`,
    "https://wns2-by3p.notify.windows.com/w/?token=BQYAAAD%2f",
  ];
  for (const to of services) {
    const push = notification({ to, topic: "Q29sbGFwc2VJZDEy" });
    desk.ask(push);
    assert.deepEqual(await desk.answer(), { id: push.id, ok: true, status: 201, drop: false });
    const request = asked.shift();
    assert.equal(request.method, "POST");
    assert.equal(request.url, to);
    assert.equal(request.body.toString("base64url"), push.b);
    // Every header but those the runtime adds.
    const { authorization, host: _host, "content-length": length, ...rest } = request.headers;
    const sent = Object.entries(rest).filter(([name]) => !/^(mf-|cf-)/.test(name));
    assert.deepEqual(Object.fromEntries(sent), {
      "content-encoding": "aes128gcm",
      "content-type": "application/octet-stream",
      ttl: "900",
      urgency: "high",
      topic: "Q29sbGFwc2VJZDEy",
    });
    assert.equal(Number(length), 300);
    // Whose computer it is from is nobody's business there.
    const everything = JSON.stringify([request.url, request.headers]);
    assert.ok(!everything.includes(idOf(desk.key)) && !everything.includes(push.id));
    const now = Date.now() / 1000;
    const claims = signedFor(request);
    assert.deepEqual([claims.aud, claims.sub], [new URL(to).origin, ORIGIN]);
    assert.ok(authorization.length < 600);
    assert.ok(claims.exp > now + 11 * 3600 && claims.exp <= now + 12 * 3600 + 5, `${claims.exp}`);
  }
  // A quiet one about no chat.
  const quiet = notification({ urgency: "normal", topic: null, ttl: 0 });
  desk.ask(quiet);
  assert.equal((await desk.answer()).ok, true);
  const request = asked.shift();
  assert.deepEqual(
    [request.headers.urgency, request.headers.ttl, request.headers.topic],
    ["normal", "0", undefined],
  );
  desk.close();
});

test("a push service is shown one token for all computers", async () => {
  const [one, two] = [await told(), await told()];
  const jwt = async (desk, to) => {
    desk.ask(notification({ to }));
    assert.equal((await desk.answer()).ok, true);
    return signedFor(asked.shift()).jwt;
  };
  const first = await jwt(one, `${APPLE}/a`);
  assert.equal(await jwt(two, `${APPLE}/b`), first);
  assert.notEqual(await jwt(two, "https://fcm.googleapis.com/fcm/send/b"), first);
  // Both at once, to a service nothing went to before.
  const to = "https://wns2-pn1p.notify.windows.com/w/?token=";
  for (const [desk, name] of [
    [one, "a"],
    [two, "b"],
  ])
    desk.ask(notification({ to: to + name }));
  await Promise.all([one.answer(), two.answer()]);
  const [a, b] = [signedFor(asked.shift()), signedFor(asked.shift())];
  assert.equal(a.jwt, b.jwt);
  one.close();
  two.close();
});

test("how the push service answered is passed on, and an address that is gone is dropped", async () => {
  const desk = await told();
  const cases = [
    [{ status: 200 }, { ok: true, status: 200, drop: false }],
    [{ status: 202 }, { ok: true, status: 202, drop: false }],
    [{ status: 404 }, { ok: false, status: 404, drop: true }],
    [
      { status: 410, body: '{"reason":"Unregistered"}' },
      { ok: false, status: 410, reason: "Unregistered", drop: true },
    ],
    [
      { status: 403, body: '{"reason":"VapidPkHashMismatch"}' },
      { ok: false, status: 403, reason: "VapidPkHashMismatch", drop: false },
    ],
    // Words of a push service's own are not a reason, and go nowhere.
    [
      { status: 400, body: '{"reason":"see https://x.example"}' },
      { ok: false, status: 400 },
    ],
    [
      { status: 429, body: "<html>slow down</html>" },
      { ok: false, status: 429 },
    ],
    [
      { status: 500, body: "null" },
      { ok: false, status: 500 },
    ],
    // Nothing follows it elsewhere.
    [
      { status: 307, headers: { Location: "https://other.example/" } },
      { ok: false, status: 307 },
    ],
  ];
  for (const [answer, heard] of cases) {
    answers.push(answer);
    const push = notification();
    desk.ask(push);
    assert.deepEqual(await desk.answer(), { id: push.id, drop: false, ...heard });
    assert.equal(asked.length, 1, "asked once");
    asked.shift();
  }
  desk.close();
});

test("a push service that does not answer is unreachable, and the address is kept", async () => {
  const cut = { node: (request) => request.socket.destroy() };
  const lost = await relayWith({ VAPID_KEY: own.pem }, {}, cut);
  try {
    const desk = await told(lost);
    const push = notification();
    desk.ask(push);
    assert.deepEqual(await desk.answer(), {
      id: push.id,
      ok: false,
      reason: "unreachable",
      drop: false,
    });
    desk.close();
  } finally {
    await lost.dispose();
  }
});

test("anything that is no notification is answered, sent nowhere, and ends nothing", async () => {
  const desk = await told();
  const { bad } = JSON.parse(
    await readFile(new URL("push-addresses.json", import.meta.url), "utf8"),
  );
  const parts = [
    ...bad.map((to) => ({ to })),
    { to: undefined },
    { to: `${APPLE}/${"a".repeat(1024)}` },
    { b: undefined },
    { b: "" },
    { b: "not base64url!" },
    { b: "A".repeat(5463) },
    { ttl: undefined },
    { ttl: "900" },
    { ttl: -1 },
    { ttl: 1.5 },
    { ttl: 86_401 },
    { urgency: undefined },
    { urgency: "very-high" },
    { topic: "a".repeat(33) },
    { topic: "a b" },
    { topic: 7 },
  ];
  for (const part of parts) {
    const push = notification(part);
    desk.ask(push);
    const answer = await desk.answer();
    const invalid = { id: push.id, ok: false, reason: "invalid", drop: false };
    assert.deepEqual(answer, invalid, JSON.stringify(part).slice(0, 80));
  }
  for (const frame of ["", "null", "[]", "7", "{", JSON.stringify({ id: "a".repeat(65) })]) {
    desk.ask(frame);
    assert.deepEqual(await desk.answer(), { id: "", ok: false, reason: "invalid", drop: false });
  }
  // Larger than any other message may be: answered all the same.
  desk.ask(notification({ b: "A".repeat(3 * 1024 * 1024) }));
  assert.equal((await desk.answer()).reason, "invalid");
  desk.send("ping");
  assert.equal(await desk.next(), "pong");
  assert.deepEqual(asked, []);
  desk.close();
});

test("one computer sends one browser thirty a minute", async () => {
  const desk = await told();
  const to = `${APPLE}/${id(24)}`;
  for (let sent = 0; sent < 30; sent += 1) {
    desk.ask(notification({ to }));
    assert.equal((await desk.answer()).ok, true, `${sent}`);
  }
  const over = notification({ to });
  desk.ask(over);
  assert.deepEqual(await desk.answer(), {
    id: over.id,
    ok: false,
    reason: "limited",
    drop: false,
  });
  // Another browser is told still.
  desk.ask(notification());
  assert.equal((await desk.answer()).ok, true);
  assert.equal(asked.splice(0).length, 31);
  desk.close();
});

test("what the relay keeps names no browser, and its token outlasts a restart", async () => {
  const folder = await mkdtemp(join(tmpdir(), "ghost-relay-web-"));
  try {
    const push = notification({ topic: "Q29sbGFwc2VJZDEy" });
    const tokens = [];
    for (let run = 0; run < 2; run += 1) {
      const kept = await relayWith({ VAPID_KEY: own.pem }, { resourcePersistencePath: folder });
      try {
        const desk = await told(kept);
        desk.ask(push);
        assert.equal((await desk.answer()).ok, true);
        tokens.push(signedFor(asked.shift()).jwt);
        desk.close();
      } finally {
        await kept.dispose();
      }
    }
    assert.equal(tokens[1], tokens[0]);
    const files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter(
      (entry) => entry.isFile(),
    );
    const written = Buffer.concat(
      await Promise.all(files.map((file) => readFile(join(file.parentPath, file.name)))),
    );
    // It counts by a hash of the address; the address, the words and their topic it only passed on.
    const hash = createHash("sha256").update(push.to).digest("base64url");
    assert.ok(written.includes(hash) && written.includes(tokens[0]));
    for (const secret of [new URL(push.to).pathname, push.b.slice(0, 40), push.topic])
      assert.ok(!written.includes(secret), secret);
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});

test("the relay takes the addresses the computer takes", async () => {
  const { good, bad } = JSON.parse(
    await readFile(new URL("push-addresses.json", import.meta.url), "utf8"),
  );
  for (const to of good) assert.equal(webPushOf(notification({ to }))?.to, to);
  for (const to of bad) assert.equal(webPushOf(notification({ to })), null, to);
});

test("a token is made anew an hour before it ends or for another key, and few are kept", async (t) => {
  const stored = new Map();
  const storage = {
    get: async (name) => stored.get(name),
    put: async (name, value) => void stored.set(name, value),
    list: async ({ prefix }) =>
      new Map([...stored].filter(([name]) => name.startsWith(prefix)).sort()),
    delete: async (names) => names.map((name) => stored.delete(name)).length,
  };
  const env = { APP_ORIGIN: ORIGIN, VAPID_KEY: own.pem, APNS: {} };
  const start = 1_800_000_000_000;
  mock.timers.enable({ apis: ["Date"], now: start });
  t.after(() => mock.timers.reset());
  const claims = (jwt) => JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
  const first = await new Tokens(storage, env).token(APPLE);
  assert.equal(claims(first).exp, start / 1000 + 12 * 3600);
  // Ten hours on, after a restart too, it is the same one.
  mock.timers.setTime(start + 10 * 3_600_000);
  assert.equal(await new Tokens(storage, env).token(APPLE), first);
  mock.timers.setTime(start + 11 * 3_600_000);
  const tokens = new Tokens(storage, env);
  const [second, same] = await Promise.all([tokens.token(APPLE), tokens.token(APPLE)]);
  assert.notEqual(second, first);
  assert.equal(same, second, "made once for all who ask meanwhile");
  assert.equal(claims(second).exp, start / 1000 + 23 * 3600);
  // The owner put another key in its place.
  const other = vapid();
  const third = await new Tokens(storage, { ...env, VAPID_KEY: other.pem }).token(APPLE);
  assert.notEqual(third, second);
  assert.equal(stored.get(`vapid ${APPLE}`).key, other.shown);
  // The names under a push service's own are many: only the newest are kept.
  const many = new Tokens(storage, env);
  for (let at = 0; at < 70; at += 1) {
    mock.timers.setTime(start + 12 * 3_600_000 + at * 1000);
    await many.token(`https://wns-${at}.notify.windows.com`);
  }
  assert.equal(stored.size, 64);
  assert.ok(stored.has("vapid https://wns-69.notify.windows.com"));
  assert.ok(!stored.has("vapid https://wns-0.notify.windows.com"));
  await assert.rejects(new Tokens(storage, { APP_ORIGIN: ORIGIN }).token(APPLE), /no key/);
});
