// The keys of a bot that signed in, in the Workers runtime: how it gets them, how they are turned
// over, what ends them, what the relay keeps of them, and how much of anything it takes. The walk
// itself is in tests/oauth.test.mjs; both play it with tests/signin-rig.mjs.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import {
  askedBy,
  atCard,
  Bot,
  Browser,
  Computer,
  dashed,
  derive,
  drawCode,
  hash,
  id,
  linked,
  ORIGIN,
  pause,
  relayWith,
  tagOf,
  website,
} from "./signin-rig.mjs";

let relay;

before(async () => {
  relay = await relayWith();
});
after(async () => {
  await relay?.dispose();
});

/** Runs `work` against a relay of its own, whose times are shorter. */
async function shortly(times, work, more = {}) {
  const own = await relayWith({ times, ...more });
  try {
    await work(own);
  } finally {
    await own.dispose();
  }
}

/** What a computer does when it removes a link, or makes its token anew. */
const remove = async (computer, link) => {
  computer.links.delete(link.bot);
  await computer.say();
};

const over = async (bot, key = bot.key, refreshKey = bot.refreshKey) => {
  const call = await bot.call("chats", key);
  assert.equal(call.status, 401);
  assert.equal(call.body.error, "invalid_token");
  const next = await bot.refresh(refreshKey);
  assert.deepEqual(
    { status: next.status, error: next.error },
    { status: 400, error: "invalid_grant" },
  );
};

// ----------------------------------------------------------------------------------- turned over

test("a refresh key gives the next pair, also while the computer sleeps", async () => {
  const computer = await new Computer(relay).connect();
  const { bot } = await linked(relay, computer);
  await computer.sleep();
  const next = await bot.refresh();
  assert.equal(next.status, 200, JSON.stringify(next));
  assert.equal(next.expires_in, 3600);
  assert.notEqual(next.access_token, bot.key);
  assert.notEqual(next.refresh_token, bot.refreshKey);
  bot.keep(next);
  // Its keys are good. What it hears is that the computer is away, not that it must sign in.
  const said = await bot.call();
  assert.equal(said.isError, true);
  assert.match(said.text, /the computer is not reachable/);
  assert.equal((await (await bot.say("tools/list")).json()).result.tools.length, 9);
  await computer.connect();
  assert.equal((await bot.call()).text, "chats done");
});

test("an answer that was lost is asked for again, and workers that turn a key over at once all go on", async () => {
  const computer = await new Computer(relay).connect();
  const { bot } = await linked(relay, computer);
  const first = bot.refreshKey;
  // The answer never arrived: the same key gives another pair.
  assert.equal((await bot.refresh(first)).status, 200);
  const again = await bot.refresh(first);
  assert.equal(again.status, 200);
  assert.equal((await bot.call("chats", again.access_token)).text, "chats done");
  // Workers of one bot, each with the key they all read a moment ago, some of them late.
  const workers = await Promise.all(Array.from({ length: 5 }, () => bot.refresh(first)));
  for (const worker of workers) {
    assert.equal(worker.status, 200, JSON.stringify(worker));
    assert.equal((await bot.call("chats", worker.access_token)).text, "chats done");
  }
  // Whichever of them was written down last carries on, however long after.
  for (const worker of workers) {
    const next = await bot.refresh(worker.refresh_token);
    assert.equal(next.status, 200);
    assert.equal((await bot.call("chats", next.access_token)).text, "chats done");
  }
  assert.equal(await computer.heard("ended"), false);
});

test("a former refresh key that turns up again ends the whole sign-in, and the computer is told", async () => {
  await shortly({ grace: 1 }, async (own) => {
    const computer = await new Computer(own).connect();
    const { bot, link } = await linked(own, computer);
    const former = bot.refreshKey;
    const next = await bot.refresh();
    // Its pair is not in use yet: the answer may have been lost, however long ago.
    await pause(50);
    const second = await bot.refresh(former);
    assert.equal(second.status, 200);
    bot.keep(second);
    assert.equal((await bot.call()).text, "chats done");
    await pause(50);
    // Now it is a copy that somebody kept. Whoever holds the good ones loses them too.
    const copy = await bot.refresh(former);
    assert.equal(copy.status, 400);
    assert.equal(copy.error, "invalid_grant");
    assert.deepEqual(await computer.hears("ended"), { bot: link.bot, why: "copied" });
    await over(bot);
    await over(bot, next.access_token, next.refresh_token);

    // The other way round: a thief was first, and the bot notices when it comes with its own.
    const { bot: robbed, link: second_ } = await linked(own, computer);
    const stolen = await robbed.refresh();
    assert.equal((await robbed.call("chats", stolen.access_token)).text, "chats done");
    await computer.sleep();
    await pause(50);
    assert.equal((await robbed.refresh()).error, "invalid_grant");
    await over(robbed, stolen.access_token, stolen.refresh_token);
    // The computer was away: it is told when it is back.
    await computer.connect();
    assert.deepEqual(await computer.hears("ended"), { bot: second_.bot, why: "copied" });
  });
});

test("an access key lasts its time, and its refresh key goes on", async () => {
  await shortly({ access: 1000 }, async (own) => {
    const computer = await new Computer(own).connect();
    const { bot } = await linked(own, computer);
    await pause(1100);
    const response = await bot.say("tools/call", { name: "chats", arguments: {} });
    assert.equal(response.status, 401);
    const says = response.headers.get("WWW-Authenticate");
    assert.match(says, /^Bearer error="invalid_token", error_description="[^"]+", /);
    assert.ok(
      says.includes(
        `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource${new URL(bot.address).pathname}"`,
      ),
    );
    assert.match(says, /scope="ghost"$/);
    const next = await bot.refresh();
    assert.equal(next.expires_in, 1);
  });
});

// ----------------------------------------------------------------------------------- the exchange

test("a code is good for its page's bot only, and one wrong try spends it", async () => {
  const computer = await new Computer(relay).connect();
  const other = await new Bot(relay, `${ORIGIN}/mcp`, { name: "Other" }).discover();
  await other.register();
  for (const [wrong, error] of [
    [{ code_verifier: id(32) }, "invalid_grant"],
    [{ code_verifier: "" }, "invalid_request"],
    [{ client_id: other.client }, "invalid_grant"],
    [{ client_id: null }, "invalid_request"],
    [{ redirect_uri: "https://kiwi.example/other" }, "invalid_grant"],
    [{ resource: `${ORIGIN}/mcp` }, "invalid_target"],
    [{ resource: "https://elsewhere.example/mcp" }, "invalid_target"],
  ]) {
    const { bot, browser } = await atCard(relay, computer);
    const { page, ask } = await askedBy(bot, browser, computer);
    const link = await computer.approve(ask);
    const { code } = bot.back((await browser.listen(page, "asked")).to);
    const said = await bot.exchange(code, wrong);
    assert.equal(said.error, error, JSON.stringify(wrong));
    const right = await bot.exchange(code);
    if (error === "invalid_request") {
      // Not a try at all: something was left out.
      assert.equal(right.status, 200);
      continue;
    }
    assert.equal(right.error, "invalid_grant", JSON.stringify(wrong));
    // Nobody will come for the link that was made: the computer may take it back.
    assert.deepEqual(await computer.hears("unused", (one) => one.bot === link.bot), {
      ask: ask.id,
      bot: link.bot,
    });
  }
  // What a bot need not say again, it need not.
  const { bot, browser } = await atCard(relay, computer);
  const { page, ask } = await askedBy(bot, browser, computer);
  await computer.approve(ask);
  const { code } = bot.back((await browser.listen(page, "asked")).to);
  assert.equal((await bot.exchange(code, { redirect_uri: null, resource: null })).status, 200);
});

test("a code that comes twice takes back what it gave", async () => {
  const computer = await new Computer(relay).connect();
  const walk = async () => {
    const { bot, browser } = await atCard(relay, computer);
    const { page, ask } = await askedBy(bot, browser, computer);
    const link = await computer.approve(ask);
    return { bot, link, code: bot.back((await browser.listen(page, "asked")).to).code };
  };
  const { bot, link, code } = await walk();
  assert.equal((await bot.exchange(code)).status, 200);
  assert.equal((await bot.call()).text, "chats done");
  assert.equal((await bot.exchange(code)).error, "invalid_grant");
  assert.deepEqual(await computer.hears("ended"), { bot: link.bot, why: "twice" });
  await over(bot);
  // Both at the same moment: one of them gets keys at most, and they do not last.
  const both = await walk();
  const said = await Promise.all([both.bot.exchange(both.code), both.bot.exchange(both.code)]);
  assert.deepEqual(said.map(({ status }) => status).sort(), [200, 400]);
  await computer.hears("ended");
  await over(both.bot);
});

test("a code is nothing at another address", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, browser } = await atCard(relay, computer);
  const { page, ask } = await askedBy(bot, browser, computer);
  await computer.approve(ask);
  const { code } = bot.back((await browser.listen(page, "asked")).to);
  const form = {
    grant_type: "authorization_code",
    client_id: bot.client,
    redirect_uri: bot.redirect,
    code_verifier: bot.verifier,
  };
  for (const [at, spelled] of [
    [`${ORIGIN}/mcp/${dashed(drawCode())}/token`, code],
    [`${ORIGIN}/mcp/token`, code],
    [`${ORIGIN}/mcp/token`, `${id(16)}.${code}`],
    [bot.server.token_endpoint, `${id(16)}.${code}`],
    [bot.server.token_endpoint, id(32)],
    [bot.server.token_endpoint, "short"],
  ])
    assert.equal((await bot.token({ ...form, code: spelled }, {}, at)).error, "invalid_grant");
  assert.equal((await bot.exchange(code)).status, 200, "none of these was a try of it");
});

test("a code the bot comes too late for is over, and its link is given back", async () => {
  await shortly({ code: 1 }, async (own) => {
    const computer = await new Computer(own).connect();
    const { bot, browser } = await atCard(own, computer);
    const { page, ask } = await askedBy(bot, browser, computer);
    const link = await computer.approve(ask);
    const { to } = await browser.listen(page, "asked");
    await pause(20);
    assert.equal((await bot.exchange(bot.back(to).code)).error, "invalid_grant");
    assert.deepEqual(await computer.hears("unused"), { ask: ask.id, bot: link.bot });
  });
});

test("an approval whose page was closed is given back too", async () => {
  await shortly({ pick: 1 }, async (own) => {
    const computer = await new Computer(own).connect();
    const { bot, browser } = await atCard(own, computer);
    const { page, ask } = await askedBy(bot, browser, computer);
    const link = await computer.approve(ask);
    assert.deepEqual(await computer.hears("unused"), { ask: ask.id, bot: link.bot });
    const now = await browser.listen(page, "asked");
    assert.equal(now.stands, "over");
  });
});

test("a question nobody answers is over after its time, on the page and in Ghost", async () => {
  await shortly({ ask: 500, type: 900 }, async (own) => {
    const computer = await new Computer(own).connect();
    const { bot, browser } = await atCard(own, computer);
    const start = await browser.open(bot.page());
    const page = await browser.press(start);
    const ask = await computer.question();
    assert.ok(ask.ms <= 500);
    const now = await browser.listen(page, "asked");
    assert.deepEqual({ stands: now.stands, why: now.why }, { stands: "over", why: "expired" });
    assert.deepEqual(await computer.hears("gone"), { ask: ask.id });
    const drawn = await browser.press(page);
    assert.equal(drawn.heading, "Nobody answered in Ghost");
    // The approval that comes now links nobody.
    await computer.approve(ask, { taken: false });
    assert.deepEqual(await computer.hears("taken"), { ask: ask.id, ok: false });
    // From the same page the person may ask again.
    await computer.open();
    assert.match(drawn.form.button, /Ask again/);

    // A bot's code that nobody typed is over as well, and typing it then finds no bot.
    const general = await new Bot(own, `${ORIGIN}/mcp`).discover();
    await general.register();
    const given = await general.token(
      { client_id: general.client },
      {},
      general.server.device_authorization_endpoint,
    );
    assert.equal(given.status, 200);
    await pause(1200);
    const poll = await general.token({
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: given.device_code,
      client_id: general.client,
    });
    assert.ok(["expired_token", "invalid_grant"].includes(poll.error), JSON.stringify(poll));
    const typed = await browser.press(await browser.open(given.verification_uri), {
      bot: given.user_code,
    });
    assert.match(typed.words, /No bot shows this code now/);
  });
});

test("a card's address lasts no longer than it was first said to, whatever is said later", async () => {
  const computer = await new Computer(relay).connect();
  await computer.open(1500);
  const bot = await new Bot(relay, `${ORIGIN}/mcp/${dashed(computer.card.code)}`).discover();
  await bot.register();
  computer.card.until = Date.now() + 600_000;
  await computer.say();
  await pause(1600);
  const browser = new Browser(relay);
  const page = await browser.press(await browser.open(bot.page()));
  assert.equal(page.heading, "This link has ended");
});

// --------------------------------------------------------------------------------- what is bound

test("keys are good at the address they were given at, for the program they were given to", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, link } = await linked(relay, computer);
  const second = await linked(relay, computer);
  const elsewhere = [`${ORIGIN}/mcp`, second.bot.address, `${ORIGIN}/mcp/${dashed(drawCode())}`];
  for (const address of elsewhere) {
    assert.equal((await new Bot(relay, address).call("chats", bot.key)).status, 401, address);
    const there = await bot.token(
      { grant_type: "refresh_token", refresh_token: bot.refreshKey, client_id: bot.client },
      {},
      `${address}/token`,
    );
    assert.equal(there.error, "invalid_grant", address);
    assert.equal((await bot.refresh(undefined, { resource: address })).error, "invalid_target");
  }
  assert.equal((await bot.refresh(undefined, { client_id: second.bot.client })).status, 200);
  const other = await new Bot(relay, bot.address, { name: "Other" }).discover();
  await other.register();
  assert.equal((await bot.refresh(undefined, { client_id: other.client })).error, "invalid_grant");
  // None of it spent the key. A program that leaves its own name out is let through.
  assert.equal((await bot.refresh(undefined, { client_id: null, resource: null })).status, 200);

  // One key in the place of another, of another link or of another computer.
  const [host, , access] = bot.key.split(".");
  const [, , refresh] = bot.refreshKey.split(".");
  const theirs = await new Computer(relay).connect();
  for (const key of [
    `${host}.${link.bot}.${refresh}`,
    `${host}.${second.link.bot}.${access}`,
    `${theirs.host}.${link.bot}.${access}`,
    `${host}.${link.bot}.a${id(32)}`,
    `${host}.${link.bot}.${access.slice(1)}`,
    `${host}.${link.bot}.${link.token}`,
    `${host}.${link.bot}`,
    access,
    link.token,
    "x",
  ])
    assert.equal((await bot.call("chats", key)).status, 401, key.replace(/[\w-]{43}/g, "..."));
  for (const key of [
    `${host}.${link.bot}.${access}`,
    `${host}.${second.link.bot}.${refresh}`,
    `${theirs.host}.${link.bot}.${refresh}`,
    `${host}.${link.bot}.r${id(32)}`,
    `${bot.refreshKey}.x`,
    refresh,
    "x",
  ])
    assert.equal((await bot.refresh(key)).error, "invalid_grant");
  assert.equal((await bot.call()).text, "chats done");
});

test("a key is taken from its header only, never from an address", async () => {
  const computer = await new Computer(relay).connect();
  const { bot } = await linked(relay, computer);
  const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
  const headers = { "Content-Type": "application/json" };
  const inQuery = await bot.fetch(`${bot.address}?access_token=${bot.key}`, {
    method: "POST",
    headers,
    body,
  });
  assert.equal(inQuery.status, 400);
  assert.equal((await inQuery.json()).error, "invalid_request");
  const inForm = await bot.fetch(bot.address, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: `access_token=${bot.key}`,
  });
  assert.equal(inForm.status, 401);
  for (const scheme of ["Basic", "DPoP", "bearer:"])
    assert.equal(
      (
        await bot.fetch(bot.address, {
          method: "POST",
          headers: { ...headers, Authorization: `${scheme} ${bot.key}` },
          body,
        })
      ).status,
      401,
    );
  // The scheme's own name is written in any case.
  const small = await bot.fetch(bot.address, {
    method: "POST",
    headers: { ...headers, Authorization: `bearer ${bot.key}` },
    body,
  });
  assert.equal(small.status, 200);
});

test("the token endpoint takes a form, each value once, and says what is wrong", async () => {
  const computer = await new Computer(relay).connect();
  const { bot } = await linked(relay, computer);
  const at = bot.server.token_endpoint;
  const form = { "Content-Type": "application/x-www-form-urlencoded" };
  const good = `grant_type=refresh_token&refresh_token=${bot.refreshKey}&client_id=${bot.client}`;
  for (const [headers, body, error] of [
    [
      { "Content-Type": "application/json" },
      JSON.stringify({ grant_type: "refresh_token" }),
      "invalid_request",
    ],
    [form, "", "invalid_request"],
    [form, `${good}&grant_type=refresh_token`, "invalid_request"],
    [form, `${good}&refresh_token=${bot.refreshKey}`, "invalid_request"],
    [form, `${good}&client_id=x`, "invalid_request"],
    [form, `${good}&more=${"x".repeat(17_000)}`, "invalid_request"],
    [form, "grant_type=password&username=a&password=b", "unsupported_grant_type"],
    [form, "grant_type=client_credentials", "unsupported_grant_type"],
    [form, "grant_type=authorization_code", "invalid_request"],
    [form, "grant_type=refresh_token", "invalid_grant"],
  ]) {
    const response = await bot.fetch(at, { method: "POST", headers, body });
    assert.equal(response.status, 400, body.slice(0, 40));
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("Access-Control-Allow-Origin"), "*");
    assert.equal((await response.json()).error, error, body.slice(0, 60));
  }
  assert.equal((await bot.fetch(at)).status, 405);
  assert.equal((await bot.fetch(at, { method: "OPTIONS" })).status, 204);
  // A program with a secret names itself in the header. Two names are one too many.
  const basic = (name) =>
    `Basic ${Buffer.from(`${encodeURIComponent(name)}:any`).toString("base64")}`;
  const next = (headers, more = {}) =>
    bot.token({ grant_type: "refresh_token", refresh_token: bot.refreshKey, ...more }, headers);
  assert.equal((await next({ Authorization: basic(bot.client) })).status, 200);
  assert.equal((await next({ Authorization: basic("ghost_AAAA") })).error, "invalid_grant");
  assert.equal(
    (await next({ Authorization: basic(bot.client) }, { client_id: "x" })).error,
    "invalid_request",
  );
  assert.equal((await next({}, { client_id: bot.client, client_secret: "any" })).status, 200);
});

// ------------------------------------------------------------------------------------ what ends it

test("a link that is removed or made new ends its bot's keys at once, there or away", async () => {
  const computer = await new Computer(relay).connect();
  const removed = await linked(relay, computer);
  const renewed = await linked(relay, computer);
  const kept = await linked(relay, computer);
  assert.equal((await removed.bot.call()).text, "chats done");
  await remove(computer, removed.link);
  await over(removed.bot);
  computer.links.get(renewed.link.bot).token = id(32);
  await computer.say();
  await over(renewed.bot);
  assert.equal((await kept.bot.call()).text, "chats done");
  // Its address went with it: nobody is asked there any more.
  const page = await removed.browser.press(await removed.browser.open(removed.bot.page()));
  assert.equal(page.heading, "This link has ended");
  // Removed while the relay was out of reach, it ends when the computer is back.
  await computer.sleep();
  assert.equal((await kept.bot.refresh()).status, 200);
  computer.links.delete(kept.link.bot);
  await computer.connect();
  await over(kept.bot);
});

test("a computer that is taken off its account ends the sign-ins of every bot it had", async () => {
  const web = website();
  const accounts = await relayWith({ web });
  try {
    const lost = await new Computer(accounts, { aid: web.aid }).connect();
    const mine = await new Computer(accounts, { aid: web.aid }).connect();
    const other = await new Computer(accounts, { aid: id(16) }).connect();
    const [bot, own, stranger] = [
      await linked(accounts, lost),
      await linked(accounts, mine),
      await linked(accounts, other),
    ];
    await lost.sleep();
    assert.equal((await bot.bot.refresh()).status, 200);
    // Only a computer of the same account says so of another. A stranger's word is nothing.
    const free = async (computer, host) => {
      computer.socket.send(
        `s${JSON.stringify({ slots: [...computer.links.keys()].map((one) => `b:${one}`), free: [tagOf(host)] })}`,
      );
      await computer.say();
    };
    await free(other, lost.host);
    assert.equal((await bot.bot.refresh()).status, 200);
    await free(mine, lost.host);
    // Told in its own time: the room that is freed is another one.
    for (let turn = 0; turn < 100; turn += 1) {
      if ((await bot.bot.refresh()).status !== 200) break;
      await pause(50);
    }
    await over(bot.bot);
    assert.equal((await own.bot.call()).text, "chats done");
    assert.equal((await stranger.bot.call()).text, "chats done");
    await lost.connect();
    assert.deepEqual(await lost.hears("ended"), { bot: bot.link.bot, why: "forgotten" });
  } finally {
    await accounts.dispose();
  }
});

test("a pair nobody used for its time is over", async () => {
  await shortly({ idle: 400 }, async (own) => {
    const computer = await new Computer(own).connect();
    const { bot } = await linked(own, computer);
    await pause(500);
    assert.equal((await bot.refresh()).error, "invalid_grant");
  });
});

test("a computer that is away for long keeps its bots' keys for as long as they last, and no longer", async () => {
  await shortly({ room: 200, idle: 6000 }, async (own) => {
    const computer = await new Computer(own).connect();
    const plain = { bot: id(8), token: id(32) };
    computer.links.set(plain.bot, { token: plain.token });
    const { bot, code } = await linked(own, computer);
    const old = () =>
      own.dispatchFetch(
        `${ORIGIN}/api/remote/v1/mcp/${computer.host}/${plain.bot}.${plain.token}`,
        { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) },
      );
    assert.equal((await old()).status, 200);
    const left = Date.now();
    await computer.sleep();
    while ((await old()).status === 200) await pause(50);
    // The room forgot the rest. The bot that signed in still has its keys, and hears the truth.
    const next = await bot.refresh();
    assert.equal(next.status, 200, `after ${Date.now() - left} ms: ${JSON.stringify(next)}`);
    bot.keep(next);
    assert.match((await bot.call()).text, /the computer is not reachable/);
    // And the address is still its computer's.
    const other = await new Computer(own).connect();
    other.card = { code, until: Date.now() + 600_000 };
    await other.say();
    assert.deepEqual(await other.hears("card"), { code, ok: false });
    await computer.connect();
    assert.equal((await bot.call()).text, "chats done");
    // Once the last key is over everything goes, and the address with it.
    await computer.sleep();
    for (;;) {
      await pause(400);
      await other.say();
      if ((await other.hears("card")).ok) break;
    }
    assert.equal((await bot.refresh()).error, "invalid_grant");
  });
});

// ------------------------------------------------------------------------------- what a bot hears

test("a link's own key works at everybody's address, for a bot that cannot sign in", async () => {
  const computer = await new Computer(relay).connect();
  const link = { bot: id(8), token: id(32) };
  computer.links.set(link.bot, { token: link.token });
  await computer.say();
  const bot = new Bot(relay, `${ORIGIN}/mcp`);
  const key = `${computer.host}.${link.bot}.${link.token}`;
  assert.equal((await bot.call("chats", key)).text, "chats done");
  assert.equal(await computer.heard("used"), false);
  assert.equal((await bot.call("chats", `${computer.host}.${link.bot}.${id(32)}`)).status, 401);
  // At a card's address only what was signed in there counts.
  const card = new Bot(relay, `${ORIGIN}/mcp/${dashed(await computer.open())}`);
  assert.equal((await card.call("chats", key)).status, 401);
  await remove(computer, link);
  assert.equal((await bot.call("chats", key)).status, 401);
});

test("a bot that signed in is shown what its link may do, no more and no less", async () => {
  const computer = await new Computer(relay).connect();
  const names = async ({ bot }) =>
    (await (await bot.say("tools/list")).json()).result.tools.map((tool) => tool.name);
  const usual = await names(await linked(relay, computer));
  const full = await names(await linked(relay, computer, { full: true }));
  const read = await names(await linked(relay, computer, { read: true }));
  assert.ok(full.length > usual.length);
  assert.ok(read.length < usual.length);
  assert.ok(usual.includes("send") && !read.includes("send"));
  const reader = await linked(relay, computer, { read: true });
  assert.equal((await reader.bot.call("send")).error.message, "Unknown tool");
});

test("the address itself answers as an MCP server's does, to a program and to a page", async () => {
  const computer = await new Computer(relay).connect();
  const { bot } = await linked(relay, computer);
  const auth = { Authorization: `Bearer ${bot.key}` };
  const hello = await (await bot.say("initialize", { protocolVersion: "2025-11-25" })).json();
  assert.equal(hello.result.serverInfo.name, "ghost");
  assert.equal(hello.result.protocolVersion, "2025-11-25");
  for (const method of ["GET", "DELETE"]) {
    const stream = await bot.fetch(bot.address, {
      method,
      headers: { ...auth, Accept: "text/event-stream" },
    });
    assert.equal(stream.status, 405, method);
    const without = await bot.fetch(bot.address, {
      method,
      headers: { Accept: "text/event-stream" },
    });
    assert.equal(without.status, 401, method);
  }
  // A bot in a browser reads where to sign in, and asks first whether it may.
  const before_ = await bot.fetch(bot.address, { method: "OPTIONS" });
  assert.equal(before_.status, 204);
  assert.match(before_.headers.get("Access-Control-Allow-Headers"), /Authorization/);
  const refused = await bot.say("initialize", {}, null);
  assert.equal(refused.headers.get("Access-Control-Allow-Origin"), "*");
  assert.equal(refused.headers.get("Access-Control-Expose-Headers"), "WWW-Authenticate");
  assert.equal(refused.headers.get("Cache-Control"), "no-store");
  // Several at once, a message that wants no answer, and one that is no JSON.
  const post = (body) =>
    bot.fetch(bot.address, { method: "POST", headers: auth, body: JSON.stringify(body) });
  const ping = { jsonrpc: "2.0", id: 1, method: "ping" };
  assert.equal((await (await post([ping, { ...ping, id: 2 }])).json()).length, 2);
  assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" })).status, 202);
  assert.equal((await post("not a message")).status, 200);
});

test("a link over its account's plan still signs in, and hears why nothing is done", async () => {
  const web = website();
  const accounts = await relayWith({ web });
  try {
    const computer = await new Computer(accounts, { aid: web.aid }).connect();
    const { bot } = await linked(accounts, computer);
    assert.equal((await bot.call()).text, "chats done");
    // The plan is full without this link: the computer lists it, and the account grants it no slot.
    const slots = Array.from({ length: 25 }, () => `b:${id(8)}`);
    computer.socket.send(`s${JSON.stringify({ slots })}`);
    await computer.refuse({ id: id(12), at: `c:${drawCode()}` });
    const said = await bot.call();
    assert.equal(said.isError, true);
    assert.equal(said.status, 200, "it is no wrong key, and nothing to sign in again for");
    assert.equal((await bot.refresh()).status, 200);
  } finally {
    await accounts.dispose();
  }
});

// ---------------------------------------------------------------------------------- what is kept

test("nothing in the relay's store opens anything, at any moment of a sign-in", async () => {
  const folder = await mkdtemp(join(tmpdir(), "ghost-relay-signin-"));
  const own = await relayWith({ options: { resourcePersistencePath: folder } });
  try {
    const computer = await new Computer(own).connect();
    const secrets = new Map();
    const plain = new Map();
    /** Every file of the store as it lies on the disk, pages that were given up included. */
    const look = async (when) => {
      const files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter(
        (one) => one.isFile(),
      );
      const whole = Buffer.concat(
        await Promise.all(files.map((one) => readFile(join(one.parentPath, one.name)))),
      );
      const has = (text) =>
        whole.includes(Buffer.from(text, "latin1")) || whole.includes(Buffer.from(text, "utf16le"));
      for (const [what, text] of secrets)
        assert.equal(has(text), false, `${when}: ${what} is readable`);
      // The search itself works: what is no secret is found.
      for (const [what, text] of plain) assert.equal(has(text), true, `${when}: ${what}`);
    };
    secrets.set("the computer's key", computer.key);
    const { bot, browser } = await atCard(own, computer);
    bot.state = `state-${id(24)}`;
    secrets.set("the bot's state", bot.state);
    const { page, ask } = await askedBy(bot, browser, computer);
    const secret = page.form.fields.page;
    secrets.set("the page's secret", secret);
    secrets.set("the code", derive(secret, "code"));
    secrets.set("the key the link is sealed under", ask.key);
    secrets.set("the bot's verifier", bot.verifier);
    plain.set("the question", ask.id);
    await look("asked");
    const link = await computer.approve(ask);
    secrets.set("the link's token", link.token);
    plain.set("the link", hash(link.token));
    await look("approved");
    const { to } = await browser.listen(page, "asked");
    assert.equal(bot.back(to).code, derive(secret, "code"));
    await look("given");
    await bot.exchange(bot.back(to).code);
    const keep = () => {
      for (const [name, key] of [
        ["access", bot.key],
        ["refresh", bot.refreshKey],
      ]) {
        const part = key.split(".")[2];
        secrets.set(`an ${name} key`, part);
        secrets.set(`what an ${name} key makes`, derive(part, "seal"));
        plain.set(`an ${name} key's hash`, hash(part));
      }
    };
    keep();
    await look("exchanged");
    assert.equal((await bot.call()).text, "chats done");
    bot.keep(await bot.refresh());
    keep();
    assert.equal((await bot.call()).text, "chats done");
    await look("turned over");
    // A bot that signs in with a code, at everybody's address.
    const general = await new Bot(own, `${ORIGIN}/mcp`).discover();
    await general.register();
    const given = await general.token(
      { client_id: general.client },
      {},
      general.server.device_authorization_endpoint,
    );
    const device = given.device_code.split(".")[1];
    secrets.set("a device code", device);
    secrets.set("what it makes", derive(device, "seal"));
    const typed = await browser.press(await browser.open(given.verification_uri), {
      bot: given.user_code,
    });
    const waiting = await browser.press(typed, { card: await computer.open() });
    secrets.set("the other page's secret", waiting.form.fields.page);
    const poll = () =>
      general.token({
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: given.device_code,
        client_id: general.client,
      });
    await poll();
    const second = await computer.approve(await computer.question());
    secrets.set("the second link's token", second.token);
    await look("approved by a code");
    general.keep(await poll());
    assert.equal((await general.call()).text, "chats done");
    await look("at the end");
    await remove(computer, link);
    await look("removed");
  } finally {
    await own.dispose();
    await rm(folder, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
  }
});

test("nothing of a sign-in is written into a log", async () => {
  const sources = new URL("../src/", import.meta.url);
  for (const name of await readdir(sources)) {
    const text = await readFile(new URL(name, sources), "utf8");
    // The only diagnostic is a constant, with no key, request or address in it.
    const source =
      name === "webpush.ts"
        ? text.replace(
            'console.error("VAPID_KEY is no P-256 key in PKCS#8. Browsers are sent no notifications.");',
            "",
          )
        : text;
    assert.doesNotMatch(source, /\bconsole\s*\./, name);
  }
  // Nor does this Worker keep what it is asked for: that an address is in one is enough.
  const settings = await readFile(new URL("../wrangler.toml", import.meta.url), "utf8");
  assert.doesNotMatch(settings, /invocation_logs\s*=\s*true/);
});

// --------------------------------------------------------------------------------------- limits

test("one network, and one address, may ask only so much in a minute", async () => {
  const simple = (limit) => ({ simple: { limit, period: 60 } });
  const own = await relayWith({
    options: {
      ratelimits: {
        SIGNIN_FEW: { namespace_id: "4120", ...simple(4) },
        SIGNIN_MANY: { namespace_id: "4130", ...simple(12) },
        SIGNIN_CALLS: { namespace_id: "4140", ...simple(6) },
      },
    },
  });
  try {
    const computer = await new Computer(own).connect();
    const { bot, code } = await atCard(own, computer);
    const statuses = async (times, work) => {
      const got = [];
      for (let turn = 0; turn < times; turn += 1) got.push(await work(turn));
      return got;
    };
    const post = (at, from, body, type = "application/json") =>
      own
        .dispatchFetch(at, {
          method: "POST",
          headers: { "Content-Type": type, "CF-Connecting-IP": from },
          body,
        })
        .then((response) => {
          if (response.status === 429) assert.equal(response.headers.get("Retry-After"), "60");
          return response.status;
        });
    const program = JSON.stringify({ redirect_uris: [bot.redirect] });
    // Registering: by the network, wherever it asks. Another network is not held up.
    const register = `${ORIGIN}/mcp/register`;
    assert.deepEqual(await statuses(6, () => post(register, "192.0.2.1", program)), [
      ...[201, 201, 201, 201],
      ...[429, 429],
    ]);
    assert.equal(await post(register, "192.0.2.2", program), 201);
    // And by the address, whoever asks: a few networks together get no further.
    const there = `${bot.address}/register`;
    const spread = await statuses(6, (turn) => post(there, `192.0.2.${10 + turn}`, program));
    assert.equal(spread.filter((status) => status === 429).length >= 2, true, String(spread));
    // Reading is generous, and not without an end.
    const read = await statuses(14, () =>
      own
        .dispatchFetch(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`, {
          headers: { "CF-Connecting-IP": "192.0.2.30" },
        })
        .then(({ status }) => status),
    );
    assert.deepEqual(read, [...Array(12).fill(200), 429, 429]);
    // An IPv6 subscriber holds a whole network, and is one.
    const six = await statuses(6, (turn) => post(register, `2001:db8:7:7::${turn + 1}`, program));
    assert.deepEqual(six.slice(4), [429, 429]);
    // Calls without a good key end somewhere too.
    const calls = await statuses(8, () => post(`${ORIGIN}/mcp`, "192.0.2.40", "{}"));
    assert.deepEqual(calls, [...Array(6).fill(401), 429, 429]);
    // Asking is held to it on the page, in words.
    const pages = await statuses(6, async () => {
      const browser = new Browser(own, { from: "192.0.2.50" });
      return (await browser.press(await browser.open(bot.page()))).heading;
    });
    assert.equal(pages[0], "Open Ghost and approve");
    assert.equal(pages.at(-1), "Too many tries from here");
    assert.equal(computer.card.code, code);
  } finally {
    await own.dispose();
  }
});

test("a computer claims only so many addresses in a minute", async () => {
  const computer = await new Computer(relay).connect();
  const answers = [];
  for (let turn = 0; turn < 22; turn += 1) {
    computer.card = { code: drawCode(), until: Date.now() + 600_000 };
    computer.declare();
    answers.push((await computer.hears("card")).ok);
  }
  assert.deepEqual(answers, [...Array(20).fill(true), false, false]);
});

test("what a computer says that is not well formed changes nothing", async () => {
  const computer = await new Computer(relay).connect();
  const { bot, link } = await linked(relay, computer);
  const good = { id: link.bot, hash: hash(link.token), v: 6 };
  const state = (links, card = null) =>
    computer.socket.send(`q${JSON.stringify({ state: { links, card, ask: null } })}`);
  state(
    [good, null, 7, { id: "x", hash: hash("x") }, { id: id(8), hash: "short" }, { id: id(8) }],
    {
      code: "ILOILOIL",
      ms: 1000,
    },
  );
  state([good], { code: drawCode(), ms: -5 });
  state([good], { code: drawCode() });
  for (const answer of [
    {},
    { ask: "x", at: "c:x", ok: true },
    { ask: id(12), at: "nowhere", ok: false },
    { ask: id(12), at: `c:${drawCode()}`, ok: true, bot: link.bot },
    { ask: id(12), at: `c:${drawCode()}`, ok: true, bot: id(8), sealed: id(60) },
  ])
    computer.socket.send(`q${JSON.stringify({ answer })}`);
  await computer.refuse({ id: id(12), at: `c:${drawCode()}` });
  assert.equal((await bot.call()).text, "chats done");
  // A frame of a later Ghost that this relay cannot read ends the socket, as every unknown one does.
  const closed = new Promise((resolve) =>
    computer.socket.addEventListener("close", (event) => resolve(event.code)),
  );
  computer.socket.send('q{"later":1}');
  assert.equal(await closed, 1008);
});
