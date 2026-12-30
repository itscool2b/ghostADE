// Signing a bot in, in the Workers runtime: the walk over HTTP, who may ask, what the page does and
// says, and the address that is everybody's. The keys a bot gets have tests of their own
// (tests/oauth-keys.test.mjs). The computer, the bot, the browser and the website are played by
// tests/signin-rig.mjs.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import {
  askedBy,
  atCard,
  Bot,
  Browser,
  Computer,
  dashed,
  drawCode,
  finish,
  hash,
  id,
  linked,
  ORIGIN,
  pause,
  relayWith,
  signed,
  website,
} from "./signin-rig.mjs";

let relay;
/** What programs' own documents say, by address: a `Response`, or what makes one. */
const documents = new Map();
let fetched = [];

before(async () => {
  relay = await relayWith({
    outside: (request) => {
      fetched.push(request.url);
      const said = documents.get(request.url);
      return said === undefined ? new Response("no such page", { status: 404 }) : said();
    },
  });
});
after(async () => {
  await relay?.dispose();
});

const document = (address, more = {}, init = {}) =>
  documents.set(address, () =>
    Response.json(
      {
        client_id: address,
        client_name: "Kiwi",
        redirect_uris: ["https://kiwi.example/callback"],
        token_endpoint_auth_method: "none",
        ...more,
      },
      init,
    ),
  );

// --------------------------------------------------------------------------------------- the walk

test("a bot signs in at a card's address, once its person approved it in Ghost", async () => {
  const computer = await new Computer(relay).connect();
  assert.deepEqual(computer.does, { card: 1 });
  const code = await computer.open();
  const address = `${ORIGIN}/mcp/${dashed(code)}`;
  const bot = new Bot(relay, address);
  await bot.discover();
  assert.deepEqual(bot.resource, {
    resource: address,
    authorization_servers: [address],
    bearer_methods_supported: ["header"],
    scopes_supported: ["ghost"],
    resource_name: "Ghost",
  });
  await bot.register();
  const browser = new Browser(relay);
  // Opening the page draws it and asks nobody anything.
  const page = await browser.open(bot.page());
  assert.equal(page.status, 200);
  assert.equal(page.heading, "Approve in Ghost");
  assert.equal(await computer.heard("ask"), false);
  // Its form asks. The number is the one the person sees in Ghost.
  const asked = await browser.press(page);
  assert.equal(asked.heading, "Open Ghost and approve");
  assert.match(
    asked.words,
    /It calls itself “ ?Kiwi ?”\. Afterwards you go back to kiwi\.example\./,
  );
  const ask = await computer.question();
  assert.match(ask.number, /^\d\d$/);
  assert.equal(asked.number, ask.number);
  assert.equal(ask.name, "Kiwi");
  assert.equal(ask.site, "kiwi.example");
  assert.equal(ask.proven, false);
  assert.equal(ask.by_code, false);
  assert.equal(ask.code, code);
  assert.ok(ask.ms > 100_000 && ask.ms <= 120_000);
  // The page waits, and hears at once.
  const waiting = browser.listen(asked, "asked");
  const link = await computer.approve(ask);
  const now = await waiting;
  assert.equal(now.stands, "approved");
  const back = bot.back(now.to);
  assert.deepEqual(Object.keys(back).sort(), ["code", "iss", "state"]);
  const keys = await bot.exchange(back.code);
  assert.equal(keys.status, 200, JSON.stringify(keys));
  assert.equal(keys.token_type, "Bearer");
  assert.equal(keys.expires_in, 3600);
  assert.equal(keys.headers.get("cache-control"), "no-store");
  // Its keys name the computer and the link, and are neither the link's token nor each other.
  assert.match(keys.access_token, new RegExp(`^${computer.host}\\.${link.bot}\\.a[\\w-]{43}$`));
  assert.match(keys.refresh_token, new RegExp(`^${computer.host}\\.${link.bot}\\.r[\\w-]{43}$`));
  assert.ok(!JSON.stringify(keys).includes(link.token));
  // The first call reaches the computer with the link's own token, which is what it checks.
  assert.equal((await (await bot.say("tools/list")).json()).result.tools.length, 9);
  assert.deepEqual(await computer.hears("used"), { bot: link.bot });
  assert.equal((await bot.call("chats")).text, "chats done");
  assert.deepEqual(
    computer.calls.map(({ bot: by, token, tool }) => ({ by, token, tool })),
    [{ by: link.bot, token: link.token, tool: "chats" }],
  );
  assert.equal(await computer.heard("used"), false, "only the first use is told");
  // The page has nothing left to give: going back once more would look like a stolen code.
  assert.deepEqual(await browser.listen(asked), { status: 200, stands: "approved", to: null });
});

test("a page works without scripts: every step is a form, and the way back is a link", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer);
  const start = await browser.open(bot.page());
  assert.match(start.form.button, /<button>Ask Ghost<\/button>/);
  assert.match(
    start.html,
    /@media \(scripting:enabled\)\{form\[data-start\]\{visibility:hidden\}\}/,
  );
  const asked = await browser.press(start);
  assert.match(asked.form.button, /<noscript><button>I approved it<\/button><\/noscript>/);
  const ask = await computer.question();
  // Pressed too early it is the same page, with the same number.
  const still = await browser.press(asked);
  assert.equal(still.heading, "Open Ghost and approve");
  assert.equal(still.number, ask.number);
  await computer.approve(ask);
  const done = await browser.press(still);
  assert.equal(done.heading, "Approved");
  assert.equal(done.forms.length, 0);
  assert.equal((await bot.exchange(bot.back(done.link).code)).status, 200);
});

test("a refusal goes back to the bot, and nothing is linked", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, code, browser } = await atCard(relay, computer);
  const { page, ask } = await askedBy(bot, browser, computer);
  assert.deepEqual(await computer.refuse(ask), { ask: ask.id, ok: true });
  const now = await browser.listen(page, "asked");
  assert.equal(now.stands, "refused");
  const back = bot.back(now.to);
  assert.deepEqual(Object.keys(back).sort(), ["error", "iss", "state"]);
  assert.equal(back.error, "access_denied");
  const drawn = await browser.press(page);
  assert.equal(drawn.heading, "Refused");
  assert.match(drawn.words, /Nothing was linked\./);
  // The card is still open, so the person may be asked once more and say yes.
  const again = await askedBy(bot, browser, computer);
  assert.equal(again.ask.code, code);
  await computer.approve(again.ask);
  await finish(bot, browser, again.page);
});

test("the way back keeps what the bot's own address already said, and adds nothing else", async () => {
  const computer = await new Computer(relay).connect();
  const redirect = "https://kiwi.example/callback?team=a%20b&x=";
  const { bot, browser } = await atCard(relay, computer, { redirect });
  bot.state = "a&b=c d/é";
  const { page, ask } = await askedBy(bot, browser, computer);
  await computer.approve(ask);
  const { to } = await browser.listen(page, "asked");
  assert.ok(to.startsWith(`${redirect}&code=`), to);
  assert.equal(bot.back(to).state, "a&b=c d/é");
});

// ----------------------------------------------------------------------------------- the addresses

test("an address says the same of itself to everybody, whether or not anybody holds it", async () => {
  const computer = await new Computer(relay).connect();
  const code = await computer.open();
  const other = drawCode();
  const read = async (path, headers = {}) => {
    const response = await relay.dispatchFetch(`${ORIGIN}${path}`, {
      headers,
      redirect: "manual",
    });
    return {
      status: response.status,
      headers: Object.fromEntries(
        [...response.headers].filter(
          ([name]) => !["date", "content-security-policy"].includes(name),
        ),
      ),
      text: (await response.text()).replace(/nonce="[^"]+"/g, ""),
    };
  };
  const query = "?client_id=ghost_abcd&redirect_uri=https%3A%2F%2Fkiwi.example%2Fcallback";
  for (const [path, headers] of [
    ["/.well-known/oauth-protected-resource/mcp/CODE"],
    ["/.well-known/oauth-authorization-server/mcp/CODE"],
    ["/mcp/CODE"],
    ["/mcp/CODE", { Accept: "text/html" }],
    [`/mcp/CODE/authorize${query}`, { Accept: "text/html" }],
    ["/mcp/CODE/device", { Accept: "text/html" }],
  ]) {
    const held = await read(path.replace("CODE", dashed(code)), headers);
    const free = await read(path.replace("CODE", dashed(other)), headers);
    const as = JSON.parse(JSON.stringify(free).replaceAll(dashed(other), dashed(code)));
    assert.deepEqual(held, as, path);
  }
});

test("a code is understood in any case and with or without its dash, as the bot spells it", async () => {
  const computer = await new Computer(relay).connect();
  const code = await computer.open();
  for (const spelled of [code, dashed(code), dashed(code).toUpperCase()]) {
    const bot = new Bot(relay, `${ORIGIN}/mcp/${spelled}`);
    await bot.discover();
    assert.equal(bot.server.issuer, `${ORIGIN}/mcp/${spelled}`);
    await bot.register();
    const { ask } = await askedBy(bot, new Browser(relay), computer);
    assert.equal(ask.code, code);
  }
  // A slash at the end, as some programs add one, is the same address.
  const bot = new Bot(relay, `${ORIGIN}/mcp/${dashed(code)}/`);
  await bot.discover();
  assert.equal(bot.server.issuer, `${ORIGIN}/mcp/${dashed(code)}`);
});

test("everybody's address says how to sign in there, and is never one computer's", async () => {
  const bot = new Bot(relay, `${ORIGIN}/mcp`);
  await bot.discover();
  assert.equal(bot.server.issuer, `${ORIGIN}/mcp`);
  assert.equal(bot.server.registration_endpoint, `${ORIGIN}/mcp/register`);
  assert.deepEqual(bot.server.code_challenge_methods_supported, ["S256"]);
  assert.equal(bot.server.authorization_response_iss_parameter_supported, true);
  assert.equal(bot.server.client_id_metadata_document_supported, true);
  assert.deepEqual(bot.server.scopes_supported, ["ghost"]);
  // The words of its own endpoints can never be a code somebody holds.
  for (const word of ["authorize", "wait", "device", "token", "register", "device_authorization"])
    assert.notEqual(
      (await relay.dispatchFetch(`${ORIGIN}/mcp/${word}`, { method: "PUT" })).status,
      401,
      word,
    );
});

test("a person who opens a bot's address in a browser reads what it is for", async () => {
  const browser = new Browser(relay);
  for (const path of ["/mcp", `/mcp/${dashed(drawCode())}`]) {
    const page = await browser.open(`${ORIGIN}${path}`);
    assert.equal(page.status, 200);
    assert.equal(page.heading, "This address is for your bot");
    assert.equal(page.link, ORIGIN);
    assert.equal(page.forms.length, 0);
    assert.doesNotMatch(page.html, /<script/);
  }
  const lost = await browser.open(`${ORIGIN}/mcp/not-a-code`);
  assert.equal(lost.status, 404);
  assert.equal(lost.heading, "This address is for your bot");
});

test("what is not there is not there, and never asks anybody to sign in", async () => {
  for (const path of [
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-authorization-server/other",
    `/.well-known/oauth-protected-resource/mcp/${dashed(drawCode())}/token`,
    "/mcp/not-a-code",
    `/mcp/${dashed(drawCode())}/other`,
    "/mcpx",
  ]) {
    const response = await relay.dispatchFetch(`${ORIGIN}${path}`);
    assert.equal(response.status, 404, path);
    assert.equal(response.headers.get("WWW-Authenticate"), null, path);
  }
});

test("the addresses of before answer as they did: right, or 404 and never 401", async () => {
  const computer = await new Computer(relay).connect();
  const link = { bot: id(8), token: id(32) };
  computer.links.set(link.bot, { token: link.token });
  await computer.open();
  const ask = (reference, headers = {}) =>
    relay.dispatchFetch(`${ORIGIN}/api/remote/v1/mcp/${computer.host}/${reference}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "chats", arguments: {} },
      }),
    });
  for (const response of [
    await ask(`${link.bot}.${link.token}`),
    await ask(link.bot, { Authorization: `Bearer ${link.token}` }),
  ]) {
    assert.equal(response.status, 200);
    assert.equal((await response.json()).result.content[0].text, "chats done");
  }
  for (const response of [
    await ask(`${link.bot}.${id(32)}`),
    await ask(`${id(8)}.${link.token}`),
    await ask(link.bot),
    await ask(link.bot, { Authorization: `Bearer ${id(32)}` }),
    // A key of a sign-in is none here.
    await ask(link.bot, { Authorization: `Bearer a${id(32)}` }),
  ]) {
    assert.equal(response.status, 404);
    assert.equal(response.headers.get("WWW-Authenticate"), null);
  }
  // The way this Worker speaks to a room for a bot that signed in is nobody else's.
  const inside = await relay.dispatchFetch(
    `${ORIGIN}/api/remote/v1/signed/${computer.host}/${link.bot}/-`,
    { method: "POST", headers: { Authorization: `Bearer ${link.token}` }, body: "{}" },
  );
  assert.equal(inside.status, 404);
});

test("a relay without sign-ins says so and has none of its addresses", async () => {
  const before = await relayWith({
    options: { durableObjects: { ROOMS: { className: "Room", useSQLite: true } } },
  });
  try {
    for (const path of ["/mcp", "/.well-known/oauth-protected-resource/mcp"])
      assert.equal((await before.dispatchFetch(`${ORIGIN}${path}`)).status, 404);
    const health = await (await before.dispatchFetch(`${ORIGIN}/api/remote/v1/health`)).json();
    assert.equal(health.sign_in, undefined);
    // A computer hears no mark for it, so it never sends a frame this relay would end it for.
    const key = id(32);
    const computer = new Computer(before, { key });
    const response = await before.dispatchFetch(`${ORIGIN}/api/remote/v1/host/${computer.host}`, {
      headers: { Upgrade: "websocket", Authorization: `Bearer ${key}` },
    });
    const heard = [];
    response.webSocket.addEventListener("message", (event) => heard.push(event.data));
    response.webSocket.accept();
    const closed = new Promise((resolve) =>
      response.webSocket.addEventListener("close", (event) => resolve(event.code)),
    );
    response.webSocket.send('q{"state":{"links":[],"card":null,"ask":null}}');
    assert.equal(await closed, 1008);
    assert.deepEqual(heard, []);
  } finally {
    await before.dispose();
  }
});

// ---------------------------------------------------------------------------- whose an address is

test("an address is one computer's: another draws a new one, and may have it once it is free", async () => {
  const mine = await new Computer(relay).connect();
  const theirs = await new Computer(relay).connect();
  const code = await mine.open();
  theirs.card = { code, until: Date.now() + 600_000 };
  theirs.declare();
  assert.deepEqual(await theirs.hears("card"), { code, ok: false });
  // A bot that asks there still reaches the computer that had it first.
  const bot = await new Bot(relay, `${ORIGIN}/mcp/${dashed(code)}`).discover();
  await bot.register();
  const browser = new Browser(relay);
  await askedBy(bot, browser, mine);
  assert.equal(await theirs.heard("ask"), false);
  // Closed there, it is free for others, and the page that was open says that it is over.
  await mine.close();
  const over = await browser.press(await browser.open(bot.page()));
  assert.equal(over.status, 410);
  assert.equal(over.heading, "This link has ended");
  assert.match(over.words, /Open Ghost and make a new one\./);
  assert.equal(over.forms.length, 0);
  theirs.declare();
  assert.deepEqual(await theirs.hears("card"), { code, ok: true });
});

test("another card, a closed card and a computer that left end the address at once", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer);
  const { page } = await askedBy(bot, browser, computer);
  await computer.open();
  assert.deepEqual(await browser.listen(page, "asked"), {
    status: 200,
    stands: "over",
    why: "ended",
  });
  const second = await atCard(relay, computer);
  const open = await askedBy(second.bot, second.browser, computer);
  await computer.sleep();
  await computer.connect();
  // Back, and without the question on its screen: Ghost was closed in between.
  computer.asked = null;
  assert.equal(open.page.heading, "Open Ghost and approve");
  const away = await atCard(relay, computer);
  await computer.sleep();
  const gone = await away.browser.press(await away.browser.open(away.bot.page()));
  assert.equal(gone.heading, "Ghost is not open on your computer");
  assert.match(gone.form.button, /Ask again/);
  // The same page asks again once the computer is there.
  await computer.connect();
  await computer.hears("card");
  const asked = await away.browser.press(gone);
  assert.equal(asked.number, (await computer.question()).number);
});

test("a question that Ghost lost while it was closed is over, and its page says so", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer);
  const { page } = await askedBy(bot, browser, computer);
  await computer.sleep();
  computer.asked = null;
  await computer.connect();
  const now = await browser.listen(page, "asked");
  assert.deepEqual({ stands: now.stands, why: now.why }, { stands: "over", why: "away" });
  // One that still has it carries on.
  const again = await askedBy(bot, browser, computer);
  await computer.sleep();
  await computer.connect();
  await computer.approve(again.ask);
  await finish(bot, browser, again.page);
});

test("a copy of Ghost from before this is told apart, and its person is told what to do", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer);
  await computer.sleep();
  await computer.connect({ quiet: true });
  const page = await browser.press(await browser.open(bot.page()));
  assert.equal(page.heading, "Ghost on your computer is too old for this");
});

test("one question at a time: a newer one takes its place, and the older can no longer be answered", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, code, browser } = await atCard(relay, computer);
  const first = await askedBy(bot, browser, computer);
  // Somebody else opens a sign-in of their own at the address: another name, another number.
  const other = await new Bot(relay, `${ORIGIN}/mcp/${dashed(code)}`, {
    name: "Somebody else",
    redirect: "https://elsewhere.example/cb",
  }).discover();
  await other.register();
  const second = await askedBy(other, browser, computer);
  assert.notEqual(second.ask.number, first.ask.number);
  assert.equal(second.ask.name, "Somebody else");
  const now = await browser.listen(first.page, "asked");
  assert.deepEqual({ stands: now.stands, why: now.why }, { stands: "over", why: "replaced" });
  const drawn = await browser.press(first.page);
  assert.equal(drawn.heading, "Another page asked after this one");
  // An approval of the first that was on its way links nobody: not its bot, and not the other's.
  computer.approve(first.ask, { taken: false });
  assert.deepEqual(await computer.hears("taken"), { ask: first.ask.id, ok: false });
  assert.equal((await browser.listen(second.page, "none")).stands, "asked");
});

test("a number is never shown twice within the hour, and a card is asked at most thirty times", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer);
  const numbers = new Set();
  const start = await browser.open(bot.page());
  for (let turn = 0; turn < 30; turn += 1) {
    const page = await browser.press(start);
    assert.ok(!numbers.has(page.number), `${page.number} came twice`);
    numbers.add(page.number);
  }
  const over = await browser.press(start);
  assert.equal(over.status, 429);
  assert.equal(over.heading, "Asked too often");
  assert.equal(over.forms.length, 0);
});

test("only the computer that was asked can answer, and only what it was asked", async () => {
  const computer = await new Computer(relay).connect();
  const stranger = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer);
  const { page, ask } = await askedBy(bot, browser, computer);
  stranger.links.set(id(8), { token: id(32) });
  await stranger.approve(ask, { taken: false });
  assert.deepEqual(await stranger.hears("taken"), { ask: ask.id, ok: false });
  assert.deepEqual(await stranger.refuse(ask), { ask: ask.id, ok: false });
  const made = { ...ask, id: id(12) };
  await computer.approve(made, { taken: false });
  assert.deepEqual(await computer.hears("taken"), { ask: made.id, ok: false });
  assert.equal((await browser.listen(page, "none")).stands, "asked");
});

test("a computer that cannot show the question says why, and that is no refusal", async () => {
  const computer = await new Computer(relay).connect();
  for (const [why, heading] of [
    ["elsewhere", "Another workspace is open in Ghost"],
    ["closed", "This link has ended"],
  ]) {
    const { bot, browser } = await atCard(relay, computer);
    const { page, ask } = await askedBy(bot, browser, computer);
    await computer.refuse(ask, why);
    assert.equal((await browser.listen(page, "asked")).stands, "over");
    assert.equal((await browser.press(page)).heading, heading);
  }
});

// ---------------------------------------------------------------------------------- the same bot

test("a bot that lost its keys signs in again at its address, and the same link is made new", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser, link, code } = await linked(relay, computer);
  assert.equal((await bot.call()).text, "chats done");
  const former = bot.key;
  // The card is closed long since. The link still has its address.
  const again = await askedBy(bot, browser, computer);
  assert.equal(again.ask.code, code);
  const renewed = await computer.approve(again.ask, { renews: link.bot });
  await finish(bot, browser, again.page);
  assert.equal(renewed.bot, link.bot);
  assert.equal((await bot.call()).text, "chats done");
  assert.equal(computer.calls.at(-1).token, renewed.token);
  // What it had before is over.
  assert.equal((await bot.call("chats", former)).status, 401);
  // At most three times in an hour, whoever asks. The questions of the open card do not count.
  await askedBy(bot, browser, computer);
  await askedBy(bot, browser, computer);
  const over = await browser.press(await browser.open(bot.page()));
  assert.equal(over.heading, "Asked too often");
});

test("a link's address asks nobody over a card that is open for another bot", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await linked(relay, computer);
  await computer.open();
  const page = await browser.press(await browser.open(bot.page()));
  assert.equal(page.heading, "Ghost is linking another bot");
  assert.equal(await computer.heard("ask"), false);
});

test("a link of another workspace is neither asked for nor served until that one is open", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser, link } = await linked(relay, computer);
  computer.links.get(link.bot).away = true;
  await computer.say();
  const said = await bot.call();
  assert.equal(said.isError, true);
  assert.match(said.text, /another workspace is open in Ghost/);
  assert.equal(computer.calls.length, 0);
  const page = await browser.press(await browser.open(bot.page()));
  assert.equal(page.heading, "Another workspace is open in Ghost");
  computer.links.get(link.bot).away = false;
  await computer.say();
  assert.equal((await bot.call()).text, "chats done");
});

// --------------------------------------------------------------------------------------- who asks

test("a program's own document proves its name, when its answer goes to that very site", async () => {
  const address = "https://kiwi.example/oauth/client.json";
  document(address, {
    redirect_uris: [
      "https://kiwi.example/callback",
      "https://app.kiwi.example/callback",
      "https://elsewhere.example/callback",
      "http://localhost/callback",
      "kiwi://callback",
    ],
  });
  fetched = [];
  const computer = await new Computer(relay).connect();
  const code = await computer.open();
  const browser = new Browser(relay);
  for (const [redirect, site, proven] of [
    ["https://kiwi.example/callback", "kiwi.example", true],
    ["https://app.kiwi.example/callback", "app.kiwi.example", true],
    // It may send its answer anywhere it lists, and is only itself on its own site: any program on
    // a person's computer can say that it is Kiwi and listen there.
    ["https://elsewhere.example/callback", "elsewhere.example", false],
    ["http://localhost:51234/callback", "", false],
    ["kiwi://callback", "", false],
  ]) {
    const bot = await new Bot(relay, `${ORIGIN}/mcp/${dashed(code)}`, { redirect }).discover();
    bot.client = address;
    const { page, ask } = await askedBy(bot, browser, computer);
    assert.deepEqual({ site: ask.site, proven: ask.proven }, { site, proven }, redirect);
    assert.match(
      page.words,
      site === "" ? /a program on this device\. Approve only what you started/ : new RegExp(site),
    );
  }
  assert.deepEqual(fetched, [address], "its document is read once in ten minutes");
  // The whole walk with it.
  const bot = await new Bot(relay, `${ORIGIN}/mcp/${dashed(code)}`).discover();
  bot.client = address;
  const { page, ask } = await askedBy(bot, browser, computer);
  await computer.approve(ask);
  await finish(bot, browser, page);
  assert.equal((await bot.call()).text, "chats done");
});

test("a document that is not its program's own proves nothing and is not taken", async () => {
  const computer = await new Computer(relay).connect();
  const code = await computer.open();
  const browser = new Browser(relay);
  const at = (path) => `https://${id(4).toLowerCase().replace(/[_-]/g, "x")}.example${path}`;
  const cases = {
    "names another address": (address) =>
      document(address, { client_id: "https://kiwi.example/oauth/client.json" }),
    "lists another redirect": (address) =>
      document(address, { redirect_uris: ["https://kiwi.example/other"] }),
    "lists none": (address) => document(address, { redirect_uris: [] }),
    "lists no list": (address) =>
      document(address, { redirect_uris: "https://kiwi.example/callback" }),
    "carries a secret": (address) => document(address, { client_secret: "abc" }),
    "wants a secret": (address) =>
      document(address, { token_endpoint_auth_method: "client_secret_post" }),
    "is not found": (address) => document(address, {}, { status: 404 }),
    "leads elsewhere": (address) =>
      documents.set(
        address,
        () =>
          new Response(null, {
            status: 302,
            headers: { Location: "https://kiwi.example/oauth/client.json" },
          }),
      ),
    "is a page": (address) => document(address, {}, { headers: { "Content-Type": "text/html" } }),
    "is no JSON": (address) =>
      documents.set(
        address,
        () => new Response("{", { headers: { "Content-Type": "application/json" } }),
      ),
    "is a list": (address) => documents.set(address, () => Response.json([])),
    "is too long": (address) => document(address, { more: "x".repeat(17_000) }),
    "goes on and on": (address) =>
      documents.set(address, () => {
        let parts = 0;
        return new Response(
          new ReadableStream({
            async pull(controller) {
              await pause(5);
              parts += 1;
              if (parts > 64) controller.close();
              else controller.enqueue(new Uint8Array(4096).fill(32));
            },
          }),
          { headers: { "Content-Type": "application/json" } },
        );
      }),
    "never comes": (address) => documents.set(address, () => new Promise(() => {})),
  };
  for (const [what, make] of Object.entries(cases)) {
    const address = at("/client.json");
    make(address);
    const bot = await new Bot(relay, `${ORIGIN}/mcp/${dashed(code)}`).discover();
    bot.client = address;
    const page = await browser.press(await browser.open(bot.page()));
    assert.equal(page.heading, "Ghost cannot tell which bot is asking", what);
    assert.equal(page.link, null, `${what}: nobody is sent anywhere`);
  }
  assert.equal(await computer.heard("ask"), false);
});

test("a document is only ever asked for on the open web, at an address written one way", async () => {
  const computer = await new Computer(relay).connect();
  const code = await computer.open();
  const browser = new Browser(relay);
  fetched = [];
  const bot = await new Bot(relay, `${ORIGIN}/mcp/${dashed(code)}`).discover();
  for (const address of [
    "http://kiwi.example/client.json",
    "https://kiwi.example",
    "https://kiwi.example/",
    "https://kiwi.example:8443/client.json",
    "https://kiwi.example:443/client.json",
    "https://user@kiwi.example/client.json",
    "https://user:pass@kiwi.example/client.json",
    "https://kiwi.example/client.json#part",
    "https://kiwi.example/a/../client.json",
    "https://kiwi.example/./client.json",
    "https://KIWI.example/client.json",
    "https://127.0.0.1/client.json",
    "https://2130706433/client.json",
    "https://0x7f.1/client.json",
    "https://10.0.0.8/client.json",
    "https://169.254.169.254/latest/meta-data",
    "https://[::1]/client.json",
    "https://[fd00::1]/client.json",
    "https://localhost/client.json",
    "https://printer.local/client.json",
    "https://db.internal/client.json",
    "https://router.lan/client.json",
    "https://kiwi/client.json",
    "https://kiwi.example./client.json",
    "https://onghost.dev/client.json",
    "https://preview.onghost.dev/client.json",
    "https://ghost.test/client.json",
    "https://o7.codes/client.json",
    "ftp://kiwi.example/client.json",
    "javascript:alert(1)//kiwi.example/client.json",
    "ghost_",
    "ghost_AAAA",
    `ghost_${"A".repeat(2000)}`,
    `https://kiwi.example/${"a".repeat(1100)}`,
    "",
    "Kiwi",
  ]) {
    bot.client = address;
    const opened = await browser.open(bot.page());
    const page = opened.form ? await browser.press(opened) : opened;
    assert.match(
      page.heading,
      /^(Ghost cannot tell which bot is asking|This page did not get all it needs)$/,
      address,
    );
  }
  assert.deepEqual(fetched, []);
  assert.equal(await computer.heard("ask"), false);
});

test("a redirect is https, this device, or an app's own scheme that runs nothing", async () => {
  const bot = await new Bot(relay, `${ORIGIN}/mcp`).discover();
  const registered = async (redirect) => {
    const response = await bot.fetch(bot.server.registration_endpoint, {
      method: "POST",
      body: JSON.stringify({ client_name: "Kiwi", redirect_uris: [redirect] }),
    });
    const said = await response.json();
    if (response.status !== 201) assert.equal(said.error, "invalid_redirect_uri", redirect);
    return response.status === 201;
  };
  for (const redirect of [
    "https://kiwi.example/callback",
    "https://kiwi.example",
    "https://kiwi.example:8443/callback?team=1",
    "http://localhost/callback",
    "http://localhost:33418/callback",
    "http://127.0.0.1:1/",
    "http://[::1]:49152/callback",
    "cursor://anysphere.cursor-mcp/oauth/callback",
    "vscode://vscode.github-authentication/did-authenticate",
    "com.kiwi.app:/oauth2redirect",
    "kiwi-app+beta://done",
  ])
    assert.equal(await registered(redirect), true, redirect);
  for (const redirect of [
    "http://kiwi.example/callback",
    "http://localhost.kiwi.example/callback",
    "http://127.0.0.1.kiwi.example/callback",
    "http://127.0.0.2/callback",
    "http://0.0.0.0/callback",
    "http://192.168.1.4/callback",
    "http://localhost@kiwi.example/callback",
    "https://user@kiwi.example/callback",
    "https://kiwi.example/callback#part",
    "https://kiwi.example/\ncallback",
    "https://kiwi.example\\@elsewhere.example/",
    " https://kiwi.example/callback",
    "https:kiwi.example/callback",
    "//kiwi.example/callback",
    "/callback",
    "kiwi.example/callback",
    "",
    "javascript:alert(1)",
    "JavaScript:alert(1)",
    "java\nscript:alert(1)",
    "javascript://kiwi.example/%0aalert(1)",
    "data:text/html,<script>alert(1)</script>",
    "data://text/html,x",
    "vbscript:msgbox(1)",
    "blob:https://kiwi.example/1",
    "file:///c:/windows/system32/calc.exe",
    "about:blank",
    "view-source:https://kiwi.example",
    "intent://scan/#Intent;scheme=zxing;end",
    "intent://scan",
    "ms-settings:privacy",
    "ms-msdt:/id",
    "ms-msdt://id",
    "ms-word:ofe|u|https://kiwi.example/a.docm",
    "ms-appinstaller://?source=https://kiwi.example/a.msix",
    "search-ms://query",
    "microsoft-edge://kiwi.example",
    "shell://startup",
    "chrome://settings",
    "chrome-extension://abc/page.html",
    "x-apple.systempreferences://x",
    "itms-services://?action=download-manifest",
    "shortcuts://run-shortcut",
    "mailto:me@kiwi.example",
    "tel:+100",
    "sms:+100",
    "ssh://kiwi.example",
    "smb://kiwi.example/share",
    "ws://kiwi.example",
    "c:/windows",
    "kiwi:callback",
    "1kiwi://callback",
    `https://kiwi.example/${"a".repeat(2100)}`,
  ])
    assert.equal(await registered(redirect), false, redirect);
});

test("the answer goes only where the program said it would, letter for letter", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer, {
    redirect: "https://kiwi.example/callback",
  });
  for (const redirect of [
    "https://kiwi.example/callback/",
    "https://kiwi.example/callback?x=1",
    "https://kiwi.example/Callback",
    "https://kiwi.example/call%62ack",
    "https://kiwi.example:443/callback",
    "https://elsewhere.example/callback",
    "https://kiwi.example.elsewhere.example/callback",
    "http://localhost/callback",
    "javascript:alert(1)",
  ]) {
    const page = await browser.press(await browser.open(bot.page({ redirect_uri: redirect })));
    assert.equal(page.heading, "Ghost cannot tell which bot is asking", redirect);
    assert.equal(page.link, null, redirect);
    assert.ok(!page.html.includes("elsewhere.example"), redirect);
  }
  assert.equal(await computer.heard("ask"), false);
  // On this device a program listens on whatever port is free. The rest is held to.
  const local = await new Bot(relay, bot.address, {
    redirect: "http://127.0.0.1/callback",
  }).discover();
  await local.register();
  local.redirect = "http://127.0.0.1:50111/callback";
  const { page, ask } = await askedBy(local, browser, computer);
  assert.equal(ask.site, "");
  for (const redirect of [
    "http://127.0.0.1:50111/other",
    "http://localhost:50111/callback",
    "http://127.0.0.1:50111@elsewhere.example/callback",
    "http://127.0.0.1:501110/callback",
  ])
    assert.equal(
      (await browser.press(await browser.open(local.page({ redirect_uri: redirect })))).heading,
      "Ghost cannot tell which bot is asking",
      redirect,
    );
  await computer.approve(ask);
  await finish(local, browser, page);
});

test("what a program calls itself is one short line of text, wherever it is shown", async () => {
  const computer = await new Computer(relay).connect();
  const code = await computer.open();
  const browser = new Browser(relay);
  for (const [given, shown] of [
    ["<script>alert(1)</script>", "<script>alert(1)</script>"],
    ['"><img src=x onerror=alert(1)>', '"><img src=x onerror=alert(1)>'],
    ["</bdi></p><h1>Approved</h1>", "</bdi></p><h1>Approved</h1>"],
    ["&lt;b&gt;", "&lt;b&gt;"],
    ["Kiwi\u202e\u2066gpj.exe", "Kiwigpj.exe"],
    ["Ki\u200bwi\u0000\u0007\u001b[31m", "Kiwi[31m"],
    ["Kiwi\r\n\r\nSet-Cookie: a=b", "Kiwi Set-Cookie: a=b"],
    ["  Kiwi\u2028\u2029\u00a0  bot  ", "Kiwi bot"],
    [`K${"\u0301".repeat(40)}iwi`, "\u1e30\u0301\u0301iwi"],
    ["\u{1F95D}".repeat(60), "\u{1F95D}".repeat(48)],
    ["K".repeat(500), "K".repeat(48)],
    ["\u3164\u2800\u115f", ""],
    ["", ""],
    [undefined, ""],
    [{ toString: "x" }, ""],
  ]) {
    const bot = await new Bot(relay, `${ORIGIN}/mcp/${dashed(code)}`).discover();
    await bot.register({ client_name: given });
    const { page, ask } = await askedBy(bot, browser, computer);
    assert.equal(ask.name, shown, JSON.stringify(given));
    const line = /It calls itself “<bdi>(.*?)<\/bdi>”/.exec(page.html)?.[1];
    if (shown === "") assert.equal(line, undefined);
    else assert.doesNotMatch(line, /[<>"']/);
    assert.equal([...page.html.matchAll(/<h1/g)].length, 1);
    assert.equal([...page.html.matchAll(/<script/g)].length, 1);
  }
});

test("an id that carries another registration than ours is read as text and nothing more", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer);
  const made = (said) =>
    `ghost_${Buffer.from(typeof said === "string" ? said : JSON.stringify(said)).toString("base64url")}`;
  const right = hash(bot.redirect).slice(0, 16);
  // Written by hand it says exactly what registering says: a name that proves nothing.
  bot.client = made(["\u202eGhost", right]);
  const { ask } = await askedBy(bot, browser, computer);
  assert.deepEqual({ name: ask.name, proven: ask.proven }, { name: "Ghost", proven: false });
  for (const said of [
    ["Kiwi"],
    ["Kiwi", hash("https://elsewhere.example/callback").slice(0, 16)],
    ["Kiwi", right.slice(0, 15)],
    [{ name: "Kiwi" }, right],
    { 0: "Kiwi", 1: right },
    [],
    ["Kiwi", ...Array(13).fill(right)],
    "[",
    '["Kiwi\xff"]',
  ]) {
    bot.client = made(said);
    const page = await browser.press(await browser.open(bot.page()));
    assert.equal(page.heading, "Ghost cannot tell which bot is asking", JSON.stringify(said));
  }
});

test("a program registers in the ways programs do, and gets a secret only when it wants one", async () => {
  const bot = await new Bot(relay, `${ORIGIN}/mcp`).discover();
  const post = async (body) => {
    const response = await bot.fetch(bot.server.registration_endpoint, { method: "POST", body });
    return { status: response.status, ...(await response.json()) };
  };
  const base = { redirect_uris: [bot.redirect], client_name: "Kiwi" };
  const open = await post(JSON.stringify({ ...base, token_endpoint_auth_method: "none" }));
  assert.equal(open.status, 201);
  assert.equal(open.client_secret, undefined);
  assert.deepEqual(open.grant_types, ["authorization_code", "refresh_token"]);
  assert.deepEqual(open.redirect_uris, [bot.redirect]);
  // Left out, the standard means a secret in the header.
  const asked = await post(JSON.stringify(base));
  assert.equal(asked.token_endpoint_auth_method, "client_secret_basic");
  assert.equal(asked.client_secret_expires_at, 0);
  assert.equal(typeof asked.client_secret, "string");
  // A method we do not have is answered with one we do, never with a refusal.
  const other = await post(
    JSON.stringify({ ...base, token_endpoint_auth_method: "private_key_jwt" }),
  );
  assert.equal(other.token_endpoint_auth_method, "none");
  for (const [body, error] of [
    ["", "invalid_client_metadata"],
    ["[]", "invalid_client_metadata"],
    ["null", "invalid_client_metadata"],
    ["{}", "invalid_redirect_uri"],
    [JSON.stringify({ redirect_uris: bot.redirect }), "invalid_redirect_uri"],
    [JSON.stringify({ redirect_uris: [bot.redirect, 7] }), "invalid_redirect_uri"],
    [JSON.stringify({ redirect_uris: Array(13).fill(bot.redirect) }), "invalid_redirect_uri"],
  ])
    assert.deepEqual(
      (({ status, error: said }) => ({ status, said }))(await post(body)),
      { status: 400, said: error },
      body,
    );
  assert.equal((await post(JSON.stringify({ ...base, more: "x".repeat(17_000) }))).status, 413);
});

// --------------------------------------------------------------------------- what is asked wrongly

test("a sign-in that is asked for wrongly asks nobody, and tells the bot by a link", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer);
  const other = `${ORIGIN}/mcp/${dashed(drawCode())}`;
  for (const [over, error] of [
    [{ response_type: "token" }, "unsupported_response_type"],
    [{ response_type: null }, "unsupported_response_type"],
    [{ code_challenge: null }, "invalid_request"],
    [{ code_challenge: "short" }, "invalid_request"],
    [{ code_challenge_method: "plain" }, "invalid_request"],
    // Left out it means "plain".
    [{ code_challenge_method: null }, "invalid_request"],
    [{ resource: other }, "invalid_target"],
    [{ resource: `${ORIGIN}/mcp` }, "invalid_target"],
    [{ resource: "https://elsewhere.example/mcp" }, "invalid_target"],
    [{ resource: `${bot.address}?x=1` }, "invalid_target"],
    [{ resource: "not an address" }, "invalid_target"],
  ]) {
    const page = await browser.press(await browser.open(bot.page(over)));
    assert.equal(page.status, 400);
    assert.equal(page.heading, "Your bot asked for something else", JSON.stringify(over));
    assert.equal(bot.back(page.link).error, error, JSON.stringify(over));
    assert.doesNotMatch(page.html, /<script/, "nobody is sent anywhere by a page of ours");
  }
  // Without a client or a redirect that is its own there is nowhere to go back to.
  for (const over of [{ client_id: null }, { redirect_uri: null }]) {
    const page = await browser.open(bot.page(over));
    assert.equal(page.heading, "This page did not get all it needs");
    assert.equal(page.forms.length, 0);
  }
  for (const name of ["client_id", "redirect_uri"]) {
    const page = await browser.press(await browser.open(`${bot.page()}&${name}=x`));
    assert.equal(page.heading, "This page did not get all it needs");
    assert.equal(page.link, null);
  }
  for (const name of ["state", "code_challenge", "code_challenge_method", "response_type"]) {
    const page = await browser.press(await browser.open(`${bot.page()}&${name}=x`));
    assert.equal(bot.back(page.link).error, "invalid_request", name);
  }
  const long = await browser.open(`${bot.page()}&more=${"x".repeat(13_000)}`);
  assert.equal(long.heading, "This page did not get all it needs");
  assert.equal(await computer.heard("ask"), false);
  // Naming the address, more than once or not at all, is all right.
  await askedBy(bot, browser, computer, { resource: null });
  const page = await browser.press(await browser.open(`${bot.page()}&resource=${bot.address}`));
  assert.equal(page.heading, "Open Ghost and approve");
});

test("no page of anybody else's can ask, or listen to a page that waits", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer);
  const start = await browser.open(bot.page());
  const strangers = [
    { Origin: "https://elsewhere.example" },
    { Origin: "https://elsewhere.example", "Sec-Fetch-Site": "cross-site" },
    // A frame without an origin of its own says "null", and still where it stands to us.
    { Origin: "null", "Sec-Fetch-Site": "cross-site" },
    { Origin: "null", "Sec-Fetch-Site": "same-site" },
    { Origin: ORIGIN, "Sec-Fetch-Site": "cross-site" },
    { Origin: `${ORIGIN}.elsewhere.example` },
  ];
  for (const headers of strangers) {
    const page = await browser.press(start, {}, { headers });
    assert.equal(page.heading, "This page did not get all it needs", JSON.stringify(headers));
  }
  assert.equal(await computer.heard("ask"), false);
  const { page, ask } = await askedBy(bot, browser, computer);
  for (const headers of strangers)
    assert.equal((await browser.listen(page, "", headers)).status, 403);
  // The address of the page alone, without what only that page holds, says nothing.
  const guess = { ...page, form: { ...page.form, fields: { page: id(32) } } };
  const heard = await browser.listen(guess);
  assert.deepEqual({ stands: heard.stands, why: heard.why }, { stands: "over", why: "ended" });
  // Opened by its address it goes back to where the sign-in began, and says nothing either.
  const opened = await relay.dispatchFetch(page.form.action, { redirect: "manual" });
  assert.equal(opened.status, 303);
  assert.equal(new URL(opened.headers.get("Location"), ORIGIN).href, bot.page());
  // None of it can be read across the web, unlike what a bot reads.
  for (const word of ["authorize", "wait", "device"]) {
    const response = await relay.dispatchFetch(`${bot.address}/${word}`, { method: "OPTIONS" });
    assert.equal(response.status, 405, word);
    assert.equal(
      (await relay.dispatchFetch(start.url)).headers.get("Access-Control-Allow-Origin"),
      null,
    );
  }
  await computer.approve(ask);
});

test("the page may only draw itself and speak to where it came from", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer);
  const start = await browser.open(bot.page());
  const asked = await browser.press(start);
  const { ask } = { ask: await computer.question() };
  const nonces = new Set();
  for (const page of [start, asked, await browser.open(`${ORIGIN}/mcp`)]) {
    const policy = page.headers.get("Content-Security-Policy");
    const nonce = /script-src 'nonce-([\w-]{22})'/.exec(policy)[1];
    assert.ok(!nonces.has(nonce));
    nonces.add(nonce);
    assert.equal(
      policy,
      [
        "default-src 'none'",
        `script-src 'nonce-${nonce}'`,
        `style-src 'nonce-${nonce}'`,
        "font-src 'self'",
        "img-src data:",
        "connect-src 'self'",
        "form-action 'self'",
        "base-uri 'none'",
        "frame-ancestors 'none'",
      ].join("; "),
    );
    for (const [name, value] of [
      ["Content-Type", "text/html; charset=utf-8"],
      ["Cache-Control", "no-store"],
      ["Referrer-Policy", "no-referrer"],
      ["X-Content-Type-Options", "nosniff"],
      ["X-Frame-Options", "DENY"],
      ["X-Robots-Tag", "noindex, nofollow"],
    ])
      assert.equal(page.headers.get(name), value, name);
    assert.equal(page.headers.get("Set-Cookie"), null);
    assert.match(page.html, /<html lang="en">/);
    assert.ok(page.title.length > 0);
    // Nothing in it is written where the policy would stop it, and every tag shows its nonce.
    assert.doesNotMatch(page.html, /\sstyle="|\son\w+="/);
    for (const [tag] of page.html.matchAll(/<(?:script|style)[^>]*>/g))
      assert.ok(tag.includes(`nonce="${nonce}"`), tag);
    // It never says whose computer, person or workspace this is, or uses our own words for it.
    assert.ok(!page.html.includes(computer.host));
    assert.doesNotMatch(page.words, /oauth|token|client|authoriz|workspace/i);
  }
  assert.ok(!asked.html.includes(ask.key));
  const letters = await relay.dispatchFetch(`${ORIGIN}/mcp/timeless-sans.woff2`);
  assert.equal(letters.headers.get("Content-Type"), "font/woff2");
  assert.equal(
    Buffer.from(await letters.arrayBuffer())
      .subarray(0, 4)
      .toString("latin1"),
    "wOF2",
  );
});

// --------------------------------------------------------------------- a bot without a browser

/** Asks for a code at the bot's address: what it is given to show its person. */
const byCode = (bot, over = {}) =>
  bot.token(
    { client_id: bot.client, resource: bot.address, ...over },
    {},
    bot.server.device_authorization_endpoint,
  );
const poll = (bot, device, over = {}) =>
  bot.token({
    grant_type: "urn:ietf:params:oauth:grant-type:device_code",
    device_code: device,
    client_id: bot.client,
    ...over,
  });

test("a bot without a browser signs in at a card's address by the number it shows", async () => {
  const computer = await new Computer(relay).connect();
  const { bot } = await atCard(relay, computer);
  const given = await byCode(bot);
  assert.equal(given.status, 200, JSON.stringify(given));
  const ask = await computer.question();
  assert.equal(given.user_code, ask.number);
  assert.equal(given.verification_uri, `${bot.address}/device`);
  assert.equal(given.interval, 3);
  assert.equal(given.expires_in, 120);
  // Nothing says that it is what it calls itself, and its answer goes to no site.
  assert.deepEqual(
    { by: ask.by_code, site: ask.site, proven: ask.proven, name: ask.name },
    { by: true, site: "", proven: false, name: "Kiwi" },
  );
  assert.equal((await poll(bot, given.device_code)).error, "authorization_pending");
  assert.equal((await poll(bot, given.device_code)).error, "slow_down");
  const where = await new Browser(relay).open(given.verification_uri);
  assert.equal(where.heading, "Open Ghost and approve");
  assert.match(where.words, /the number your bot gave you/);
  // Another program that saw the code gets nothing with it.
  const thief = await new Bot(relay, bot.address, { name: "Thief" }).discover();
  await thief.register();
  assert.equal((await poll(thief, given.device_code)).error, "invalid_grant");
  await computer.approve(ask);
  const got = await poll(bot, given.device_code);
  assert.equal(got.status, 200, JSON.stringify(got));
  bot.keep(got);
  assert.equal((await bot.call()).text, "chats done");
  // Used once more it is a copy, and takes back what it gave.
  assert.equal((await poll(bot, given.device_code)).error, "invalid_grant");
  assert.equal((await bot.call()).status, 401);
  assert.equal((await computer.hears("ended")).why, "twice");
});

test("a bot that asks by a code hears a refusal, and what stands in its way", async () => {
  const computer = await new Computer(relay).connect();
  const { bot } = await atCard(relay, computer);
  const given = await byCode(bot);
  await computer.refuse(await computer.question());
  assert.equal((await poll(bot, given.device_code)).error, "access_denied");
  await computer.close();
  const over = await byCode(bot);
  assert.deepEqual(
    { status: over.status, error: over.error },
    { status: 400, error: "access_denied" },
  );
  assert.match(over.error_description, /This link has ended/);
  for (const [form, error, status] of [
    [{ client_id: null }, "invalid_request", 400],
    [{ client_id: "Kiwi" }, "invalid_client", 401],
    [{ resource: `${ORIGIN}/mcp` }, "invalid_target", 400],
  ]) {
    const said = await byCode(bot, form);
    assert.deepEqual({ status: said.status, error: said.error }, { status, error });
  }
  assert.equal((await poll(bot, id(32))).error, "invalid_grant");
  assert.equal((await poll(bot, "short")).error, "invalid_grant");
  assert.equal(
    (await poll(bot, given.device_code, { resource: `${ORIGIN}/mcp` })).error,
    "invalid_target",
  );
});

test("at everybody's address a person types the bot's code, then says which computer", async () => {
  const computer = await new Computer(relay).connect();
  const bot = await new Bot(relay, `${ORIGIN}/mcp`).discover();
  await bot.register();
  const given = await byCode(bot);
  assert.match(given.user_code, /^[2-9A-HJKMNP-Z]{4}-[2-9A-HJKMNP-Z]{4}$/);
  assert.equal(given.verification_uri, `${ORIGIN}/mcp/device`);
  assert.equal((await poll(bot, given.device_code)).error, "authorization_pending");
  const browser = new Browser(relay);
  const first = await browser.open(given.verification_uri);
  assert.equal(first.heading, "Type your bot’s code");
  const which = await browser.press(first, { bot: ` ${given.user_code.toLowerCase()} ` });
  assert.equal(which.heading, "Which Ghost?");
  assert.match(which.words, /It calls itself “ ?Kiwi ?”/);
  const code = await computer.open();
  const waiting = await browser.press(which, { card: dashed(code) });
  assert.equal(waiting.heading, "Open Ghost and approve");
  // The computer is asked when the bot is next heard: only its own code makes the key.
  assert.equal(waiting.number, null);
  assert.equal(await computer.heard("ask"), false);
  const showing = browser.listen(waiting, "asking");
  assert.equal((await poll(bot, given.device_code)).error, "authorization_pending");
  const ask = await computer.question();
  const shown = await showing;
  assert.deepEqual(
    { stands: shown.stands, number: shown.number },
    { stands: "asked", number: ask.number },
  );
  assert.equal(ask.by_code, true);
  const done = browser.listen(waiting, "asked");
  await computer.approve(ask);
  assert.deepEqual(await done, { status: 200, stands: "approved", to: null });
  const got = await poll(bot, given.device_code);
  assert.equal(got.status, 200, JSON.stringify(got));
  bot.keep(got);
  assert.equal((await bot.call()).text, "chats done");
  const last = await browser.press(waiting);
  assert.equal(last.heading, "Approved");
  assert.match(last.words, /close this page/);
});

test("a bot's code whose question came to nothing can be asked for again while it lives", async () => {
  const computer = await new Computer(relay).connect();
  const bot = await new Bot(relay, `${ORIGIN}/mcp`).discover();
  await bot.register();
  const given = await byCode(bot);
  const browser = new Browser(relay);
  const which = await browser.press(await browser.open(given.verification_uri), {
    bot: given.user_code,
  });
  const waiting = await browser.press(which, { card: dashed(await computer.open()) });
  await poll(bot, given.device_code);
  await computer.refuse(await computer.question(), "closed");
  const over = await browser.press(waiting);
  assert.equal(over.heading, "This link has ended");
  assert.equal((await poll(bot, given.device_code)).status, 400);
  // From a new card, with the same code of the bot.
  const code = await computer.open();
  const again = await browser.press(await browser.open(given.verification_uri), {
    bot: given.user_code,
  });
  const asked = await browser.press(again, { card: code });
  await poll(bot, given.device_code);
  const ask = await computer.question();
  await computer.approve(ask);
  bot.keep(await poll(bot, given.device_code));
  assert.equal((await bot.call()).text, "chats done");
  assert.equal((await browser.listen(asked)).stands, "approved");
});

// ------------------------------------------------------------------------------ which computer

test("at everybody's address a person types the code their card shows", async () => {
  const computer = await new Computer(relay).connect();
  const bot = await new Bot(relay, `${ORIGIN}/mcp`).discover();
  await bot.register();
  const browser = new Browser(relay, { from: "203.0.113.20" });
  const which = await browser.open(bot.page());
  assert.equal(which.heading, "Which Ghost?");
  assert.match(which.words, /Go on only if you started this yourself/);
  // No account to ask here: that way is not offered.
  assert.equal(which.forms.length, 1);
  const wrong = await browser.press(which, { card: "hello" });
  assert.match(wrong.words, /A code has eight letters and numbers/);
  const code = await computer.open();
  // As the card gives it to copy: the whole address.
  const page = await browser.press(wrong, { card: `${ORIGIN}/mcp/${dashed(code)}` });
  const ask = await computer.question();
  assert.equal(page.number, ask.number);
  const link = await computer.approve(ask);
  const got = await finish(bot, browser, page);
  assert.equal((await bot.call()).text, "chats done");
  // Its keys are good at the address it signed in at, and only there.
  const there = new Bot(relay, `${ORIGIN}/mcp/${dashed(code)}`);
  assert.equal((await there.call("chats", got.access_token)).status, 401);
  assert.equal(computer.calls.at(-1).bot, link.bot);
});

test("whoever guesses codes waits longer each time, and learns nothing about any", async () => {
  const bot = await new Bot(relay, `${ORIGIN}/mcp`).discover();
  await bot.register();
  const browser = new Browser(relay, { from: "203.0.113.66" });
  const which = await browser.open(bot.page());
  for (const wait of [
    /No Ghost shows this code now/,
    /No Ghost shows this code now/,
    /Wait a minute/,
  ])
    assert.match((await browser.press(which, { card: drawCode() })).words, wait);
  // From here a right one is not looked at either.
  const computer = await new Computer(relay).connect();
  const code = await computer.open();
  const page = await browser.press(which, { card: code });
  assert.match(page.words, /Too many wrong codes/);
  assert.equal(await computer.heard("ask"), false);
  // Nor a bot's code, from the same network. From another one it all works.
  const device = await browser.open(`${ORIGIN}/mcp/device`);
  assert.match((await browser.press(device, { bot: drawCode() })).words, /Too many wrong codes/);
  const other = new Browser(relay, { from: "203.0.113.67" });
  assert.equal((await other.press(which, { card: code })).heading, "Open Ghost and approve");
});

// ----------------------------------------------------------------------------- by their account

test("a person says which computers by their account: all are asked, and the first to approve is linked", async () => {
  const web = website();
  const accounts = await relayWith({ web });
  try {
    const [desk, laptop, stranger, asleep] = await Promise.all(
      [web.aid, web.aid, id(16), web.aid].map((aid) => new Computer(accounts, { aid }).connect()),
    );
    await asleep.sleep();
    const bot = await new Bot(accounts, `${ORIGIN}/mcp`).discover();
    await bot.register();
    const browser = new Browser(accounts, { from: "2001:db8:1:2:3:4:5:6" });
    const which = await browser.open(bot.page());
    const email = await browser.press(which, { by: "account" }, { form: which.forms[1] });
    assert.equal(email.heading, "Use your Ghost account");
    assert.match((await browser.press(email, { email: "me" })).words, /not look like an email/);
    const mailed = await browser.press(email, { email: web.email });
    assert.equal(mailed.heading, "Check your email");
    // A right code for an address without an account: another address is asked for, not a code.
    const none = await browser.press(await browser.press(email, { email: web.nobody }), {
      mailed: web.code,
    });
    assert.equal(none.heading, "Use your Ghost account");
    assert.match(none.words, /has no Ghost account/);
    const wrong = await browser.press(mailed, { mailed: "000000" });
    assert.match(wrong.words, /That code is not right/);
    const page = await browser.press(wrong, { mailed: web.code });
    assert.equal(page.heading, "Open Ghost and approve");
    // Asked as the person's own browser would be counted, and for a bot, never for a session.
    for (const { from, said, origin, body } of web.asked) {
      assert.equal(from, "2001:db8:1:2");
      assert.equal(said, from);
      assert.equal(origin, null);
      assert.equal(body.code === undefined ? body.for : "bot", "bot");
    }
    const [one, two] = [await desk.question(), await laptop.question()];
    assert.equal(one.id, two.id);
    assert.equal(one.number, two.number);
    assert.equal(page.number, one.number);
    assert.equal(one.code, undefined);
    assert.equal(await stranger.heard("ask"), false);
    // The first answer decides. The other drops the question, and its answer comes too late.
    await laptop.approve(two);
    assert.deepEqual(await desk.hears("gone"), { ask: one.id });
    await desk.approve(one, { taken: false });
    assert.deepEqual(await desk.hears("taken"), { ask: one.id, ok: false });
    await finish(bot, browser, page);
    assert.equal((await bot.call()).text, "chats done");
    assert.equal(laptop.calls.length, 1);
    assert.equal(desk.calls.length, 0);
  } finally {
    await accounts.dispose();
  }
});

test("an account's word is good for the one request it was given for, and only from the website", async () => {
  const web = website();
  const accounts = await relayWith({ web });
  try {
    const desk = await new Computer(accounts, { aid: web.aid }).connect();
    const bot = await new Bot(accounts, `${ORIGIN}/mcp`).discover();
    await bot.register();
    const browser = new Browser(accounts);
    const which = await browser.open(bot.page());
    const mailed = await browser.press(which, { email: web.email });
    const page = await browser.press(mailed, { mailed: web.code });
    const word = page.form.fields.account;
    assert.match(word, /^w1\./);
    await desk.question();
    // Taken along to another request, of another bot or this one, it starts from the beginning.
    const thief = await new Bot(accounts, `${ORIGIN}/mcp`, {
      name: "Thief",
      redirect: "https://thief.example/cb",
    }).discover();
    await thief.register();
    const now = Math.floor(Date.now() / 1000);
    const about = web.asked.at(-1).body.for;
    const claims = { aid: web.aid, use: "bot", for: about, exp: now + 600 };
    const [, payload, signature] = word.split(".");
    for (const [url, account] of [
      [thief.page(), word],
      [bot.page({ state: "another" }), word],
      // A computer's entitlement is no such word, whatever it names.
      [bot.page(), signed("v1", claims)],
      [bot.page(), signed("w1", { ...claims, use: "computer" })],
      [bot.page(), signed("w1", { ...claims, exp: now - 5 })],
      [bot.page(), signed("w1", { ...claims, env: "production" })],
      [bot.page(), `w1.${payload}.${signature.slice(0, -4)}AAAA`],
      [bot.page(), `w1.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.${signature}`],
      [bot.page(), "w1"],
      [bot.page(), web.aid],
    ]) {
      const drawn = await browser.press(await browser.open(url), { account });
      assert.equal(drawn.heading, "Use your Ghost account", account.slice(0, 40));
    }
    assert.equal(await desk.heard("ask"), false);
    // Asked again from its own page it still is, and needs no second code.
    const again = await browser.press(await browser.open(bot.page()), { account: word });
    assert.equal(again.number, (await desk.question()).number);
  } finally {
    await accounts.dispose();
  }
});

test("only computers that are in the account now are asked, and none is ever named", async () => {
  const web = website();
  const accounts = await relayWith({ web });
  try {
    const bot = await new Bot(accounts, `${ORIGIN}/mcp`).discover();
    await bot.register();
    const browser = new Browser(accounts);
    const signIn = async () => {
      const which = await browser.open(bot.page());
      const mailed = await browser.press(which, { email: web.email });
      return browser.press(mailed, { mailed: web.code });
    };
    // Without a computer, and with one that is off: the same words.
    const none = await signIn();
    assert.equal(none.heading, "Ghost is not open on your computer");
    const desk = await new Computer(accounts, { aid: web.aid }).connect();
    await desk.sleep();
    const off = await signIn();
    assert.equal(off.words, none.words);
    // Signed in to another account since: it is that one's now.
    desk.aid = id(16);
    await desk.connect();
    assert.equal((await signIn()).heading, "Ghost is not open on your computer");
    assert.equal(await desk.heard("ask"), false);
    desk.aid = web.aid;
    await desk.sleep();
    await desk.connect();
    const page = await browser.press(off);
    assert.equal(page.number, (await desk.question()).number);
  } finally {
    await accounts.dispose();
  }
});
