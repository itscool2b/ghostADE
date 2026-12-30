/**
 * A chat is set aside until later, and comes back (`?preview=tour&aside`). By the keyboard alone and
 * by mouse: the times it offers, a time of one's own and one that is refused, what the open chat
 * says then and its way back. It leaves the sidebar, the folded rail and Ctrl+1 to 9, stands under
 * Snoozed by when it comes back, and one press there brings it back, on top. When it comes back is
 * the core's to say (crates/ghost-core/src/session/snooze.rs): here the fixture says it.
 *
 * The page's clock stands at a Wednesday morning in New York, so the words are always the same.
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "./audit.mjs";
import { takeClock } from "./clock.mjs";
import { checkEngines } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const NOW = new Date("2026-12-30T10:12:00-05:00");
const [CHECKOUT, SEARCH, GUIDE] = [
  "Fix the checkout total",
  "Add search to the catalog",
  "Rewrite the onboarding guide",
];

/** Text as somebody reads it: an engine may put a narrow space before AM. */
const read = async (locator) => (await locator.textContent()).replace(/\s+/gu, " ").trim();
const readAll = async (locator) =>
  (await locator.allTextContents()).map((text) => text.replace(/\s+/gu, " ").trim());

/** What the checks ask of a window. */
function windowOf(page) {
  const rows = page.getByTestId("chat-row");
  const chat = (title) => rows.filter({ hasText: title });
  const own = {
    page,
    rows,
    chat,
    titles: () => page.getByTestId("chat-row-title").allTextContents(),
    snoozed: page.getByTestId("chats-snoozed"),
    dialog: page.getByRole("dialog", { name: "Set aside" }),
    notice: page.getByTestId("chat-set-aside"),
    menu: page.locator(`summary[aria-label="Chat details and controls"]`).locator("visible=true"),
    button: (name) => page.getByRole("button", { name, exact: true }),
    /** The words of what holds the keyboard. */
    held: () =>
      page.evaluate(() =>
        document.activeElement === document.body
          ? null
          : (document.activeElement.getAttribute("aria-label") ??
            document.activeElement.textContent.replace(/\s+/gu, " ").trim()),
      ),
    holds: async (name, what) => {
      for (let look = 0; look < 40 && (await own.held()) !== name; look++)
        await page.waitForTimeout(50);
      assert.equal(await own.held(), name, what);
    },
    /** Presses what is named as the keyboard does: it is focused, and Enter is pressed. */
    enter: async (locator) => {
      await locator.focus();
      await page.keyboard.press("Enter");
    },
    /** The open chat's own menu, to the dialog. */
    ask: async () => {
      await own.menu.click();
      await page.getByTestId("chat-set-aside-menu").click();
      await own.dialog.waitFor();
    },
    /** Waits until the list shows these chats and no others, in this order. */
    lists: async (expected, what) => {
      const shown = (titles) =>
        JSON.stringify(
          [...document.querySelectorAll('[data-testid="chat-row-title"]')].map(
            (node) => node.textContent,
          ),
        ) === titles;
      await page
        .waitForFunction(shown, JSON.stringify(expected), { timeout: 10_000 })
        .catch(() => {});
      assert.deepEqual(await own.titles(), expected, what);
    },
    command: async (words, name) => {
      await page.keyboard.press("ControlOrMeta+k");
      await page.locator("dialog.command-palette[open]").waitFor();
      await page.getByRole("combobox").fill(words);
      await page.getByRole("option", { name }).first().click();
    },
  };
  return own;
}

/** From a row's own menu to the list and back, with the keyboard alone. */
async function byKeys(open, what) {
  const w = await open("&history");
  await w.lists([CHECKOUT, SEARCH], what("the projects show their chats"));
  assert.equal(await w.snoozed.count(), 0, what("no list of snoozed chats while there are none"));

  await w.enter(w.button(`Options for ${SEARCH}`));
  await w.page.getByRole("dialog", { name: "Chat options" }).waitFor();
  await w.enter(w.button("Set aside…"));
  await w.dialog.waitFor();
  assert.deepEqual(
    await readAll(w.dialog.locator("fieldset button")),
    [
      "Later todayToday, 2:00 PM",
      "Tomorrow morningTomorrow, 9:00 AM",
      "Next weekMonday, 9:00 AM",
      "Until it needs meWhen it asks, fails or is done",
      "Choose a time…",
    ],
    what("each time says what it comes to"),
  );
  // It opens on the first, arrows go through them and around, and Escape changes nothing.
  assert.match(await w.held(), /^Later today/, what("the first has the keyboard"));
  await w.page.keyboard.press("ArrowUp");
  assert.equal(await w.held(), "Choose a time…");
  await w.page.keyboard.press("Home");
  await w.page.keyboard.press("ArrowDown");
  assert.match(await w.held(), /^Tomorrow morning/);
  await w.page.keyboard.press("Escape");
  await w.dialog.waitFor({ state: "detached" });
  await w.lists([CHECKOUT, SEARCH], what("Escape sets nothing aside"));

  await w.enter(w.button(`Options for ${SEARCH}`));
  await w.enter(w.button("Set aside…"));
  await w.dialog.waitFor();
  await w.page.keyboard.press("ArrowDown");
  await w.page.keyboard.press("Enter");
  await w.dialog.waitFor({ state: "detached" });
  await w.lists([CHECKOUT], what("it left the list"));
  assert.equal(await read(w.snoozed), "Snoozed1", what("and stands under Snoozed"));
  await w.holds(`Options for ${CHECKOUT}`, what("the keyboard goes on with the row in its place"));

  await w.enter(w.snoozed);
  await w.lists([SEARCH], what("the list of what is set aside"));
  await w.holds("Back to projects", what("the way back takes the keyboard over"));
  assert.equal(await read(w.chat(SEARCH).locator(".chat-row-time")), "Tomorrow");
  assert.match(
    (await w.chat(SEARCH).getAttribute("title")).replace(/\s+/gu, " "),
    /Set aside until tomorrow, 9:00 AM$/,
  );
  await w.enter(w.button(`Bring back ${SEARCH}`));
  await w.page.getByText("No snoozed chats.").waitFor();
  await w.holds("Back to projects", what("nothing is left but the way back"));
  await w.page.keyboard.press("Enter");
  await w.lists([SEARCH, CHECKOUT], what("it is back, on top"));
  assert.equal(await w.snoozed.count(), 0, what("and its list is gone"));
}

/** From the open chat: a time of one's own, what is refused, what it says then and its way back. */
async function fromTheChat(open, what) {
  const w = await open("&open");
  await w.ask();
  await w.button("Choose a time…").click();
  const time = w.page.getByTestId("set-aside-time");
  const typed = async () => (await time.inputValue()).replace(" ", "T");
  assert.equal(await typed(), "2026-12-31T09:00", what("it begins with tomorrow"));
  // Where an engine shows plain text for it, its name says how to write one.
  const plain = await time.evaluate((node) => node.type === "text");
  assert.equal(await w.page.getByLabel("year-month-day hour:minute").count(), plain ? 1 : 0);
  assert.equal(await time.evaluate((node) => node === document.activeElement), true);
  await time.fill("");
  assert.equal(await w.button("Set aside").isDisabled(), true, what("no time, nothing to set"));
  await time.fill("2026-12-30T09:00");
  await w.button("Set aside").click();
  assert.equal(
    await read(w.dialog.getByRole("alert")),
    "That time has passed. Choose a later one.",
  );
  assert.equal(await typed(), "2026-12-30T09:00", what("what was typed is still there"));
  await w.lists([CHECKOUT, SEARCH, GUIDE], what("nothing left the list"));

  await time.fill("2027-01-01T08:30");
  await time.press("Enter");
  await w.dialog.waitFor({ state: "detached" });
  await w.lists([SEARCH, GUIDE], what("the chat left the list, open as it is"));
  assert.equal(await read(w.notice), "Set aside until Friday, 8:30 AM.Bring back");
  assert.equal(await w.notice.getAttribute("role"), "status");

  // Asked again, it says what it replaces. Until it needs somebody has no time.
  await w.menu.click();
  assert.equal(await read(w.page.getByTestId("chat-set-aside-menu")), "Bring back");
  await w.page.keyboard.press("Escape");
  await w.command("aside for longer", /Set this chat aside for longer/);
  await w.dialog.waitFor();
  assert.equal(
    await read(w.dialog.locator("p").first()),
    "Set aside until Friday, 8:30 AM. What you choose here takes its place.",
  );
  await w.page.getByTestId("set-aside-needed").click();
  await w.dialog.waitFor({ state: "detached" });
  await w.notice.getByText("Set aside until it needs you.").waitFor();

  // The way back is the undo.
  await w.notice.getByRole("button", { name: "Bring back" }).click();
  await w.notice.waitFor({ state: "detached" });
  await w.lists([CHECKOUT, SEARCH, GUIDE], what("it is back on top"));
}

/** By name: the commands, and what the core refuses. */
async function byName(open, what) {
  const w = await open("&open&aside");
  await w.command("snooze until tomorrow", /Set aside until tomorrow, 9:00\sAM/u);
  await w.lists([SEARCH, GUIDE], what("one command sets it aside"));
  await w.command("bring this chat back", /Bring this chat back/);
  await w.lists([CHECKOUT, SEARCH, GUIDE], what("and one brings it back"));
  // It asks something: waiting until it needs you is refused, where the reason can be read.
  await w.page.evaluate(
    (at) =>
      window.tourFixture.tell({
        chat_id: "tour-checkout",
        status: "running",
        needs_attention: true,
        title: null,
        updated_at: at,
      }),
    NOW.getTime(),
  );
  await w.page.getByRole("region", { name: "Needs you" }).waitFor();
  await w.command("until it needs me", /Set aside until it needs me/);
  await w.dialog.waitFor();
  assert.equal(
    await read(w.dialog.getByRole("alert")),
    "This chat needs you already. See to it first, or choose a time.",
  );
  await w.page.getByTestId("set-aside-today").click();
  await w.dialog.waitFor({ state: "detached" });
  // Asked before it was set aside: nothing says so any more but its row in that list.
  await w.page.getByRole("region", { name: "Needs you" }).waitFor({ state: "detached" });

  // One that is set aside is still found by its name.
  await w.command("payment", /Upgrade the payment library/);
  await w.notice.getByText("Set aside until tomorrow").waitFor();
  await w.command("snoozed chats", /Show snoozed chats/);
  await w.button("Back to projects").waitFor();
}

/** The list of what is set aside, how it empties, and what else no longer counts such a chat. */
async function theList(open, what) {
  const w = await open("&aside");
  const [payments, vendors, stock, terms] = [
    "Upgrade the payment library",
    "Compare the two search providers",
    "Watch the stock import",
    "Go through the reader’s comments",
  ];
  await w.lists([CHECKOUT, SEARCH, GUIDE], what("none of them is in the projects"));
  // Two of them have an agent at work, which the Dashboard's row does not count.
  assert.equal(
    await w.page.getByTestId("dashboard-button").getAttribute("aria-label"),
    "Dashboard",
  );
  assert.equal(await read(w.snoozed), "Snoozed4");
  await w.snoozed.click();
  await w.lists([payments, vendors, stock, terms], what("by when each comes back"));
  assert.deepEqual(await readAll(w.page.locator(".chat-row-time")), ["Tomorrow", "Sun", "Jan 23"]);
  assert.equal(
    await w.page.getByTestId("dashboard-button").getAttribute("aria-label"),
    "Dashboard",
  );

  // Folded, the sidebar's marks and its shortcuts are the projects' chats, whichever list was open.
  await w.page.getByRole("button", { name: "Collapse sidebar" }).click();
  await w.rows.first().waitFor({ state: "hidden" });
  assert.equal(await w.page.getByTestId("rail-chat").count(), 0, what("no mark for one at work"));
  await w.page.keyboard.press("Control+1");
  await w.page.getByTestId("composer-input").waitFor();
  assert.equal(await w.page.getByTestId("rail-chat").getAttribute("data-tip"), CHECKOUT);
  await w.page.getByRole("button", { name: "Expand sidebar" }).click();
  await w.lists([payments, vendors, stock, terms], what("the list is as it was"));

  // One press brings a chat back, and leaves the others where they are.
  await w.chat(vendors).hover();
  await w.button(`Bring back ${vendors}`).click();
  await w.lists([payments, stock, terms], what("it left at one press"));
  // One comes back by itself, because its agent asks: the core says so, and nothing else has to.
  await w.page.evaluate(
    (at) =>
      window.tourFixture.tell({
        chat_id: "tour-stock",
        status: "running",
        needs_attention: true,
        title: null,
        updated_at: at,
      }),
    NOW.getTime() + 60_000,
  );
  await w.lists([payments, terms], what("it left by itself"));
  await w.button("Back to projects").click();
  await w.lists([stock, vendors, CHECKOUT, SEARCH, GUIDE], what("both are back, on top"));
  assert.match(await read(w.page.getByRole("region", { name: "Needs you" })), new RegExp(stock));
  assert.equal(await read(w.snoozed), "Snoozed2");
}

/** A chat that cannot be brought back says why, in the list and over its message box. */
async function refused(open, what) {
  const w = await open("&aside=stuck&open=tour-payments");
  await w.notice.getByRole("button", { name: "Bring back" }).click();
  await w.page.getByRole("alert").filter({ hasText: "It could not be brought back" }).waitFor();
  assert.equal(
    await read(w.notice),
    "It could not be brought back. The database is not open.Bring back",
    what("over the message box"),
  );
  await w.snoozed.click();
  await w.chat("Upgrade the payment library").hover();
  await w.button("Bring back Upgrade the payment library").click();
  const error = w.page.getByTestId("chats-error");
  await error.waitFor();
  assert.match(await read(error), /The database is not open\./, what("in the list"));
  await error.getByRole("button", { name: "Retry" }).click();
  await error.waitFor({ state: "detached" });
}

/** Both looks in the smallest window: nothing is cut off, and nothing hides behind a color. */
async function looks(open, out, engine) {
  const looked = async (w, name) => {
    const scan = await new AxeBuilder({ page: w.page })
      .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"])
      .analyze();
    assert.deepEqual(scan.violations, [], `${engine} ${name}`);
    const wide = await w.page.evaluate(() =>
      [
        "html",
        ".g-dialog[open]",
        ".set-aside-choices > *",
        ".chat-project-scroll",
        ".conversation-notice",
      ]
        .flatMap((part) => [...document.querySelectorAll(part)])
        .filter((node) => node.scrollWidth > node.clientWidth + 1)
        .map((node) => node.className || node.tagName),
    );
    assert.deepEqual(wide, [], `${engine} ${name}: nothing is wider than its place`);
    await w.page.screenshot({ path: resolve(out, `${engine}-${name}.png`) });
  };
  for (const theme of ["light", "dark"]) {
    const w = await open(`&aside&open=tour-payments&theme=${theme}`, { colorScheme: theme });
    await w.notice.waitFor();
    await looked(w, `${theme}-chat`);
    await w.snoozed.click();
    await w.chat("Watch the stock import").hover();
    await looked(w, `${theme}-list`);
    await w.command("aside for longer", /Set this chat aside for longer/);
    await w.dialog.waitFor();
    await w.button("Choose a time…").click();
    await w.page.getByTestId("set-aside-time").fill("2026-01-01T09:00");
    await w.button("Set aside").click();
    await w.dialog.getByRole("alert").waitFor();
    await looked(w, `${theme}-dialog`);
  }
}

const out = fileURLToPath(new URL("../../../target/set-aside-browser/", import.meta.url));
await mkdir(out, { recursive: true });
const url = await previewUrl();
for (const [engine, browserType] of checkEngines()) {
  const browser = await browserType.launch();
  try {
    for (const [name, walk] of Object.entries({
      byKeys,
      fromTheChat,
      byName,
      theList,
      refused,
      looks,
    })) {
      const contexts = [];
      const errors = [];
      const open = async (query, options) => {
        const context = await browser.newContext({
          viewport: walk === looks ? { width: 960, height: 640 } : { width: 1280, height: 860 },
          colorScheme: "light",
          reducedMotion: "reduce",
          locale: "en-US",
          timezoneId: "America/New_York",
          ...options,
        });
        contexts.push(context);
        const page = await context.newPage();
        patience(page);
        uncaught(page, errors);
        // Axe opens a page of its own, which a clock that was taken does not allow.
        if (walk !== looks) await takeClock(page, { time: NOW });
        await page.goto(`${url}/?preview=tour${query}`);
        await page.getByTestId("chat-row").first().waitFor();
        return windowOf(page);
      };
      if (walk === looks) await walk(open, out, engine);
      else await walk(open, (words) => `${engine}, ${name}: ${words}`);
      assert.deepEqual(errors, [], `${engine}, ${name}`);
      for (const context of contexts) await context.close();
    }
    console.log(
      `${engine}: chats set aside and brought back, by keys, by mouse and by name, passed`,
    );
  } finally {
    await browser.close();
  }
}
