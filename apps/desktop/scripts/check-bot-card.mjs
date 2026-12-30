/**
 * Scripted checks for the card that links a bot (components/settings/RemoteBotCard.tsx), from the
 * message its person sends to the bot's first call. The fixture stands in for the computer and the
 * relay, and `window.remoteFixture` plays the bot (dev/botCardFixture.ts): nothing connects anywhere,
 * and no link here is a real one.
 *
 *   node scripts/check-bot-card.mjs [--server URL] [--engines chromium,webkit] [--only no,who]
 *
 * Beside how it looks and reads it holds what the card is trusted for: nothing is made before its
 * person says so, a yes is for the question on the screen and for no other, a no goes out whatever
 * else is under way and is said to be done only once the computer says it, and a bot's name stands
 * only where its address proves it. Pictures go to target/bot-card-browser.
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import AxeBuilder, { settled } from "./audit.mjs";
import { choose } from "./choose.mjs";
import { chromium, engineList, webkit } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewServer } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

/** Why an answer does not get through, as the computer says it. */
const AWAY = "The relay did not answer. Check this computer's connection.";
/** A question takes no yes in its first moment, in case the press was meant for something else. */
const SETTLES_MS = 800;
/** After this long what is under way is said (`useLasting`). */
const LASTS_MS = 400;

const FIRST = "https://onghost.dev/mcp/k7m2-9qd4";
const SECOND = "https://onghost.dev/mcp/x4f8-t2hv";

/**
 * Settings' Bots page in a window of its own, with the other side of it: `plays` is what the bot, the
 * relay or the phone does, and `calls` what the computer was asked for since it was last looked at.
 */
async function tab(browser, url, engine, given = {}) {
  const {
    query = "account=plus",
    remote = false,
    theme = "light",
    size = [1180, 820],
    ...options
  } = given;
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] },
    permissions: engine === "chromium" ? ["clipboard-read", "clipboard-write"] : [],
    ...options,
  });
  const page = await context.newPage();
  patience(page);
  const errors = [];
  uncaught(page, errors);
  await page.goto(
    `${url}/?preview=settings&page=remote&theme=${theme}${remote ? "&remote=on" : ""}&${query}`,
  );
  await page.getByRole("tab", { name: /^Bots/ }).click();
  let seen = 0;
  const bot = (id) => page.getByTestId(`bot-${id}`);
  const dialog = (name) => page.getByRole("dialog", { name, exact: true });
  const calls = async () => {
    const all = await page.evaluate(() => window.remoteFixture.calls());
    const since = all.slice(seen);
    seen = all.length;
    return since;
  };
  const plays = (name, ...values) =>
    page.evaluate(([name, values]) => void window.remoteFixture[name](...values), [name, values]);
  /** Opens the card of one bot: from its tile, or where links are there from the button's choice. */
  const link = async (id) => {
    const tile = page.getByTestId(`remote-link-${id}`);
    const button = page.getByRole("button", { name: "Link a bot", exact: true });
    await tile.or(button).first().waitFor();
    if (await tile.count()) return tile.click();
    await button.click();
    await bot(`pick-${id}`).click();
  };
  return {
    page,
    bot,
    dialog,
    calls,
    plays,
    link,
    /**
     * Waits for the keyboard, which goes with what is drawn, a moment after its words: to a control,
     * by its test id, or to the card itself.
     */
    keyboard: (id) =>
      page.waitForFunction((id) => {
        const at = document.activeElement;
        return id === "card" ? at?.classList.contains("bot-card-body") : at?.dataset.testid === id;
      }, id),
    /** Every word on the card, for what must not stand there. */
    words: () => page.locator("dialog[open]").textContent(),
    says: (text) =>
      page.locator("dialog[open]").getByText(text, { exact: false }).first().waitFor(),
    /** A yes that was meant: not in the question's first moment. */
    approve: async () => {
      await page.waitForTimeout(SETTLES_MS);
      await bot("approve").click();
    },
    /** What is on the clipboard. Only Chromium lets a check read it. */
    copied: async () =>
      engine === "chromium" ? page.evaluate(() => navigator.clipboard.readText()) : null,
    audit: async (what) => {
      const { violations } = await new AxeBuilder({ page }).analyze();
      assert.deepEqual(
        violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target).join(", ")}`),
        [],
        what,
      );
    },
    close: async () => {
      assert.deepEqual(errors, []);
      await context.close();
    },
  };
}

/** From the message to the first call, by keyboard alone, in both looks. */
async function walk(browser, url, out, engine) {
  for (const theme of ["light", "dark"]) {
    const on = await tab(browser, url, engine, { theme });
    const { page, bot, dialog, calls, plays, keyboard, copied, says, audit } = on;
    const picture = async (name) => {
      await settled(page);
      await page.screenshot({ path: resolve(out, `${engine}-${theme}-${name}.png`) });
    };
    // Nothing is linked yet: the page itself is the choice, and a press opens that bot's card.
    assert.equal(await page.getByRole("button", { name: "Link a bot", exact: true }).count(), 0);
    await page.getByTestId("remote-link-grok").focus();
    await page.keyboard.press("Enter");
    await dialog("Link Grok Bot").waitFor();

    // It opens on the message, with nothing to choose, and the keyboard on its one filled button.
    await bot("message").getByText(FIRST, { exact: true }).waitFor();
    await says("Send this to Grok Bot. Nothing is linked until you approve it here.");
    await keyboard("bot-give");
    assert.equal(await page.locator("dialog[open] .g-button-primary").count(), 1);
    assert.equal(await bot("give").textContent(), "Copy and open Grok Bot");
    // The address names this computer and opens nothing, so making it links nothing.
    assert.deepEqual(await calls(), ["enabled:true", "open-card:grok"]);
    await picture("message");
    await audit(`${theme}: the message`);

    await page.keyboard.press("Enter");
    await says("Grok Bot has it in its box. Send it there, then approve it here.");
    assert.deepEqual(await calls(), ["open-bot:grok:message"]);
    const message = await copied();
    if (message !== null) {
      assert.match(message, /^Link yourself to Ghost, the app on my computer/);
      assert.ok(message.includes(`1. Add a custom connector called Ghost: ${FIRST} (`), message);
      assert.equal(message.split(FIRST).length, 2, "the address stands in it once");
    }
    // The next step is the bot's: the button steps down, and is there to do the same again.
    await keyboard("bot-give");
    assert.equal(await page.locator("dialog[open] .g-button-primary").count(), 0);

    // The bot asks, and the card turns to its question by itself. No button is under the hand.
    await plays("asks");
    await dialog("Grok Bot wants to link").waitFor();
    await keyboard("card");
    // Said with its title, and digit by digit, as it stands on the page.
    await page
      .getByRole("group", { name: "Grok Bot wants to link. The number is 4 8.", exact: true })
      .waitFor();
    assert.equal(await bot("number").locator("strong .sr-only").textContent(), "4 8");
    await says("The sign-in page shows the same number. It was opened by grok.com.");
    await says("What it does passes Ghost's relay readable, and what it reads goes to xAI.");
    assert.equal(await bot("warning").count(), 0);
    // It is who it says, so yes is at hand. What it may do stands above it, chats alone on.
    assert.match(await bot("approve").getAttribute("class"), /g-button-primary/);
    const right = (name) => page.getByRole("switch", { name, exact: true });
    for (const [name, checked] of [
      ["Work with your chats", true],
      ["Full control", false],
      ["Commit and open pull requests", false],
      ["Answer for you", false],
    ])
      assert.equal(await right(name).isChecked(), checked, name);
    assert.equal(await bot("replace").count(), 0);
    await picture("question");
    await audit(`${theme}: the question`);
    // One that is nothing without another waits for it, and comes back as it was chosen.
    await right("Commit and open pull requests").focus();
    await page.keyboard.press("Space");
    await right("Work with your chats").press("Space");
    assert.equal(await right("Commit and open pull requests").isDisabled(), true);
    await right("Work with your chats").press("Space");
    assert.equal(await right("Commit and open pull requests").isChecked(), true);
    await choose(bot("projects"), { label: "web" });
    await page.keyboard.press("Escape");
    await dialog("Grok Bot wants to link").waitFor();
    assert.deepEqual(await calls(), []);
    await page.waitForTimeout(SETTLES_MS);
    await bot("approve").focus();
    await page.keyboard.press("Enter");
    await dialog("Linking Grok Bot").waitFor();
    await says("Approved. Grok Bot is signing in.");
    assert.deepEqual(await calls(), ["approve:ask-1:chats ship project-web"]);
    await audit(`${theme}: approved`);

    // Its first call: the line is whole, and there is something to say to it.
    await plays("callsFirst");
    await dialog("Grok Bot is linked").waitFor();
    await says("It just asked what needs you.");
    assert.equal(await page.locator(".bot-pair-whole").count(), 1);
    assert.equal(await page.locator(".bot-pair-dots").count(), 0);
    const line = bot("first-words").getByRole("button", {
      name: /^Copy: What needs me in Ghost\?/,
    });
    assert.equal(await bot("first-words").getByRole("button").count(), 4);
    // Observe the short confirmation in the page itself. A busy runner can return from
    // pressing Enter after the 1.6-second announcement has already left the screen.
    await line.evaluate((button) => {
      const confirmation = button.querySelector("[aria-live]");
      const observer = new MutationObserver(() => {
        if (confirmation.textContent === "Copied") {
          button.dataset.confirmed = "yes";
          observer.disconnect();
        }
      });
      observer.observe(confirmation, { childList: true, subtree: true, characterData: true });
    });
    await line.focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector(".bot-say[data-confirmed=yes]"));
    if (engine === "chromium") assert.equal(await copied(), "What needs me in Ghost?");
    await picture("linked");
    await audit(`${theme}: linked`);
    await bot("done").focus();
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
    // It is on the list, with a button for the next one. The tile it began with is gone, so the
    // keyboard is on the tab it stood under, and not on nothing.
    await page.locator(".settings-row.remote-item", { hasText: "Grok Bot" }).waitFor();
    await page.getByRole("button", { name: "Link a bot", exact: true }).waitFor();
    await page.waitForFunction(() => document.activeElement?.id === "remote-tab-bots");
    // The card is over and closed; its link and remote access stay.
    assert.deepEqual(await calls(), ["close-card"]);
    await on.close();
  }
}

/** Who asks: a name, a mark and a yes at hand only where an address proves them. */
async function who(browser, url, _out, engine) {
  const on = await tab(browser, url, engine);
  const { page, bot, dialog, calls, plays, link, keyboard, approve, says, audit, words } = on;
  const itself = (name) => `Something that calls itself "${name}" wants to link`;
  await link("grok");
  await bot("give").click();
  await calls();
  for (const [client, title, warning, filled, more = {}] of [
    // A program registers any name it likes: nothing of Grok Bot's stands on its question.
    [
      { name: "Grok Bot", site: "", proven: false },
      itself("Grok Bot"),
      "Nothing proves that this is Grok Bot. Approve only if the number is the same.",
      null,
    ],
    [
      { name: "Grok Bot", site: "grok.com", proven: false },
      itself("Grok Bot"),
      "Nothing proves that this is Grok Bot. Approve only if the number is the same.",
      null,
    ],
    // By a code the answer goes to whoever asked for it.
    [
      { name: "Grok Bot", site: "", proven: false },
      itself("Grok Bot"),
      "Nothing proves that this is Grok Bot. Approve only if the number is the same.",
      null,
      { by_code: true },
    ],
    // Another one than the card is for: no is what is at hand.
    [
      { name: "Grok Bot", site: "grok-bots.example.com", proven: true },
      "grok-bots.example.com wants to link",
      "This card is for Grok Bot, and grok-bots.example.com asks. Approve only if you gave it this address yourself.",
      "refuse",
    ],
    // A letter of another alphabet that looks like one of ours.
    [
      { name: "Grok Bot", site: "gr\u043ek.com", proven: true },
      "xn--grk-ted.com wants to link",
      "This card is for Grok Bot, and xn--grk-ted.com asks. Approve only if you gave it this address yourself.",
      "refuse",
    ],
    // What turns text around or ends the quotes is not in it any more.
    [
      { name: '\u202eGrok\u2066 Bot" is proven', site: "", proven: false },
      itself("Grok Bot is proven"),
      "Nothing proves that this is Grok Bot. Approve only if the number is the same.",
      null,
    ],
  ]) {
    await plays("asks", { client, number: "07", ...more });
    await dialog(title).waitFor();
    // The doubt is in what is read out with the title, before anything can be pressed.
    await page
      .getByRole("group", { name: `${title}. The number is 0 7. ${warning}`, exact: true })
      .waitFor();
    assert.equal(await bot("warning").textContent(), warning);
    await keyboard("card");
    for (const answer of ["approve", "refuse"])
      assert.equal(
        /g-button-primary/.test(await bot(answer).getAttribute("class")),
        filled === answer,
        `${title}: ${answer}`,
      );
    assert.equal(
      await bot("approve").textContent(),
      filled === "refuse" ? "Approve anyway" : "Approve",
    );
    // No mark of a bot stands on a question, and whose maker reads is not said of one that only
    // calls itself so.
    assert.equal(await page.locator("dialog[open] :is(img, .bot-pair, .g-mark)").count(), 0);
    assert.doesNotMatch(await words(), /xAI/);
  }
  await audit("a question nothing proves");
  // It can still be approved: its link then goes by its own word in quotes, with no bot's mark.
  await approve();
  await dialog('Linking "Grok Bot is proven"').waitFor();
  await plays("callsFirst");
  await dialog('"Grok Bot is proven" is linked').waitFor();
  assert.equal(await page.locator("dialog[open] .bot-pair-mark img").count(), 0);
  await bot("done").click();
  const row = page.locator(".settings-row.remote-item");
  await row.getByText('"Grok Bot is proven"', { exact: true }).waitFor();
  assert.equal(await row.locator("img").count(), 0, "a mark nothing proves");
  await calls();
  // Linked before, though not as Grok Bot: it is not offered to be given up for Grok Bot itself.
  await link("grok");
  await dialog("Link Grok Bot").waitFor();
  await plays("asks");
  await dialog("Grok Bot wants to link").waitFor();
  assert.equal(
    await bot("replace").count(),
    1,
    "the one its card made for this bot can be replaced",
  );
  // But whoever does not fit the card takes the place of nobody.
  await plays("asks", { client: { name: "Poke", site: "poke.com", proven: true } });
  await dialog("Poke wants to link").waitFor();
  await says("This card is for Grok Bot, and poke.com asks.");
  await bot("rights-fold").locator("summary").click();
  assert.equal(await bot("replace").count(), 0);
  await on.close();
}

/** A no: at once, whatever is under way; said to be done only by the computer; never lost. */
async function no(browser, url, out, engine) {
  const on = await tab(browser, url, engine);
  const { page, bot, dialog, calls, plays, link, keyboard, approve, says, words, audit } = on;
  const closed = () => page.waitForFunction(() => !document.querySelector("dialog[open]"));
  const nothingYet = async () => {
    const text = (await words()).replace("Nothing is linked unless you approve it", "");
    assert.doesNotMatch(text, /Nothing was linked|is not linked|ended it|Approved|is linked/);
  };

  // The number is another one while a yes is still on its way: the no goes out all the same.
  await link("grok");
  await dialog("Link Grok Bot").waitFor();
  await plays("asks");
  await dialog("Grok Bot wants to link").waitFor();
  await plays("holdsAnswer", "yes", true);
  await plays("holdsAnswer", "no", true);
  await calls();
  await approve();
  await bot("different").click();
  assert.deepEqual(await calls(), ["approve:ask-1:chats", "refuse:ask-1"]);
  // It says that it is ending it, and not a word of its being done. There is no yes any more: the
  // button cannot be pressed, by whatever way a press comes to it.
  await page.waitForTimeout(LASTS_MS);
  assert.equal(await bot("different").textContent(), "Ending the address…");
  await dialog("Grok Bot wants to link").waitFor();
  assert.equal(await bot("approve").isDisabled(), true);
  assert.equal(await bot("approve").evaluate((button) => button.disabled), true);
  await bot("approve").evaluate((button) => {
    button.click();
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await bot("different").click({ force: true });
  assert.deepEqual(await calls(), []);
  await nothingYet();
  await audit("ending the address");
  // The yes comes through first and makes its link. The card goes on saying what is so.
  await plays("holdsAnswer", "yes", false);
  await page.waitForTimeout(100);
  await dialog("Grok Bot wants to link").waitFor();
  await nothingYet();
  // Then the computer ends all of it, and only now that is said. The window looks for no link itself,
  // and does not hide that there was one.
  await plays("holdsAnswer", "no", false);
  await dialog("Grok Bot is not linked").waitFor();
  assert.equal(
    await bot("so").textContent(),
    "Somebody else may have opened this address. It was approved before Ghost could stop it, so Ghost ended that link as well. Nothing is left of it.",
  );
  assert.deepEqual(await calls(), ["close-card"]);
  await keyboard("bot-again");
  await audit("the address was ended");
  // Another address, and nothing is left of the one before.
  await bot("again").click();
  await dialog("Link Grok Bot").waitFor();
  await bot("message").getByText(SECOND, { exact: true }).waitFor();
  assert.deepEqual(await calls(), ["open-card:grok"]);

  // The other way round: the no is there first, and the yes that comes after it links nothing.
  await plays("asks");
  await dialog("Grok Bot wants to link").waitFor();
  await plays("holdsAnswer", "yes", true);
  await approve();
  await bot("different").click();
  await dialog("Grok Bot is not linked").waitFor();
  await plays("holdsAnswer", "yes", false);
  await page.waitForTimeout(100);
  await dialog("Grok Bot is not linked").waitFor();
  assert.equal(
    await bot("so").textContent(),
    "Somebody else may have opened this address, so Ghost ended it. Nothing was linked.",
  );
  // What became of a question after a no is not for the yes to say.
  assert.equal(await page.locator("dialog[open] .ui-error").count(), 0);
  assert.deepEqual(await calls(), ["approve:ask-2:chats", "refuse:ask-2", "close-card"]);

  // The computer cannot end it: then that is what the card says, with what still works and why.
  await bot("again").click();
  await dialog("Link Grok Bot").waitFor();
  await plays("asks");
  await dialog("Grok Bot wants to link").waitFor();
  await plays("failsAnswer", "no", AWAY);
  await calls();
  await bot("different").click();
  await dialog("This address still works").waitFor();
  assert.match(
    await bot("not-so").textContent(),
    /^Ghost could not end it\. This address works until \d{1,2}[:.]\d{2}.*\. Nothing is linked unless you approve it\.$/,
  );
  await says(AWAY);
  await nothingYet();
  await keyboard("bot-end-again");
  await page.screenshot({ path: resolve(out, `${engine}-not-ended.png`) });
  await audit("the address still works");
  // The same call once more, and it stays what it is until that is answered.
  await plays("holdsAnswer", "no", true);
  await bot("end-again").click();
  await bot("end-again").getByText("Trying…", { exact: true }).waitFor();
  await bot("end-again").click({ force: true });
  assert.deepEqual(await calls(), ["refuse:ask-3", "refuse:ask-3"]);
  // Closed meanwhile, it is found as it was: the no, and not the question to be answered anew.
  await page.keyboard.press("Escape");
  await closed();
  assert.deepEqual(await calls(), []);
  await link("grok");
  await dialog("This address still works").waitFor();
  assert.equal(await bot("approve").count(), 0);
  await plays("failsAnswer", "no");
  await plays("holdsAnswer", "no", false);
  await dialog("Grok Bot is not linked").waitFor();
  assert.deepEqual(await calls(), ["close-card"]);
  await bot("done").click();
  await closed();

  // A yes came through before the computer could stop it, and its link cannot be taken back yet.
  await link("grok");
  await dialog("Link Grok Bot").waitFor();
  await plays("asks");
  await dialog("Grok Bot wants to link").waitFor();
  await plays("holdsAnswer", "yes", true);
  await plays("holdsAnswer", "no", true);
  await plays("failsAnswer", "no", AWAY);
  await approve();
  await bot("different").click();
  // The dialog is closed at that very moment. The no goes on, and what became of it is found.
  await page.keyboard.press("Escape");
  await closed();
  await plays("holdsAnswer", "yes", false);
  await page.getByRole("button", { name: "Link a bot", exact: true }).waitFor();
  await link("grok");
  await dialog("Grok Bot wants to link").waitFor();
  assert.equal(await bot("approve").isDisabled(), true);
  await plays("holdsAnswer", "no", false);
  await dialog("Grok Bot is still linked").waitFor();
  await says("It was approved before Ghost could stop it, and the link could not be taken back.");
  await says(AWAY);
  // Its first call changes nothing of that: it is never drawn as a link that is wanted.
  await plays("callsFirst");
  await page.waitForTimeout(100);
  await dialog("Grok Bot is still linked").waitFor();
  assert.equal(await page.locator(".bot-pair-whole").count(), 0);
  await page.screenshot({ path: resolve(out, `${engine}-still-linked.png`) });
  await calls();
  await plays("failsAnswer", "no");
  await bot("end-again").click();
  await dialog("Grok Bot is not linked").waitFor();
  assert.deepEqual(await calls(), ["refuse:ask-4", "close-card"]);
  await bot("done").click();
  await closed();
  // Nothing is on the list: the page is the choice again.
  await page.getByTestId("remote-link-grok").waitFor();

  // Its link is gone here, and the relay has not said yet that the bot's keys are gone too. That is
  // not done either, and is said with what it waits for. Nobody has to wait for it here.
  await link("grok");
  await dialog("Link Grok Bot").waitFor();
  await plays("asks");
  await dialog("Grok Bot wants to link").waitFor();
  await plays("keepsKeys", AWAY);
  await plays("holdsAnswer", "no", true);
  await approve();
  await dialog("Linking Grok Bot").waitFor();
  await plays("asks");
  await dialog("Grok Bot wants to link").waitFor();
  await plays("holdsAnswer", "yes", true);
  await approve();
  await bot("different").click();
  await plays("holdsAnswer", "yes", false);
  await plays("holdsAnswer", "no", false);
  await dialog("Ghost is still ending the link").waitFor();
  await says(
    "Nothing can be done with the link any more, and Ghost goes on until all of it is ended.",
  );
  await says(AWAY);
  await nothingYet();
  await calls();
  await bot("end-again").click();
  await dialog("Ghost is still ending the link").waitFor();
  assert.deepEqual(await calls(), ["refuse:ask-6"]);
  // The computer goes on by itself, and what it says then is drawn.
  await plays("keepsKeys");
  await dialog("Grok Bot is not linked").waitFor();
  await says("Nothing is left of it.");
  await bot("done").click();
  await closed();

  // Refuse says the same with less: nobody else is said to have the address.
  await link("grok");
  await dialog("Link Grok Bot").waitFor();
  await plays("asks");
  await bot("refuse").click();
  await dialog("Grok Bot is not linked").waitFor();
  assert.equal(await bot("so").textContent(), "You refused it. Nothing was linked.");
  await keyboard("bot-done");
  await bot("again").click();
  await dialog("Link Grok Bot").waitFor();
  await plays("asks");
  await dialog("Grok Bot wants to link").waitFor();
  await plays("refusesOnPhone");
  await dialog("Grok Bot is not linked").waitFor();
  assert.equal(await bot("so").textContent(), "It was refused. Nothing was linked.");
  await on.close();
}

/** A yes: for the question that stands on the screen, and for no other. */
async function yes(browser, url, _out, engine) {
  const on = await tab(browser, url, engine);
  const { page, bot, dialog, calls, plays, link, approve, says } = on;
  await link("grok");
  await dialog("Link Grok Bot").waitFor();
  await calls();
  // A question that comes right under the hand was not what the hand was for: a press in the very
  // moment it is drawn asks for nothing.
  await page.evaluate(
    () =>
      new Promise((done) => {
        const comes = new MutationObserver(() => {
          const button = document.querySelector('[data-testid="bot-approve"]');
          if (!button) return;
          comes.disconnect();
          button.click();
          done();
        });
        comes.observe(document.body, { childList: true, subtree: true });
        window.remoteFixture.asks();
      }),
  );
  await dialog("Grok Bot wants to link").waitFor();
  await page.waitForTimeout(SETTLES_MS);
  assert.deepEqual(await calls(), []);
  // Another question takes its place just before the press, which still sees the old one.
  await page.evaluate(() => {
    const button = document.querySelector('[data-testid="bot-approve"]');
    window.remoteFixture.asks({ number: "91" });
    button.click();
  });
  await says("This is another sign-in than before.");
  assert.equal(await bot("number").locator("strong .sr-only").textContent(), "9 1");
  await page.waitForTimeout(SETTLES_MS);
  assert.deepEqual(await calls(), []);
  // It does not come through: that is said under it, and it can be said again.
  await plays("failsAnswer", "yes", AWAY);
  await bot("approve").click();
  await says(AWAY);
  await dialog("Grok Bot wants to link").waitFor();
  await plays("failsAnswer", "yes");
  // Pressed twice it is one yes.
  await bot("approve").dblclick();
  await dialog("Linking Grok Bot").waitFor();
  assert.deepEqual(await calls(), ["approve:ask-2:chats", "approve:ask-2:chats"]);
  await plays("callsFirst");
  await bot("done").click();
  await calls();

  // Linked before: the new link takes its place unless its person keeps both.
  await link("grok");
  await plays("asks");
  await dialog("Grok Bot wants to link").waitFor();
  const replace = page.getByRole("switch", { name: "Replace the link from today", exact: true });
  assert.equal(await replace.isChecked(), true);
  await approve();
  await dialog("Linking Grok Bot").waitFor();
  assert.deepEqual(await calls(), ["open-card:grok", "approve:ask-3:chats:replaces bot-2"]);
  await plays("callsFirst");
  await bot("done").click();
  await link("grok");
  await plays("asks");
  await replace.click();
  await approve();
  await dialog("Linking Grok Bot").waitFor();
  assert.equal((await calls()).at(-1), "approve:ask-4:chats");
  await plays("callsFirst");
  await bot("done").click();
  assert.equal(await page.locator(".settings-row.remote-item", { hasText: "Grok Bot" }).count(), 2);

  // Its bot was signed out and signs in again at the address it had: a yes renews that very link,
  // and it may do afterwards what stands there, which is what it had until somebody changes it.
  const [first] = await page.evaluate(() => window.remoteFixture.links());
  await plays("signsOut", first, "An old key of this bot was used again.", {
    full: true,
    ship: true,
    ship_unasked: true,
    day_limit: null,
  });
  await calls();
  await link("grok");
  await plays("asks", { kind: "grok", renews: first });
  await dialog("Grok Bot wants to link").waitFor();
  await says("Renews the link from today");
  await says("An old key of this bot was used again.");
  assert.equal(await bot("replace").count(), 0);
  for (const [id, on] of [
    ["chats", true],
    ["full", true],
    ["ship", true],
    ["ship_unasked", true],
    ["approve", false],
  ])
    assert.equal(await bot(`right-${id}`).isChecked(), on, id);
  await bot("right-ship_unasked").click();
  // One that was turned off can be turned on again: it does not leave the card.
  assert.equal(await bot("right-ship_unasked").isChecked(), false);
  await approve();
  await dialog("Linking Grok Bot").waitFor();
  assert.equal((await calls()).at(-1), "approve:ask-5:chats full ship");
  await plays("callsFirst");
  await bot("done").click();
  assert.equal(await page.locator(".settings-row.remote-item", { hasText: "Grok Bot" }).count(), 2);

  // Approved on the phone, the card here goes on by itself.
  await calls();
  await link("muse");
  await bot("give").click();
  await plays("asks");
  await plays("approvesOnPhone");
  await dialog("Linking muse.ai").waitFor();
  await plays("callsFirst");
  await dialog("muse.ai is linked").waitFor();
  assert.deepEqual(await calls(), ["open-card:muse", "open-bot:muse:message"]);
  await on.close();
}

/** Each bot's own way in: what it is given, what is opened, and what is made without a question. */
async function bots(browser, url, _out, engine) {
  const on = await tab(browser, url, engine);
  const { page, bot, dialog, calls, plays, link, says, copied, audit, keyboard } = on;
  const opened = async (id, name) => {
    await link(id);
    await dialog(`Link ${name}`).waitFor();
  };
  const shut = async () => {
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
  };
  // A message on the clipboard, and the bot opened beside it.
  for (const [id, name] of [
    ["muse", "Muse"],
    ["instinct", "Instinct"],
  ]) {
    await opened(id, name);
    await calls();
    assert.equal(await bot("give").textContent(), `Copy and open ${name}`);
    await bot("give").click();
    await says(`Copied. Paste it in ${name}, then approve it here.`);
    assert.deepEqual(await calls(), [`open-bot:${id}:message`]);
    assert.equal(await bot("give").textContent(), "Copy again");
    await shut();
  }
  // It does not open: the words are on the clipboard all the same, and that is said.
  await opened("grok", "Grok Bot");
  await plays("opensBots", false);
  await bot("give").click();
  await says("Copied, but Grok Bot did not open. Paste it there yourself.");
  await plays("opensBots", true);
  // By hand: the address alone, the code a page may ask for, and a key for one that cannot sign in.
  await bot("by-hand").locator("summary").click();
  await bot("by-hand").getByText("k7m2-9qd4", { exact: true }).waitFor();
  await audit("set up by hand");
  await shut();
  // Their own page takes the server, so it is opened with the address and there is no message.
  for (const [id, name, app, says_] of [
    ["poke", "Poke", "Poke", "Poke opened with the address filled in. Then approve it here."],
    ["dots", "Dots", "ChatGPT", "Copied. Paste the address in ChatGPT, then approve it here."],
    [
      "claude",
      "Claude",
      "Claude",
      "Claude opened with the address filled in. Then approve it here.",
    ],
  ]) {
    await opened(id, name);
    await calls();
    assert.equal(await bot("message").count(), 0, name);
    const button = await bot("give").textContent();
    assert.equal(button, id === "dots" ? `Copy and open ${app}` : `Open ${app}`);
    await bot("give").click();
    await says(says_);
    assert.deepEqual(await calls(), [`open-bot:${id}:message`]);
    await shut();
  }
  // Any other bot: the message in neutral words, and nothing Ghost could open.
  await opened("other", "your bot");
  assert.equal(await bot("give").textContent(), "Copy");
  await bot("give").click();
  await says("Copied. Send it to your bot, then approve it here.");
  assert.deepEqual(await calls(), ["open-card:any"]);
  await shut();

  // Hermes and OpenClaw can run on this computer. Where Ghost finds them that is what is set, no
  // address is asked for, and the link is made by the press that copies its command.
  await plays("findsHere", "hermes");
  for (const [id, name, here] of [
    ["hermes", "Hermes", true],
    ["openclaw", "OpenClaw", false],
  ]) {
    await calls();
    await opened(id, name);
    assert.equal(await bot("where-here").isChecked(), here, name);
    assert.equal(await bot("where-away").isChecked(), !here, name);
    if (!here) {
      await bot("where-here").click();
      await says("Send this to OpenClaw. Copying it makes the link.");
    }
    assert.ok(
      !(await calls()).some((call) => call.startsWith("link-here")),
      "not before the press",
    );
    await says("Its calls stay on this computer. What it reads goes to its model's maker.");
    await bot("rights-fold").locator("summary").click();
    await page.getByRole("switch", { name: "Answer for you", exact: true }).click();
    await bot("give").click();
    await says(`Copied. Send it to ${name} on this computer.`);
    assert.deepEqual(await calls(), [`link-here:${id}:chats approve`]);
    const command = await copied();
    if (command !== null)
      assert.match(command, new RegExp(`${id} mcp add ghost --command ".+ghost\\.exe"`));
    // Copied again it is the same link.
    await bot("give").click();
    assert.deepEqual(await calls(), []);
    await plays("callsFirst");
    await dialog(`${name} is linked`).waitFor();
    await bot("done").click();
  }

  // A key instead of the sign-in: made only by its own press, and shown once.
  await calls();
  await opened("other", "your bot");
  await bot("by-hand").locator("summary").click();
  await bot("use-key").click();
  await dialog("Link your bot with a key").waitFor();
  await keyboard("bot-make-key");
  await calls();
  await bot("make-key").click();
  await page.getByText("Key, shown once", { exact: true }).waitFor();
  assert.deepEqual(await calls(), ["make-key:any:chats"]);
  // Nothing takes the keyboard to a button here: the key is there to be kept first.
  await keyboard("card");
  await audit("the key");
  await shut();
  // And Ghost's helper, for a program on this computer that Ghost does not name.
  await opened("other", "your bot");
  await bot("by-hand").locator("summary").click();
  await bot("use-helper").click();
  await bot("make-command").click();
  await says("Add this command where your bot keeps its MCP servers, as a local one (stdio).");
  assert.equal((await calls()).at(-1), "link-here:any:chats");
  await on.close();
}

/** What is missing comes first, inside the card, and then it goes on by itself. */
async function missing(browser, url, _out, engine) {
  // Nobody is signed in: the account's own form, and then the message.
  let on = await tab(browser, url, engine, { query: "account=out" });
  await on.link("grok");
  await on.dialog("Link Grok Bot").waitFor();
  assert.deepEqual(await on.calls(), [], "nothing is asked for before that");
  const email = on.page.locator("dialog[open]").getByLabel("Email", { exact: false }).first();
  await email.waitFor();
  await on.page.waitForFunction(
    (field) => document.activeElement === field,
    await email.elementHandle(),
  );
  await email.fill("you@example.com");
  await on.page.keyboard.press("Enter");
  const code = on.page.locator("dialog[open]").getByLabel("Code", { exact: false }).first();
  await code.fill("123456");
  await on.page.keyboard.press("Enter");
  await on.bot("message").getByText(FIRST, { exact: true }).waitFor();
  await on.keyboard("bot-give");
  await on.close();

  // Remote access is off and would let others back in: its person decides that.
  on = await tab(browser, url, engine, { remote: true });
  await on.page.getByRole("switch", { name: "Remote access", exact: true }).click();
  await on.calls();
  await on.link("muse");
  await on.says("Remote access is off, and Muse needs it.");
  await on.says("Turning it on also lets back in 2 devices, 1 bot and 1 automation.");
  assert.deepEqual(await on.calls(), []);
  await on.bot("turn-on").click();
  await on.bot("message").getByText(FIRST, { exact: true }).waitFor();
  assert.deepEqual(await on.calls(), ["enabled:true", "open-card:muse"]);
  await on.close();

  // Only a computer counts. Replacing a bot cannot give this computer a place.
  on = await tab(browser, url, engine, { remote: true, query: "account=full&plan=full" });
  await on.link("muse");
  await on.says("Your plan has room for 2 computers. Sign out on one of them, or get Ghost Plus.");
  assert.deepEqual(await on.calls(), []);
  await on.bot("no-room").click();
  await on.link("grok");
  await on.bot("no-room").waitFor();
  assert.deepEqual(await on.calls(), []);
  await on.close();

  // All places taken, including this computer. Both a new and an existing bot can link.
  for (const kind of ["muse", "grok"]) {
    on = await tab(browser, url, engine, { remote: true, query: "account=full&plan=taken" });
    await on.link(kind);
    await on.bot("message").waitFor();
    assert.deepEqual(await on.calls(), [`open-card:${kind}`]);
    await on.close();
  }
}

/** How a card ends that nothing came of, and what is left behind when it is closed. */
async function ends(browser, url, _out, engine) {
  const on = await tab(browser, url, engine);
  const { page, bot, calls, plays, link, says, keyboard, audit } = on;
  const closed = () => page.waitForFunction(() => !document.querySelector("dialog[open]"));
  const access = page.getByRole("switch", { name: "Remote access", exact: true });
  // Closed before anybody had the address: it ends, and remote access is off again as it was.
  await link("grok");
  await bot("message").getByText(FIRST, { exact: true }).waitFor();
  assert.equal(await access.isChecked(), true);
  await page.keyboard.press("Escape");
  await closed();
  await page.waitForFunction(() => window.remoteFixture.calls().at(-1) === "enabled:false");
  assert.deepEqual(await calls(), [
    "enabled:true",
    "open-card:grok",
    "close-card",
    "enabled:false",
  ]);
  assert.equal(await access.isChecked(), false);
  // Closed once the bot has it: it lives on, and opened again it is the same one.
  await link("grok");
  await bot("give").click();
  await says("Grok Bot has it in its box.");
  await page.keyboard.press("Escape");
  await closed();
  await link("grok");
  await bot("message").getByText(SECOND, { exact: true }).waitFor();
  assert.deepEqual(await calls(), ["enabled:true", "open-card:grok", "open-bot:grok:message"]);

  // Its time is told only once that is soon over. Then it is over, and one press makes another.
  assert.doesNotMatch(await on.words(), /left/);
  await plays("cardLasts", 125_000);
  await page
    .locator("dialog[open]")
    .getByText(/^Waiting · 2:0\d left$/)
    .waitFor();
  await plays("cardLasts", 900);
  await says("This address ended. Make another.");
  await keyboard("bot-again");
  await audit("an address that is over");
  await calls();
  await page.keyboard.press("Enter");
  await bot("message").getByText(FIRST, { exact: true }).waitFor();
  assert.deepEqual(await calls(), ["open-card:grok"]);

  // The relay goes away under it, and comes back.
  await plays("offline", "The relay cannot be reached.");
  await says("Not connected. Trying again.");
  await plays("online");
  await says("Waiting for Grok Bot");
  // It broke: why, and once more.
  await plays("cardFails", "The relay is busy. Try again in a minute.");
  await says("The relay is busy. Try again in a minute.");
  await keyboard("bot-again");
  await audit("no address");
  await plays("refusesCard", "This computer asked for too many addresses. Wait a minute.");
  await bot("again").click();
  await says("This computer asked for too many addresses. Wait a minute.");
  // An address that takes its time: its place stands in the message, and a press waits for it.
  await plays("holdsCard", true);
  await calls();
  await bot("again").click();
  await says("Getting an address…");
  await bot("give").click();
  await page.waitForTimeout(LASTS_MS);
  assert.deepEqual(await calls(), ["open-card:grok"]);
  await plays("holdsCard", false);
  await says("Grok Bot has it in its box.");
  assert.deepEqual(await calls(), ["open-bot:grok:message"]);
  // Remote access goes off under it: the address went with it.
  await plays("cardGoes");
  await says("This address ended. Make another.");
  await on.close();
}

/** The longest names there are, in the smallest window: nothing scrolls and nothing sticks out. */
async function low(browser, url, _out, engine) {
  const on = await tab(browser, url, engine, { size: [960, 640] });
  const { page, bot, dialog, plays, link, approve } = on;
  const fits = async (what) => {
    await settled(page);
    // DialogPlace can still be holding the previous step's height between frames in WebKit.
    // Measure on the frame it finishes. A real overflow at rest must still fail.
    const cardAtRest = page.locator("dialog[open]:not([data-gliding]):not([data-waits])");
    await cardAtRest.waitFor();
    const { down, across } = await cardAtRest.evaluate((card) => {
      const body = card.querySelector(".g-dialog-body");
      const box = card.getBoundingClientRect();
      const out = [...card.querySelectorAll("*")].filter((node) => {
        const { left, right, width } = node.getBoundingClientRect();
        return width > 1 && (left < box.left - 0.5 || right > box.right + 0.5);
      });
      return {
        down: body.scrollHeight - body.clientHeight,
        across: Math.max(body.scrollWidth - body.clientWidth, out.length),
      };
    });
    assert.ok(down <= 0, `${what}: ${down}px more than fits the window`);
    assert.ok(across <= 0, `${what}: something sticks out at the side`);
  };
  const shut = async () => {
    await page.keyboard.press("Escape");
    await page.waitForFunction(() => !document.querySelector("dialog[open]"));
  };
  for (const id of ["grok", "muse", "instinct", "hermes", "openclaw", "poke", "dots", "claude"]) {
    await link(id);
    await page.locator("dialog[open]").waitFor();
    if (id === "hermes" || id === "openclaw") {
      await bot("where-here").click();
      await fits(`${id} on this computer`);
      await bot("where-away").click();
    }
    await bot("give").waitFor();
    await fits(id);
    await shut();
  }
  const NAME = "Wonderful Workflow Automation Research Assistant";
  const SITE = "connectors.agents.production.wonderful-workflows.example.com";
  await link("grok");
  await bot("give").click();
  for (const client of [
    {},
    { name: NAME, site: "x.ai", proven: false },
    { name: NAME, site: `connectors.agents.production.eu.grok.com`, proven: false },
    { name: NAME, site: SITE, proven: true },
    { name: NAME, site: SITE, proven: false },
    { name: NAME, site: "", proven: false },
    { name: "W".repeat(60), site: "", proven: false },
  ]) {
    await plays("asks", { client });
    await bot("approve").waitFor();
    await fits(`a question by ${JSON.stringify(client)}`);
  }
  // What became of it, under the same name.
  await plays("failsAnswer", "no", AWAY);
  await bot("different").click();
  await bot("not-so").waitFor();
  await fits("an address that still works");
  await plays("failsAnswer", "no");
  await bot("end-again").click();
  await bot("so").waitFor();
  await fits("an address that was ended");
  await bot("again").click();
  await bot("give").waitFor();
  await plays("asks", { client: { name: "W".repeat(60), site: "", proven: false } });
  await approve();
  await page.locator('dialog[open] [data-view="approved"]').waitFor();
  await fits("approved");
  await plays("callsFirst");
  await bot("first-words").waitFor();
  await fits("linked");
  await bot("done").click();
  // With links there the choice stands in the card, all nine of it, and the older link is a row more.
  await page.getByRole("button", { name: "Link a bot", exact: true }).click();
  await dialog("Link a bot").waitFor();
  await fits("the choice");
  await bot("pick-grok").click();
  await bot("give").waitFor();
  await plays("asks");
  await bot("replace").waitFor();
  await fits("a question with a link from before");
  // One whose link has every right there is signs in again, and then somebody else at its address.
  const [first] = await page.evaluate(() => window.remoteFixture.links());
  await plays(
    "signsOut",
    first,
    "An old key of this bot was used again, so somebody may have a copy of it. Ghost ended all its keys.",
    { full: true, ship: true, ship_unasked: true, approve: true, forms: true, full_access: true },
  );
  await plays("asks", { kind: "grok", renews: first });
  await bot("rights-fold").waitFor();
  await on.says("A yes renews the link from today.");
  await fits("a link that is renewed");
  await plays("asks", { client: { name: NAME, site: SITE, proven: true } });
  await fits("a link somebody else would renew");
  // Its link is gone here, and the relay has not said yet that its keys are.
  await plays("keepsKeys", AWAY);
  await plays("holdsAnswer", "yes", true);
  await approve();
  await plays("holdsAnswer", "no", true);
  await bot("different").click();
  await plays("holdsAnswer", "yes", false);
  await plays("holdsAnswer", "no", false);
  await dialog("Ghost is still ending the link").waitFor();
  await fits("a link that is still ending");
  await shut();
  // The ways round, before and after.
  for (const way of ["use-key", "use-helper"]) {
    await link("other");
    await bot("give").waitFor();
    await fits("another");
    await bot("by-hand").locator("summary").click();
    await bot(way).click();
    await fits(way);
    await bot(way === "use-key" ? "make-key" : "make-command").click();
    await page.locator("dialog[open] .bot-stands").waitFor();
    await fits(`${way}, made`);
    await shut();
  }
  await on.close();
  // What is missing first.
  for (const given of [
    { query: "account=out" },
    { query: "account=full&plan=full", remote: true },
    { query: "account=plus", remote: true, off: true },
  ]) {
    const one = await tab(browser, url, engine, { size: [960, 640], ...given });
    if (given.off)
      await one.page.getByRole("switch", { name: "Remote access", exact: true }).click();
    await one.link("instinct");
    await one.page.locator('dialog[open] [data-view]:not([data-view="reading"])').waitFor();
    const body = one.page.locator("dialog[open] .g-dialog-body");
    const more = await body.evaluate((node) => node.scrollHeight - node.clientHeight);
    assert.ok(more <= 0, `${given.query}: ${more}px more than fits the window`);
    await one.close();
  }
}

/** Where motion is reduced nothing is drawn, and in no card does anything start again by itself. */
async function still(browser, url, _out, engine) {
  for (const reducedMotion of ["reduce", "no-preference"]) {
    const on = await tab(browser, url, engine, { reducedMotion });
    const { page, bot, dialog, plays, link, approve } = on;
    /** What moves on the card: how often, and whether for ever. */
    const moving = () =>
      page.evaluate(() =>
        document
          .getAnimations()
          .filter(({ effect }) => effect?.target?.closest?.(".bot-pair"))
          .map(({ effect }) => effect.getTiming().iterations),
      );
    await link("grok");
    await dialog("Link Grok Bot").waitFor();
    if (reducedMotion === "reduce") assert.deepEqual(await moving(), [], "the pair before");
    await bot("give").click();
    await plays("asks");
    await approve();
    await dialog("Linking Grok Bot").waitFor();
    await plays("callsFirst");
    // A straight line has no height, which counts as nothing to be seen.
    await page.locator(".bot-pair-whole").waitFor({ state: "attached" });
    const runs = await moving();
    if (reducedMotion === "reduce") assert.deepEqual(runs, [], "the line is drawn");
    assert.ok(
      !runs.includes(Number.POSITIVE_INFINITY),
      "something on the card starts again by itself",
    );
    // However it came there, the line then stands whole.
    await settled(page);
    const whole = await page
      .locator(".bot-pair-whole")
      .evaluate((line) => Number.parseFloat(getComputedStyle(line).strokeDashoffset) || 0);
    assert.equal(whole, 0);
    await on.close();
  }
}

/** The same link in the list, with new rights and a daily limit. */
async function manage(browser, url, out, engine) {
  for (const theme of ["light", "dark"]) {
    const on = await tab(browser, url, engine, { remote: true, theme, size: [960, 640] });
    const { page, bot, calls } = on;
    await page
      .locator(".settings-row.remote-item")
      .getByRole("button", { expanded: false })
      .click();
    await page.getByTestId("remote-bot-manage").click();
    const dialog = page.getByRole("dialog");
    const press = async (name) => dialog.getByRole("button", { name, exact: true }).click();
    await press("Pause");
    await dialog.getByRole("button", { name: "Resume" }).waitFor();
    await press("Activity");
    await dialog.getByText("Sent a message").waitFor();
    await press("Show older");
    await dialog.getByText("Read a chat").waitFor();
    await press("Back");
    await press("Resume");
    await dialog.getByRole("button", { name: "Pause", exact: true }).waitFor();
    await bot("right-full").click();
    await bot("right-ship").click();
    await settled(page);
    await page.screenshot({ path: resolve(out, `manage-${engine}-${theme}.png`) });
    await press("Next");
    assert.equal(await bot("right-full_access").isDisabled(), true);
    assert.equal(await bot("right-ask-assistant").isDisabled(), true);
    await bot("brief").click();
    const morning = page.getByRole("option").nth(9);
    await morning.click();
    await bot("day-limit").fill("1000");
    assert.equal(await bot("rights-save").isDisabled(), true);
    await bot("day-limit").fill("9");
    await settled(page);
    await page.screenshot({ path: resolve(out, `limits-${engine}-${theme}.png`) });
    await press("Save");
    await dialog.waitFor({ state: "hidden" });
    await page.getByTestId("remote-bot-manage").click();
    assert.equal(await bot("right-ship").isChecked(), true);
    await press("Next");
    assert.equal(await bot("day-limit").inputValue(), "9");
    assert.equal(await bot("brief").getAttribute("data-value"), "8");
    await page.keyboard.press("Escape");
    await page.getByTestId("pause-bots").click();
    await press("Cancel");
    assert.ok(!(await calls()).includes("pause-bots:all:true"));
    await page.getByTestId("pause-bots").click();
    await press("Pause all");
    await page.getByRole("button", { name: "Resume all bots" }).waitFor();
    assert.ok((await calls()).includes("pause-bots:all:true"));
    await on.close();
  }
}

const PARTS = { manage, walk, who, no, yes, bots, missing, ends, low, still };

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    engines: { type: "string", default: engineList() },
    only: { type: "string", default: Object.keys(PARTS).join(",") },
  },
});
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/bot-card-browser");
const server = await previewServer(values.server);
try {
  await mkdir(out, { recursive: true });
  for (const engine of values.engines.split(",")) {
    const browser = await { chromium, webkit }[engine].launch({ headless: true });
    const seconds = [];
    try {
      for (const name of values.only.split(",")) {
        const part = PARTS[name];
        assert.ok(part, `--only takes ${Object.keys(PARTS).join(", ")}, not ${name}`);
        const began = Date.now();
        try {
          await part(browser, server.url, out, engine);
        } catch (failure) {
          failure.message = `${engine}, ${name}: ${failure.message}`;
          throw failure;
        }
        seconds.push(`${name} ${Math.round((Date.now() - began) / 1000)}`);
      }
    } finally {
      await browser.close();
    }
    console.log(`${engine}: the card that links a bot passed (seconds: ${seconds.join(", ")})`);
  }
} finally {
  server.close();
}
