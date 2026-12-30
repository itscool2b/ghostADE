/**
 * The Ghost on the person's other computers, used from this window (docs/remote-sessions.md, "From
 * another computer"): the group in the sidebar, one of them in the place of a chat, its tab in
 * Settings, and the dialog that adds one. Nothing connects anywhere and no native page is made. A
 * frame stands in for a computer's page (src/dev/computersFixture.ts) and lies above everything the
 * window draws, as the real one does; so where it lies, what shows over it, who has the keyboard and
 * what a person sees in every state are checked here. That only the page itself loads in it, and
 * what it may tell the app, is checked in Rust (src-tauri/src/computers/).
 *
 * Usage: node scripts/check-computers.mjs [--server URL] [--engines chromium,webkit] [--only open]
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import AxeBuilder, { settled } from "./audit.mjs";
import { chromium, engineList, webkit } from "./engines.mjs";
import { fewAtOnce } from "./lanes.mjs";
import { patience } from "./patience.mjs";
import { previewServer } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    engines: { type: "string", default: engineList() },
    only: { type: "string" },
  },
});
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/computers-browser");

const USUAL = { width: 1280, height: 820 };
const SMALL = { width: 960, height: 640 };
/** The stand-in of a computer's page. It is a page of its own, which nobody audits here. */
const STAND_IN = "iframe[data-fixture-computer]";

/** A pairing link in the shape a computer makes, whose first letter says what comes of it. */
const link = (letter) =>
  `https://onghost.dev/remote#${[letter.repeat(22), "p".repeat(11), "k".repeat(43)].join(".")}`;

/** A window with other computers beside it, and what a check asks about it. */
async function visit(browser, label, query, { look = "light", size = USUAL } = {}) {
  const context = await browser.newContext({ viewport: size, colorScheme: look });
  const page = await context.newPage();
  patience(page, 12000);
  const errors = [];
  uncaught(page, errors);
  await page.route("**/*", (route) =>
    new URL(route.request().url()).hostname === "127.0.0.1" ? route.continue() : route.abort(),
  );
  await page.goto(`${server.url}/?preview=computers${query}`);
  // The chats, or Settings over them.
  await page
    .getByRole("complementary", { name: "Sidebar" })
    .or(page.getByRole("tablist", { name: "What reaches this computer" }))
    .waitFor();
  const what = (words) => `${label}: ${words}`;
  const row = (id) => page.locator(`[data-testid="computer-row"][data-computer="${id}"]`);
  const self = {
    page,
    what,
    row,
    view: page.getByTestId("computer-view"),
    group: page.getByTestId("computers-group"),
    halted: page.getByTestId("computer-halted"),
    /** What the window asked the computers for, in order. */
    calls: () => page.evaluate(() => window.computersFixture.calls()),
    fixture: (name) => page.evaluate((key) => window.computersFixture[key](), name),
    say: (id, change) =>
      page.evaluate(([at, part]) => window.computersFixture.say(at, part), [id, change]),
    set: (key, value) =>
      page.evaluate(
        ([at, given]) => {
          window.computersFixture[at] = given;
        },
        [key, value],
      ),
    focused: () => page.evaluate(() => [...window.computersFixture.focused]),
    /** Until a computer's page lies exactly over the place the window keeps for it. */
    laid: async (id) => {
      await page
        .waitForFunction((at) => {
          const frame = window.computersFixture.page(at);
          const place = document.querySelector('[data-testid="computer-page"]');
          if (!frame || !place || frame.style.display === "none") return false;
          const [a, b] = [frame, place].map((node) => node.getBoundingClientRect());
          return (
            b.width > 300 &&
            b.height > 300 &&
            ["left", "top", "right", "bottom"].every((edge) => Math.abs(a[edge] - b[edge]) <= 1)
          );
        }, id)
        .catch(() => assert.fail(what(`the page of ${id} does not lie in its place`)));
    },
    /** Until a computer has answered: from then on nothing but the check says how it stands. */
    ready: (id) =>
      page.waitForFunction(
        (at) =>
          window.computersFixture
            .computers()
            .some(({ id, state }) => id === at && state === "ready"),
        id,
      ),
    /** Until no computer's page is over the window. */
    away: async () => {
      await page
        .waitForFunction(
          (frames) =>
            [...document.querySelectorAll(frames)].every(({ style }) => style.display === "none"),
          STAND_IN,
        )
        .catch(() => assert.fail(what("a computer's page is still over the window")));
    },
    /** Until this computer's page was given the keyboard `times` times. */
    typedInto: async (id, times) => {
      await page
        .waitForFunction(
          ([at, count]) =>
            window.computersFixture.focused.filter((one) => one === at).length >= count,
          [id, times],
        )
        .catch(() => assert.fail(what(`the page of ${id} did not get the keyboard`)));
    },
    /** Until the keyboard is where these words are, or in the element with this test id. */
    keyboard: async (words) => {
      await page
        .waitForFunction((given) => {
          const { ariaLabel, dataset, textContent } = document.activeElement;
          return [ariaLabel, dataset.testid, textContent].includes(given);
        }, words)
        .catch(() => assert.fail(what(`the keyboard is not at ${words}`)));
    },
    /** Axe over `within`, a part of the window, or over all of it. */
    audit: async (part, within) => {
      const axe = new AxeBuilder({ page });
      const { violations } = await (within ? axe.include(within) : axe.exclude(STAND_IN)).analyze();
      const found = violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ html }) => html)}`);
      assert.deepEqual(found, [], what(`accessibility of ${part}`));
    },
    shot: async (name) => {
      await settled(page);
      await page.screenshot({ path: resolve(out, `${label.replace(/\W+/g, "-")}-${name}.png`) });
    },
    /** Nothing goes past the window's edge, once the window has its size. */
    fits: async (part) => {
      const past = () => {
        const { scrollWidth, scrollHeight } = document.documentElement;
        return [scrollWidth - innerWidth, scrollHeight - innerHeight];
      };
      await page
        .waitForFunction(`(${past})().every((px) => px <= 0)`, null, { timeout: 3000 })
        .catch(async () => {
          assert.fail(what(`${part} goes past the window by ${await page.evaluate(past)}`));
        });
    },
    close: async () => {
      assert.deepEqual(errors, [], what("an error on the page"));
      await context.close();
    },
  };
  return self;
}

/** Whoever has no other computer sees nothing of this, and nothing of it runs. */
async function none(browser, label) {
  const t = await visit(browser, label, "&computers=none&chat");
  const { page, what } = t;
  await page.getByTestId("composer-input").waitFor();
  await page.waitForTimeout(400);
  assert.equal(await t.group.count(), 0, what("a group without a computer"));
  assert.equal(await page.getByText("Computers", { exact: true }).count(), 0, what("its name"));
  assert.deepEqual(
    await page.evaluate(() => {
      const { calls, following, dark, placements } = window.computersFixture;
      return { calls: calls(), following: following(), dark: dark(), placed: placements.length };
    }),
    { calls: [], following: 0, dark: null, placed: 0 },
    what("something of it runs"),
  );
  // The one way in from here: the palette.
  await page.keyboard.press("Control+k");
  const palette = page.locator("dialog.command-palette[open]");
  await palette.getByRole("combobox").fill("computer");
  await palette.getByRole("option", { name: /^Add a computer/ }).waitFor();
  assert.equal(await palette.getByText("One of your other computers").count(), 0, what("palette"));
  await palette.getByRole("option", { name: /^Add a computer/ }).click();
  // Its tab is in view, and the button is the one that was meant.
  await page.getByRole("tab", { name: "Computers 0" }).waitFor();
  assert.equal(
    await page.getByRole("tab", { name: "Computers 0" }).getAttribute("aria-selected"),
    "true",
    what("the palette leads to the tab"),
  );
  await page.getByText("No other computers yet", { exact: true }).waitFor();
  await page.getByTestId("computers-add").waitFor();
  await t.close();
}

/** The group in the sidebar: where it stands, what a row says, folded, searched and in a tip. */
async function sidebar(browser, label, look) {
  const t = await visit(
    browser,
    label,
    "&chat&computers=studio:ready:2,attic:away,old:removed,barn:ready",
    { look },
  );
  const { page, what, row, group } = t;
  await row("studio").waitFor();
  // It is the last thing in the list that scrolls: under the projects and the way to the archive.
  assert.equal(
    await group.evaluate((node) => node === node.parentElement.lastElementChild),
    true,
    what("the group is not last"),
  );
  assert.deepEqual(
    await page.getByTestId("computer-row").locator(".chat-row-title").allTextContents(),
    ["studio", "attic", "old", "barn"],
    what("the order"),
  );
  for (const [id, words, mark] of [
    ["studio", "Connected now · 2 chats need you", "2"],
    ["attic", "Not reachable · Last seen 3 hours ago", "3h"],
    ["old", "It does not know this computer any more", ""],
    ["barn", "Connected now", ""],
  ]) {
    assert.equal(await row(id).getAttribute("aria-description"), words, what(id));
    const end = row(id).locator(":scope > :not(.chat-row-mark, .chat-row-title)");
    assert.equal(
      (await end.count()) ? (await end.textContent()).trim() : "",
      mark,
      what(`${id}: the end of its row`),
    );
  }
  await t.audit("the group", ".chat-computers");
  await t.shot("sidebar");

  // Folded it still says that somebody there waits; the keyboard folds it and unfolds it.
  const heading = group.getByRole("button", { name: "Computers", exact: true });
  await heading.focus();
  await page.keyboard.press("Enter");
  await row("studio").waitFor({ state: "detached" });
  await group.getByRole("img", { name: "A chat on another computer needs you" }).waitFor();
  await page.keyboard.press("Enter");
  await row("studio").waitFor();

  // What waits is answered there: the row and the bell say so by themselves.
  const bell = page.getByTestId("notifications-bell");
  await bell.click();
  const notices = page.getByTestId("computer-notice");
  assert.equal(await notices.count(), 2, what("the bell"));
  await notices.first().getByText("On studio: Codex wants to run a command").waitFor();
  await page.evaluate(() => window.computersFixture.waits("studio", 0));
  await notices.first().waitFor({ state: "detached" });
  assert.equal(await row("studio").getAttribute("aria-description"), "Connected now", what("told"));
  await page.keyboard.press("Escape");
  await t.close();
}

/** One in the place of a chat: how it opens, where it lies, and every way it goes again. */
async function open(browser, label, look) {
  const t = await visit(browser, label, "&chat", { look });
  const { page, what, row, view } = t;
  const header = page.getByTestId("chat-header");
  await header.waitFor();
  await row("studio").click();
  await t.laid("studio");
  await t.typedInto("studio", 1);
  assert.deepEqual(await t.calls(), ["show:studio"], what("its page is asked for once"));
  assert.equal(await header.count(), 0, what("the chat is still there"));
  assert.equal(await row("studio").getAttribute("aria-current"), "true", what("its row"));
  assert.equal(
    await page.locator('.chat-row[aria-current="true"]').count(),
    1,
    what("one row alone is chosen"),
  );
  // The focus of this window rests where the page is.
  await t.keyboard("Ghost on studio");
  // This window's sidebar is still there, and the page wears the window's look.
  await page.getByRole("button", { name: "New chat", exact: true }).first().waitFor();
  assert.equal(await t.fixture("dark"), look === "dark", what("the look it was told"));
  await t.audit("a computer that is open", ".chat-main");
  await t.shot("open");

  // The place moves with the sidebar and with the window.
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
  await t.laid("studio");
  await page.setViewportSize(SMALL);
  await t.laid("studio");
  await t.fits("a computer in the smallest window");
  await page.setViewportSize(USUAL);
  await page.getByRole("button", { name: "Expand sidebar", exact: true }).click();
  await t.laid("studio");

  // Back is the chat that was here.
  await page.getByTestId("computer-back").click();
  await header.waitFor();
  await t.away();
  assert.equal(await view.count(), 0, what("Back leaves it there"));
  await page.locator(".chat-header-title", { hasText: "Fix the checkout total" }).waitFor();

  // Another chat takes its place, and so does New chat; from there Back leads to New chat.
  await row("studio").click();
  await t.laid("studio");
  await page.locator(".chat-row", { hasText: "Rewrite the onboarding guide" }).click();
  await page.locator(".chat-header-title", { hasText: "Rewrite the onboarding guide" }).waitFor();
  await t.away();
  assert.equal(await view.count(), 0, what("a chat was opened over it"));
  await page.getByRole("button", { name: "New chat", exact: true }).first().click();
  await page.getByTestId("new-chat").waitFor();
  await row("studio").click();
  await t.laid("studio");
  assert.equal(await page.getByTestId("new-chat").count(), 0, what("New chat is still there"));

  // From one computer to the next only that one's page shows, and Back still leads to New chat.
  await row("attic").click();
  await t.laid("attic");
  await page.waitForFunction(
    () => window.computersFixture.page("studio").style.display === "none",
    null,
  );
  await page.getByTestId("computer-back").click();
  await page.getByTestId("new-chat").waitFor();
  await t.away();
  await t.close();
}

/** What Ghost opens lies under a native page: the page's picture stands in, and the keyboard comes. */
async function under(browser, label) {
  const t = await visit(browser, label, "&open=studio");
  const { page, what } = t;
  await t.laid("studio");
  await t.typedInto("studio", 1);
  const place = page.getByTestId("computer-page");
  const picture = place.locator("img");
  const given = async () => (await t.focused()).length;

  // The palette, by the shortcut pressed inside the page: it comes to this window.
  const before = await given();
  await page.evaluate(() => window.computersFixture.press("k"));
  const palette = page.locator("dialog.command-palette[open]");
  await palette.waitFor();
  await t.away();
  await picture.waitFor();
  assert.equal(await t.fixture("taken"), 1, what("the keyboard is asked back once"));
  await palette.getByRole("combobox").fill("studio");
  await palette.getByRole("option", { name: /^Open studio/ }).waitFor();
  await page.keyboard.press("Escape");
  await palette.waitFor({ state: "detached" });
  await t.laid("studio");
  await t.typedInto("studio", before + 1);
  await picture.waitFor({ state: "detached" });

  // The bell opens beside the sidebar, over the page.
  await page.getByTestId("notifications-bell").click();
  await page.getByTestId("computer-notice").first().waitFor();
  await t.away();
  await picture.waitFor();
  // Its row leads to that very chat there, and the bell closes.
  await page
    .getByTestId("computer-notice")
    .nth(1)
    .getByRole("button", { name: "Open", exact: true })
    .click();
  await t.laid("studio");
  assert.equal((await t.calls()).at(-1), "show:studio:there-2", what("the chat that was meant"));
  await page.getByTestId("computer-notice").first().waitFor({ state: "hidden" });

  // A name beside the folded sidebar lies over the page too: a computer's says what it is.
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
  await t.laid("studio");
  await page.getByRole("button", { name: "Dashboard", exact: false }).first().hover();
  await t.away();
  await page.mouse.move(700, 400);
  await t.laid("studio");
  // The open computer's own name is in the bar over its page, so no tip hides the page for it.
  await page.getByTestId("rail-computer").first().hover();
  await page.waitForTimeout(300);
  await t.laid("studio");
  await page.evaluate(() => window.computersFixture.press("\\"));
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).waitFor();

  // Ghost's own shortcuts work with the keyboard in the page: the first chat, New chat, Settings.
  await page.evaluate(() => window.computersFixture.press("1"));
  await page.getByTestId("chat-header").waitFor();
  await t.away();
  await t.row("studio").click();
  await t.laid("studio");
  await page.evaluate(() => window.computersFixture.press("n"));
  await page.getByTestId("new-chat").waitFor();
  await t.away();
  await t.close();
}

/** Every state in which there is no page to show: what it says, and that its remedy is one. */
async function states(browser, label, look) {
  const t = await visit(browser, label, "&open=studio&computers=studio:ready", { look });
  const { page, what, halted } = t;
  await t.laid("studio");
  for (const [state, title, remedies] of [
    ["removed", "studio does not know this computer any more", ["Pair again", "Remove"]],
    ["unpaired", "studio is not paired any more", ["Pair again", "Remove"]],
    ["elsewhere", "Another workspace is open on studio", ["Try again", "Pair again"]],
    ["version", "The Ghost on studio does not match this one", ["Try again"]],
    ["unreached", "Ghost's website could not be reached", ["Try now"]],
    ["stopped", "The page of studio stopped", ["Open again"]],
  ]) {
    await t.say("studio", { state, open: !["unreached", "stopped"].includes(state) });
    await halted.getByRole("heading", { name: title }).waitFor();
    await t.away();
    assert.deepEqual(
      await halted.getByRole("button").allTextContents(),
      remedies,
      what(`${state}: what can be done`),
    );
    assert.equal(
      await halted.locator(".g-button-primary").count(),
      1,
      what(`${state}: one button leads`),
    );
    assert.doesNotMatch(await halted.textContent(), /[\u2013\u2014]/, what(`${state}: a dash`));
  }
  await t.audit("a computer that stopped", ".chat-main");
  await t.shot("stopped");
  // Trying again wakes it, whatever it was.
  await halted.getByRole("button", { name: "Open again" }).click();
  await t.laid("studio");
  await t.ready("studio");
  assert.equal((await t.calls()).at(-1), "show:studio:again", what("asked again"));

  // While it is there its page speaks for itself, and what it waits for stands over it.
  const said = page.locator(".computer-standing");
  for (const [state, words] of [
    ["away", "Not reachable · Last seen"],
    ["signed_out", "Not signed in to its Ghost account"],
    ["paused", "Its plan has no room for this computer"],
  ]) {
    await t.say("studio", { state, seen_at: Date.now() - 7_200_000 });
    await said.getByText(words).waitFor();
    await t.laid("studio");
  }
  await t.say("studio", { state: "ready" });
  await said.getByText("Its plan has no room for this computer").waitFor({ state: "detached" });
  assert.equal((await said.textContent()).trim(), "", what("ready says nothing"));

  // On its way for longer than a moment, and one that could not be opened at all.
  await t.fixture("holdOpening");
  await t.say("studio", { state: "asleep", open: false });
  await page.getByTestId("computer-opening").getByText("Opening studio…").waitFor();
  await t.away();
  await t.fixture("finishOpening");
  await t.laid("studio");
  await t.ready("studio");
  await t.set("refuses", "Ghost could not open a page. Restart Ghost, then try again.");
  await t.say("studio", { state: "asleep", open: false });
  await halted.getByRole("heading").waitFor();
  await halted.getByText("Restart Ghost, then try again.").waitFor();
  await t.set("refuses", null);
  await halted.getByRole("button").first().click();
  await t.laid("studio");
  await t.ready("studio");

  // Pairing again keeps its place: the dialog is over the pane, and its row is the old one.
  await t.say("studio", { state: "removed" });
  await halted.getByRole("button", { name: "Pair again" }).click();
  const dialog = page.getByRole("dialog", { name: "Pair studio again" });
  await dialog.getByTestId("computers-link").waitFor();
  await t.keyboard("computers-link");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  // Taken off the list, it leaves the pane as it was before.
  await halted.getByRole("button", { name: "Remove" }).click();
  await t.view.waitFor({ state: "detached" });
  await t.group.waitFor({ state: "detached" });
  assert.equal((await t.calls()).at(-1), "remove:studio", what("removed"));
  await t.close();

  // A system that cannot show one says so in its place, and offers nothing that cannot help.
  const off = await visit(browser, `${label}, unavailable`, "&open=studio&computers-off", { look });
  await off.halted.getByRole("heading", { name: "Other computers cannot be shown here" }).waitFor();
  assert.equal(await off.halted.getByRole("button").count(), 0, off.what("no remedy"));
  assert.deepEqual(await off.calls(), [], off.what("and none is asked for"));
  await off.close();
}

/** A pressed notification leads to that chat there, from wherever the person is. */
async function notified(browser, label) {
  const t = await visit(browser, label, "&settings");
  const { page, what } = t;
  await page.getByRole("tab", { name: "Computers 2" }).waitFor();
  await page.waitForFunction(() => window.computersFixture.following() > 0);
  await page.evaluate(() => window.computersFixture.notified("studio", "there-1"));
  await t.laid("studio");
  assert.equal(await page.getByRole("tab", { name: "Computers 2" }).count(), 0, what("Settings"));
  assert.equal((await t.calls()).at(-1), "show:studio:there-1", what("the chat that asked"));

  // The look the window takes while it is open goes on to the page.
  await page.emulateMedia({ colorScheme: "dark" });
  await page.waitForFunction(() => window.computersFixture.dark() === true);
  await page.emulateMedia({ colorScheme: "light" });
  await page.waitForFunction(() => window.computersFixture.dark() === false);

  // The palette opens one by its name.
  await page.getByTestId("computer-back").click();
  await t.away();
  await page.keyboard.press("Control+k");
  const palette = page.locator("dialog.command-palette[open]");
  await palette.getByRole("combobox").fill("attic");
  await palette.getByRole("option", { name: /^Open attic/ }).click();
  await t.laid("attic");
  await t.close();
}

/** The tab in Settings and the dialog: adding one, every way that can go, and taking one off. */
async function settings(browser, label, look) {
  const t = await visit(browser, label, "&settings&computers=studio:ready:1,attic:away", { look });
  const { page, what } = t;
  const tab = (count) => page.getByRole("tab", { name: `Computers ${count}` });
  const panel = page.getByRole("tabpanel", { name: /^Computers/ });
  const item = (name) => page.locator(".settings-row.remote-item", { hasText: name });
  await tab(2).waitFor();
  await panel.getByText("Use the Ghost on your other computers from this one.").waitFor();
  const add = page.getByTestId("computers-add");
  // It needs neither this computer's own remote access nor its account: both are off here.
  assert.equal(await page.getByRole("switch", { name: "Remote access" }).isChecked(), false);
  assert.equal(await add.isEnabled(), true, what("a computer can be added"));
  assert.equal(await page.locator(".g-button-primary:visible").count(), 1, what("one leads"));
  await t.audit("the tab");
  await t.shot("tab");

  // A row says how it stands; opened, what to do about it, and Open and Remove by name.
  await item("studio").getByText("Connected now · 1 chat needs you").waitFor();
  await item("attic").getByText("Not reachable · Last seen 3 hours ago").waitFor();
  await item("attic").getByRole("button", { expanded: false }).click();
  await item("attic").getByText("Turn it on and open Ghost there.", { exact: false }).waitFor();
  await item("attic").getByText("Encrypted end to end", { exact: false }).waitFor();
  await t.audit("an opened row");

  // The dialog: the way to a link, and the field that takes it.
  await add.click();
  const dialog = page.getByRole("dialog", { name: "Add a computer" });
  const field = dialog.getByTestId("computers-link");
  const connect = dialog.getByTestId("computers-connect");
  await field.waitFor();
  assert.equal(await dialog.getByRole("listitem").count(), 3, what("three steps to a link"));
  await t.keyboard("computers-link");
  assert.equal(await connect.isDisabled(), true, what("nothing to connect to yet"));
  await t.audit("the dialog");
  await t.shot("dialog");
  // What is no link, and a computer that does not answer: said in the dialog, ready to paste over.
  for (const [pasted, words] of [
    ["https://example.com/remote", "That is not a pairing link."],
    [link("o"), "The other computer does not answer."],
  ]) {
    await field.fill(pasted);
    await connect.click();
    await dialog.getByRole("alert").getByText(words, { exact: false }).waitFor();
    await page.waitForFunction(() => {
      const box = document.querySelector('[data-testid="computers-link"]');
      return box === document.activeElement && box.selectionEnd - box.selectionStart > 10;
    });
  }
  await t.audit("the dialog's refusal");
  await field.press("End");
  await page.keyboard.type("x");
  await dialog.getByRole("alert").waitFor({ state: "detached" });
  // Closed while it connects: nothing is added.
  await t.set("takes", 400);
  await field.fill(link("c"));
  await field.press("Enter");
  await dialog.getByText("Connecting to it. This takes a few seconds.").waitFor();
  assert.equal(await connect.textContent(), "Connecting…", what("it says that it is at it"));
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await dialog.waitFor({ state: "detached" });
  assert.equal((await t.calls()).at(-1), "cancel-add", what("the adding is called off"));
  await page.waitForTimeout(2200);
  await tab(2).waitFor();
  // Added, by the name it gave itself: it can be opened from there.
  await t.set("takes", 60);
  await add.click();
  await field.fill(link("a"));
  await field.press("Enter");
  await dialog.getByText("Connected to workshop.", { exact: false }).waitFor();
  await t.keyboard("Open workshop");
  assert.equal(await dialog.locator("input").count(), 0, what("the link is not shown again"));
  assert.doesNotMatch(await page.content(), /aaaaaaaaaa/, what("the link stays nowhere"));
  await t.audit("the dialog's end");
  await t.shot("added");
  await page.keyboard.press("Enter");
  await t.laid("workshop");
  await page.locator(".chat-header-title", { hasText: "workshop" }).waitFor();

  // Its bar leads back to the tab.
  await page.getByTestId("computer-manage").click();
  await tab(3).waitFor();
  await t.away();
  // One that is there is told, and goes without a word; one that is not says so.
  await item("workshop").getByRole("button", { expanded: false }).click();
  await page.getByRole("button", { name: "Remove workshop" }).click();
  await tab(2).waitFor();
  assert.equal(await page.getByTestId("computers-untold").count(), 0, what("workshop was told"));
  const attic = page.getByRole("button", { name: "Remove attic" });
  if ((await attic.count()) === 0)
    await item("attic").getByRole("button", { expanded: false }).click();
  await attic.click();
  await tab(1).waitFor();
  await page.getByTestId("computers-untold").getByText("attic is gone from here.").waitFor();
  await t.audit("a computer that could not be told");
  await t.shot("untold");

  // From a page that cannot say how it stands: it asks the person itself.
  await add.click();
  await field.fill(link("q"));
  await connect.click();
  await dialog.getByText("press Pair this browser there", { exact: false }).waitFor();
  await dialog.getByRole("button", { name: "Done" }).click();
  await dialog.waitFor({ state: "detached" });
  await item("Another computer").getByText("Open it to see how it stands").waitFor();
  await item("Another computer").getByRole("button", { expanded: false }).click();
  await page.getByRole("button", { name: "Open Another computer" }).click();
  await t.laid("another-computer");
  await t.close();
}

/** The smallest window: the tab, the dialog's longest step and a long list each have room. */
async function small(browser, label) {
  const many = Array.from({ length: 16 }, (_, at) => `machine-${at + 1}:ready:${at % 3}`).join(",");
  const t = await visit(browser, label, `&settings&computers=${many}`, { size: SMALL });
  const { page, what } = t;
  await page.getByTestId("computers-add").click();
  const dialog = page.getByRole("dialog", { name: "Add a computer" });
  await dialog.getByTestId("computers-link").fill(link("o"));
  await dialog.getByTestId("computers-connect").click();
  await dialog.getByRole("alert").waitFor();
  const box = await dialog.boundingBox();
  assert.ok(
    box.x >= 0 && box.y >= 0 && box.x + box.width <= 960 && box.y + box.height <= 640,
    what("the dialog is in the window"),
  );
  await t.fits("the dialog");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await page.getByRole("button", { name: "Back to chats" }).click();
  // A long list scrolls with the projects, and its last computer can be reached and opened.
  const last = t.row("machine-16");
  await last.scrollIntoViewIfNeeded();
  await last.click();
  await t.laid("machine-16");
  await t.fits("a long list");
  // The folded sidebar keeps the open one and three at most, so the chats keep theirs.
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
  await page.getByTestId("rail-computer").first().waitFor();
  assert.equal(await page.getByTestId("rail-computer").count(), 3, what("the folded sidebar"));
  await t.laid("machine-16");
  await t.shot("folded");
  await t.close();
}

const light = (part) => (browser, label) => part(browser, label, "light");
const dark = (part) => (browser, label) => part(browser, label, "dark");
const PARTS = {
  none,
  "sidebar light": light(sidebar),
  "sidebar dark": dark(sidebar),
  "open light": light(open),
  "open dark": dark(open),
  under,
  "states light": light(states),
  "states dark": dark(states),
  notified,
  "settings light": light(settings),
  "settings dark": dark(settings),
  small,
};

const server = values.server ? { url: values.server, close() {} } : await previewServer();
try {
  await mkdir(out, { recursive: true });
  const names = Object.keys(PARTS).filter((name) => !values.only || name.startsWith(values.only));
  assert.ok(names.length > 0, `Unknown part: ${values.only}`);
  for (const engine of values.engines.split(",")) {
    const launcher = { chromium, webkit }[engine];
    assert.ok(launcher, `Unsupported engine: ${engine}`);
    const browser = await launcher.launch();
    try {
      await fewAtOnce(names, async (name) => {
        const began = performance.now();
        await PARTS[name](browser, `${engine} ${name}`);
        const seconds = Math.round((performance.now() - began) / 1000);
        console.log(`${engine} ${name}: passed in ${seconds} s`);
      });
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}
