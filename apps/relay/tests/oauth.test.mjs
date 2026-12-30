// Signing a bot in, in the Workers runtime: the whole walk over HTTP, and everything that is refused.
// The computer, the bot, the browser and the website are played by tests/signin-rig.mjs.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { Bot, Browser, Computer, dashed, hash, linked, ORIGIN, relayWith } from "./signin-rig.mjs";

let relay;

before(async () => {
  relay = await relayWith();
});
after(async () => {
  await relay?.dispose();
});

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
  void hash;
  void linked;
});
