/**
 * Scripted checks of the Automations page (`?preview=automations`, docs/automations.md): everything
 * that starts by itself, the dialogs that make and change one, and what leads there from the chats.
 * Nothing starts and nothing connects.
 *
 * `--only <part>`, more of them with commas: page, rows, made, form, address, states, long, window.
 */
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import AxeBuilder from "./audit.mjs";
import { choose, chosen, labels } from "./choose.mjs";
import { escapeByItself, patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { uncaught } from "./uncaught.mjs";

const THEMES = ["light", "dark"];
const SIZES = [
  [1280, 860],
  [960, 640],
];
/** Every page begins on this Wednesday morning, wherever and whenever the check runs. */
const MORNING = Date.parse("2026-12-30T07:12:00+01:00");

/** Sets a page's calendar to that morning. Its clock goes on from there, and its timers are its own. */
const from = (start) => {
  const real = Date;
  const ahead = start - real.now();
  const now = () => real.now() + ahead;
  globalThis.Date = new Proxy(real, {
    construct: (date, given, self) =>
      Reflect.construct(date, given.length === 0 ? [now()] : given, self),
    get: (date, name, self) => (name === "now" ? now : Reflect.get(date, name, self)),
  });
};

/** What the rows say: the name, when and where, how the last run went, what asks for a look, on. */
const ROWS = [
  [
    "Morning triage",
    "Weekdays at 09:00 · web · next today at 09:00",
    "Done 1 hour ago",
    null,
    true,
  ],
  [
    "Update the dependencies",
    "Mon, Wed and Fri at 18:30 · api / server · next today at 18:30",
    "Working",
    null,
    true,
  ],
  ["Look for flaky tests", "Every 3 hours · web · next today at 10:12", "Needs you", null, true],
  [
    "Sort the support inbox",
    "Every 30 minutes · web · next in half an hour",
    "Waits in its chat",
    null,
    true,
  ],
  [
    "Check the links in the docs",
    "Weekdays at 09:00 · web · next today at 09:00",
    "Failed 1 hour ago",
    "Codex reached its usage limit. It resets at 14:00.",
    true,
  ],
  [
    "Write the release notes",
    "Fridays at 16:00 · web · next on Friday at 16:00",
    "Done 11 days ago",
    "Missed on Friday at 16:00: this computer was off or asleep, or Ghost was closed.",
    true,
  ],
  [
    "Sum up the day",
    "Every day at 20:00 · web",
    "Not run yet",
    "It is due, and starts when another one is done.",
    true,
  ],
  ["Tidy the old branches", "Weekdays at 09:00 · api / server", "Not run yet", null, false],
  [
    "Run the benchmarks",
    "Every 6 hours · web",
    "Failed 3 hours ago",
    "Ghost switched it off. Its last 3 runs failed. The last one: The benchmarks need a GPU, and none was found.",
    false,
  ],
];

/** One look of the page, with what the parts of the check ask of it again and again. */
class Look {
  constructor(page, url, engine, theme, out) {
    Object.assign(this, { page, url, engine, theme, out });
    this.errors = [];
    this.automations = page.getByRole("dialog", { name: "Automations", exact: true });
    this.making = page.getByRole("dialog", { name: "New automation", exact: true });
    this.editing = page.getByRole("dialog", { name: "Edit schedule", exact: true });
    this.rows = page.getByTestId("schedule");
    this.next = page.getByTestId("automation-next");
    this.create = page.getByTestId("schedule-create");
    this.message = page.getByTestId("schedule-message");
    this.line = page.getByTestId("schedule-next");
  }

  /** Opens the preview, `query` as its address has it. The page is open unless that says otherwise. */
  async open(query = "") {
    await this.page.goto(
      `${this.url}/?preview=automations&theme=${this.theme}${query && `&${query}`}`,
    );
    if (!/\b(closed|window)\b/.test(query))
      await this.automations.getByRole("heading", { name: "On a schedule" }).waitFor();
  }

  row(name) {
    return this.rows.filter({ has: this.page.locator(".g-card-name", { hasText: name }) });
  }

  /** Opens a row's menu and presses what is called so in it. */
  async menu(name, item) {
    await this.row(name).getByTestId("schedule-more").click();
    await this.page.getByRole("menuitem", { name: item, exact: true }).click();
  }

  calls() {
    return this.page.evaluate(() => window.schedulesFixture.calls());
  }

  /** The last schedule the page asked to save. */
  async saved() {
    const calls = (await this.calls()).filter((call) => call.startsWith("save:"));
    return JSON.parse(calls.at(-1)?.slice(5) ?? "null");
  }

  /** What the page asked the window to open. */
  opened() {
    return this.page.evaluate(() => document.body.dataset.opened ?? null);
  }

  focused() {
    return this.page.evaluate(() => {
      const { activeElement } = document;
      return activeElement?.dataset.testid ?? activeElement?.className ?? null;
    });
  }

  /** Waits until the keyboard is where it belongs: a dialog that goes hands it back a moment later. */
  focuses(testId) {
    return this.page.waitForFunction((id) => document.activeElement?.dataset.testid === id, testId);
  }

  /** Goes on with the keyboard until it is there, as many presses as a person would bear. */
  async tabTo(testId) {
    const key = this.engine === "webkit" && process.platform === "darwin" ? "Alt+Tab" : "Tab";
    const passed = [];
    for (let press = 0; press < 12; press += 1) {
      await this.page.keyboard.press(key);
      const at = await this.focused();
      if (at === testId) return;
      passed.push(at);
    }
    assert.fail(`the keyboard does not come to ${testId}, but to ${passed.join(", ")}`);
  }

  /** What every row says. The one that starts in half an hour says so for a minute. */
  async said() {
    const rows = await this.rows.evaluateAll((all) =>
      all.map((row) => {
        const text = (selector) => row.querySelector(selector)?.textContent.trim() ?? null;
        return [
          text(".g-card-name"),
          text(".g-card-line:not(.automation-remark)"),
          text(".automation-last"),
          text(".automation-remark"),
          row.querySelector('[data-testid="schedule-enabled"]').checked,
        ];
      }),
    );
    return rows.map(([name, line, ...rest]) => [
      name,
      line.replace(/in (28|29|30) minutes$/, "in half an hour"),
      ...rest,
    ]);
  }

  /** Nothing reaches out of what it is in, and no control stands on a word. */
  async fits(where) {
    const wrong = await this.page.evaluate(() => {
      const found = [];
      const wide = (node, name) => {
        if (node && node.scrollWidth > node.clientWidth)
          found.push(`${name} is ${node.scrollWidth - node.clientWidth}px too wide`);
      };
      wide(document.documentElement, "the window");
      wide(document.querySelector(".automations .overlay-page"), "the page");
      for (const body of document.querySelectorAll("dialog[open] .g-dialog-body"))
        wide(body, "the dialog");
      for (const dialog of document.querySelectorAll("dialog.g-dialog[open]")) {
        const box = dialog.getBoundingClientRect();
        if (box.top < 0 || box.bottom > innerHeight + 0.5)
          found.push("the dialog leaves the window");
      }
      for (const row of document.querySelectorAll(".automations .g-card-row")) {
        const name = row.querySelector(".g-card-name")?.textContent;
        const box = row.getBoundingClientRect();
        const text = row.querySelector(":scope > .g-card-text")?.getBoundingClientRect();
        const aside = row.querySelector(":scope > .g-card-aside")?.getBoundingClientRect();
        if (aside && (aside.left < box.left || aside.right > box.right + 0.5))
          found.push(`the controls of ${name} leave its row`);
        if (aside && text && text.right > aside.left + 0.5 && text.bottom > aside.top + 0.5)
          found.push(`the controls of ${name} stand on its words`);
      }
      return found;
    });
    assert.deepEqual(wrong, [], where);
  }

  /**
   * The page as it stands: it fits, axe finds nothing, and its picture is kept. `about`: the one
   * part of the window axe looks at, where the rest belongs to other checks.
   */
  async audit(name, about) {
    await this.fits(name);
    const axe = new AxeBuilder({ page: this.page });
    const { violations } = await (about ? axe.include(about) : axe).analyze();
    assert.deepEqual(violations, [], name);
    const { width } = this.page.viewportSize();
    await this.page.screenshot({
      path: resolve(this.out, `${this.engine}-${this.theme}-${width}-${name}.png`),
    });
  }
}

/** Runs one part on a page of its own. */
async function look(browser, url, engine, out, run, { theme = "light", size = SIZES[0] } = {}) {
  const context = await browser.newContext({
    viewport: { width: size[0], height: size[1] },
    colorScheme: theme,
    reducedMotion: "reduce",
    locale: "en-GB",
    timezoneId: "Europe/Berlin",
  });
  try {
    await context.addInitScript(from, MORNING);
    const page = await context.newPage();
    patience(page, 12000);
    const one = new Look(page, url, engine, theme, out);
    uncaught(page, one.errors);
    await run(one);
    assert.deepEqual(one.errors, []);
  } finally {
    await context.close();
  }
}

/** The page: both cards, every row in its state, and what may be pressed. */
async function checkPage(l) {
  const { page, automations } = l;
  await l.open("remote=on");
  assert.deepEqual(await automations.getByRole("heading").allTextContents(), [
    "Automations",
    "On a schedule",
    "When something is sent",
  ]);
  assert.match(
    await page.getByTestId("automations-summary").textContent(),
    /^Next: in (29|30) minutes, Sort the support inbox$/,
  );
  assert.deepEqual(await l.said(), ROWS);
  assert.equal(
    await automations.locator(".g-button-primary").count(),
    1,
    "one filled button on the page",
  );
  // It is said once that the computer has to be on, and the rest is folded.
  await automations
    .getByText("They start while this computer is on and Ghost is open, in the tray too.", {
      exact: true,
    })
    .waitFor();
  const how = automations.locator("details", { hasText: "How schedules run" });
  assert.equal(await how.evaluate((node) => node.open), false);
  await l.audit("page");
  await how.locator("summary").click();
  await how.getByText("After three failed runs in a row", { exact: false }).waitFor();
  await l.audit("fold");

  // What starts when something is sent: the automations of Settings > Remote access.
  const sent = automations.locator(".settings-row", { hasText: "CI failures" });
  await sent.getByText("In web. Last used 5 hours ago", { exact: false }).waitFor();
  assert.equal(await page.getByTestId("automations-remote-enabled").isChecked(), true);
  await sent.scrollIntoViewIfNeeded();
  await l.audit("page-foot");
}

/** What a row's own controls do. */
async function checkRows(l) {
  const { page } = l;
  await l.open("closed");
  const opener = page.getByTestId("automations-button");
  await opener.click();
  await l.rows.first().waitFor();

  // Ghost switched one off: that is news until somebody looked at the page, and told once.
  await page.waitForFunction(() => window.schedulesFixture.calls().includes("seen"));
  assert.equal((await l.calls()).filter((call) => call === "seen").length, 1);

  // How the last run went opens its chat, and the page goes.
  await page
    .getByRole("button", { name: "Done 1 hour ago, Morning triage: open its chat" })
    .click();
  await l.automations.waitFor({ state: "detached" });
  assert.equal(await l.opened(), "chat:chat-triage");
  await opener.click();
  await l.rows.first().waitFor();
  // One that has not run has nothing to open.
  assert.equal(await l.row("Sum up the day").getByTestId("schedule-last").count(), 0);

  // The switch. One that is on says when it is next; off, it does not.
  const tidy = l.row("Tidy the old branches");
  const on = tidy.getByTestId("schedule-enabled");
  await on.click();
  await tidy.getByText("next today at 09:00", { exact: false }).waitFor();
  assert.equal(await on.isChecked(), true);
  await on.click();
  await page.waitForFunction(() => window.schedulesFixture.calls().at(-1) === "enable:tidy:false");
  await tidy.getByText("Weekdays at 09:00 · api / server", { exact: true }).waitFor();

  // What was refused stands under its row until the next press, and the switch says what is so.
  await page.evaluate(() => window.schedulesFixture.refuse("This schedule was changed just now."));
  await on.click();
  const refusal = tidy.getByRole("alert");
  assert.equal(await refusal.textContent(), "This schedule was changed just now.");
  assert.equal(await on.isChecked(), false);
  await l.audit("refused");
  await on.click();
  await refusal.waitFor({ state: "detached" });

  // Switched on again, one that Ghost had switched off says no more than why its last run failed.
  const bench = l.row("Run the benchmarks");
  await bench.getByTestId("schedule-enabled").click();
  await bench
    .getByText("The benchmarks need a GPU, and none was found.", { exact: true })
    .waitFor();

  // Run now, from the menu. While a run goes on there is no other.
  await l.menu("Morning triage", "Run now");
  const triage = l.row("Morning triage");
  await triage.getByTestId("schedule-last").filter({ hasText: "Working" }).waitFor();
  assert.equal((await l.calls()).at(-1), "run:triage");
  await triage.getByTestId("schedule-more").click();
  assert.equal(
    await page.getByRole("menuitem", { name: "Run now" }).getAttribute("aria-disabled"),
    "true",
  );
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });
  await page.evaluate(() =>
    window.schedulesFixture.refuse(
      "It has started 20 times in the last 24 hours, which is the most.",
    ),
  );
  await l.menu("Check the links in the docs", "Run now");
  await l
    .row("Check the links in the docs")
    .getByRole("alert")
    .getByText("It has started 20 times", { exact: false })
    .waitFor();

  // A right-click on a row opens the same menu.
  await l.row("Write the release notes").click({ button: "right" });
  assert.deepEqual(await page.getByRole("menuitem").allTextContents(), [
    "Run now",
    "Edit",
    "Duplicate",
    "Delete…",
  ]);
  await l.audit("menu");
  await page.keyboard.press("Escape");
  await page.getByRole("menu").waitFor({ state: "detached" });

  // A copy starts with all of the first one, and is another one.
  await l.menu("Update the dependencies", "Duplicate");
  await l.making.waitFor();
  assert.equal(
    await l.message.inputValue(),
    "Update the dependencies. Say what you did and what needs me.",
  );
  assert.equal(await chosen(page.getByTestId("schedule-place")), "folder-api");
  assert.equal(await chosen(page.getByTestId("schedule-agent")), "codex");
  await l.next.click();
  assert.equal(
    await page.getByTestId("schedule-name").inputValue(),
    "Update the dependencies copy",
  );
  assert.deepEqual(
    await page
      .getByTestId("schedule-days")
      .getByRole("checkbox", { checked: true })
      .evaluateAll((days) => days.map((day) => day.getAttribute("aria-label"))),
    ["Monday", "Wednesday", "Friday"],
  );
  await l.create.click();
  await l.making.waitFor({ state: "detached" });
  const copied = await l.saved();
  assert.equal(copied.id, null);
  assert.deepEqual(copied.when, { type: "at", hour: 18, minute: 30, days: [0, 2, 4] });
  assert.equal(await l.rows.count(), 10);
  assert.equal((await l.said()).at(-1)[0], "Update the dependencies copy");

  // Changing one keeps all that was not changed.
  await l.menu("Update the dependencies copy", "Edit");
  await l.editing.waitFor();
  assert.equal(await l.message.inputValue(), copied.message);
  await page.getByRole("tab", { name: "When it runs" }).click();
  await page.getByTestId("schedule-name").fill("Dependencies, on Mondays");
  for (const day of ["Wednesday", "Friday"])
    await page.getByRole("checkbox", { name: day }).uncheck({ force: true });
  await l.line.getByText("Next: Monday at 18:30. Uses your Codex account.").waitFor();
  await l.audit("edit");
  await page.getByTestId("schedule-save").click();
  await l.editing.waitFor({ state: "detached" });
  assert.deepEqual(await l.saved(), {
    ...copied,
    id: "made-10",
    name: "Dependencies, on Mondays",
    when: { ...copied.when, days: [0] },
  });
  assert.equal(
    (await l.said()).at(-1)[1],
    "Mondays at 18:30 · api / server · next on Monday at 18:30",
  );

  // Deleting asks first, and says what stays. Nothing goes with Cancel.
  await l.menu("Morning triage", "Delete…");
  const doomed = page.getByRole("dialog", { name: "Delete this schedule?" });
  await doomed
    .getByText(
      "Morning triage does not start again. The chats it started stay, and the one that works now goes on.",
      { exact: true },
    )
    .waitFor();
  await l.audit("delete");
  await doomed.getByRole("button", { name: "Cancel" }).click();
  await doomed.waitFor({ state: "detached" });
  assert.equal(await l.rows.count(), 10);
  await l.focuses("schedule-more");
  await l.menu("Morning triage", "Delete…");
  await page.evaluate(() => window.schedulesFixture.refuse("The database is busy."));
  await page.getByTestId("schedule-delete-now").click();
  await doomed.getByRole("alert").getByText("The database is busy.").waitFor();
  await page.getByTestId("schedule-delete-now").click();
  await doomed.waitFor({ state: "detached" });
  await triage.waitFor({ state: "detached" });
  // Its row is gone with its menu: the page has the keyboard.
  await page.waitForFunction(() => document.activeElement?.classList.contains("overlay-page"));

  // Escape closes the page, and its button has the keyboard again.
  await escapeByItself(page);
  await l.automations.waitFor({ state: "detached" });
  await l.focuses("automations-button");
}

/** One made by keyboard alone, from the button to its row. */
async function checkMade(l) {
  const { page } = l;
  const { keyboard } = page;
  await l.open("case=empty");
  await l.automations.getByText("Nothing on a schedule", { exact: true }).waitFor();
  await l.tabTo("automation-new");
  await keyboard.press("Enter");
  await l.making.waitFor();
  // The first question: what starts it. A time is what it begins with, and Enter goes on.
  await l.focuses("automation-starts-time");
  await l.making.getByRole("status").getByText("Step 1 of 3: What starts it").waitFor({
    state: "attached",
  });
  await keyboard.press("Enter");
  await l.focuses("schedule-message");
  await keyboard.type("Read the new issues, label them and tell me which ones need me.");
  await l.tabTo("schedule-place");
  await keyboard.press("Enter");
  await keyboard.press("ArrowDown");
  await keyboard.press("Enter");
  assert.equal(await chosen(page.getByTestId("schedule-place")), "folder-api");
  // The project's own agent comes with it, until somebody chooses another.
  assert.equal(await chosen(page.getByTestId("schedule-agent")), "codex");
  await l.tabTo("schedule-access-auto_edit");
  await keyboard.press("ArrowLeft");
  assert.equal(await page.getByTestId("schedule-access-ask").isChecked(), true);
  await l.tabTo("automation-next");
  await keyboard.press("Enter");
  await l.focuses("schedule-often");
  await l.making.getByRole("status").getByText("Step 3 of 3: When it runs").waitFor({
    state: "attached",
  });
  await keyboard.press("Enter");
  await keyboard.press("ArrowDown");
  await keyboard.press("ArrowDown");
  await keyboard.press("Enter");
  assert.equal(await chosen(page.getByTestId("schedule-often")), "hours");
  await l.tabTo("schedule-every");
  await keyboard.press("ControlOrMeta+A");
  await keyboard.type("6");
  await l.line.getByText("Next: today at 13:12. Uses your Codex account.").waitFor();
  await l.tabTo("schedule-chat-new");
  await keyboard.press("ArrowRight");
  assert.equal(await page.getByTestId("schedule-chat-same").isChecked(), true);
  await l.tabTo("schedule-worktree");
  await keyboard.press("Space");
  await l.tabTo("schedule-name");
  await keyboard.type("New issues");
  await l.tabTo("schedule-create");
  await keyboard.press("Enter");
  await l.making.waitFor({ state: "detached" });
  assert.deepEqual(await l.saved(), {
    id: null,
    name: "New issues",
    message: "Read the new issues, label them and tell me which ones need me.",
    folder_id: "folder-api",
    agent_id: "codex",
    model: null,
    effort: null,
    access: "ask",
    when: { type: "every", minutes: 360 },
    chat: "same",
    worktree: false,
  });
  await l.focuses("automation-new");
  assert.deepEqual(await l.said(), [
    ["New issues", "Every 6 hours · api / server · next today at 13:12", "Not run yet", null, true],
  ]);

  // Its menu by keyboard: the arrows go through it, and Escape comes back to its button.
  await l.tabTo("schedule-enabled");
  await l.tabTo("schedule-more");
  await keyboard.press("Enter");
  await l.focuses("schedule-run");
  await keyboard.press("ArrowDown");
  await l.focuses("schedule-edit-open");
  await escapeByItself(page);
  await l.focuses("schedule-more");
  // The page has not taken that Escape for its own.
  assert.equal(await l.automations.count(), 1);
}

/** What the form offers and refuses. */
async function checkForm(l) {
  const { page, message } = l;
  const access = (level) => page.getByTestId(`schedule-access-${level}`);
  await l.open("case=empty&new");
  await l.making.waitFor();
  // Making one with an address would turn remote access on, and says so before.
  await l.making.getByText("Making one turns remote access on.", { exact: false }).waitFor();
  await l.audit("new");
  await l.next.click();
  assert.equal(await l.next.isDisabled(), true, "nothing to do yet");
  await message.fill("  ");
  assert.equal(await l.next.isDisabled(), true, "blanks say nothing");
  await message.fill("Look at the failing builds");

  // What it may do starts at what new chats have, never at full access, and says what that means
  // while nobody is there.
  assert.equal(await access("auto_edit").isChecked(), true);
  await l.making.getByText("A run that asks waits for you.", { exact: false }).waitFor();
  await access("full_auto").check({ force: true });
  await l.making.getByText("You may not be there.", { exact: false }).waitFor();

  // Codex says what models it has; another agent has other ones.
  assert.equal(await page.getByTestId("schedule-model").isDisabled(), true);
  await l.making
    .getByText("Claude Code lists its models once one of its chats has started.", { exact: true })
    .waitFor();
  await choose(page.getByTestId("schedule-agent"), { label: "Codex" });
  await choose(page.getByTestId("schedule-model"), { label: "GPT-5.5 Codex" });
  await choose(page.getByTestId("schedule-thinking"), { label: "High" });
  await l.audit("new-what");
  await choose(page.getByTestId("schedule-agent"), { label: "Claude Code" });
  assert.equal(await chosen(page.getByTestId("schedule-model")), "");
  assert.equal(await chosen(page.getByTestId("schedule-thinking")), "");
  // Neither an agent that is not here nor the demo is offered beside real ones, and no worktree
  // Ghost made is a place to work in.
  assert.deepEqual(await labels(page.getByTestId("schedule-agent")), [
    "Claude Code",
    "Codex",
    "Grok Build",
  ]);
  assert.deepEqual(await labels(page.getByTestId("schedule-place")), [
    "web",
    "api / server",
    "api / client",
    "api / old (folder not found)",
    "notes",
  ]);

  // An agent that only works with full access is given that here or nowhere.
  await access("ask").check({ force: true });
  await choose(page.getByTestId("schedule-agent"), { label: "Grok Build" });
  await l.making
    .getByText("Grok Build always works with full access. Choose it here to go on.", {
      exact: true,
    })
    .waitFor();
  assert.equal(await access("ask").count(), 0);
  assert.equal(await access("full_auto").isChecked(), false);
  assert.equal(await l.next.isDisabled(), true);
  await l.audit("new-full-only");
  await access("full_auto").check({ force: true });
  await l.next.click();

  // When: the core says what is wrong with it, under the fields, and nothing can be made then.
  const often = page.getByTestId("schedule-often");
  const every = page.getByTestId("schedule-every");
  await l.line.getByText("Next: today at 09:00. Uses your Grok Build account.").waitFor();
  await choose(often, { label: "Every few minutes" });
  await every.fill("5");
  await l.line.getByText("Leave at least 15 minutes between two runs.", { exact: true }).waitFor();
  assert.equal(await every.getAttribute("aria-invalid"), "true");
  assert.equal(await l.create.isDisabled(), true);
  await l.audit("new-wrong");
  await every.fill("");
  await l.line.getByText("Say every how many minutes it starts.", { exact: true }).waitFor();
  await every.fill("15");
  await l.line
    .getByText(
      "Next: in 15 minutes. Uses your Grok Build account. It rests after 20 runs in 24 hours.",
      { exact: true },
    )
    .waitFor();
  assert.equal(await every.getAttribute("aria-invalid"), null);
  await choose(often, { label: "Every few hours" });
  await every.fill("200");
  await l.line.getByText("Leave at most a week between two runs.", { exact: true }).waitFor();
  await choose(often, { label: "On chosen days" });
  const days = page.getByTestId("schedule-days").getByRole("checkbox");
  assert.equal(await days.count(), 7);
  for (let day = 0; day < 5; day += 1) await days.nth(day).uncheck({ force: true });
  await l.line.getByText("Choose at least one day.", { exact: true }).waitFor();
  assert.equal(await l.create.isDisabled(), true);
  await days.nth(6).check({ force: true });
  await l.line.getByText("Next: Sunday at 09:00.", { exact: false }).waitFor();
  await page.getByTestId("schedule-time").fill("");
  await l.line.getByText("Choose a time of the day.", { exact: true }).waitFor();
  await page.getByTestId("schedule-time").fill("21:45");
  await l.line.getByText("Next: Sunday at 21:45.", { exact: false }).waitFor();
  await l.audit("new-when");

  // Back keeps all of it. A folder without Git has no worktree to offer.
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await l.focuses("schedule-message");
  assert.equal(await message.inputValue(), "Look at the failing builds");
  assert.equal(await access("full_auto").isChecked(), true);
  await choose(page.getByTestId("schedule-place"), { label: "notes" });
  await l.next.click();
  await l.line.getByText("Next: Sunday at 21:45.", { exact: false }).waitFor();
  assert.equal(await page.getByTestId("schedule-worktree").count(), 0);

  // What the core refuses is said, and all that was written stays.
  await page.evaluate(() =>
    window.schedulesFixture.refuse("Grok Build is not on this computer. Choose another agent."),
  );
  await l.create.click();
  await l.making
    .getByRole("alert")
    .getByText("Grok Build is not on this computer. Choose another agent.", { exact: true })
    .waitFor();
  await l.audit("new-refused");
  assert.equal(await l.rows.count(), 0);

  // Closed by mistake, what was written is there again.
  await escapeByItself(page);
  await l.making.waitFor({ state: "detached" });
  assert.equal(await l.automations.count(), 1, "that Escape was the dialog's alone");
  await page.getByTestId("automation-new").click();
  await l.next.click();
  assert.equal(await message.inputValue(), "Look at the failing builds");
  await l.next.click();
  assert.equal(await page.getByTestId("schedule-time").inputValue(), "21:45");
  await l.create.click();
  await l.making.waitFor({ state: "detached" });
  const made = await l.saved();
  assert.deepEqual(made, {
    id: null,
    name: "",
    message: "Look at the failing builds",
    folder_id: "folder-notes",
    agent_id: "grok",
    model: null,
    effort: null,
    access: "full_auto",
    when: { type: "at", hour: 21, minute: 45, days: [6] },
    chat: "new",
    worktree: false,
  });
  // One without a name is called what it does, and the next one starts afresh.
  await l.row("Look at the failing builds").waitFor();
  await page.getByTestId("automation-new").click();
  await l.next.click();
  assert.equal(await message.inputValue(), "");
  assert.equal(await access("auto_edit").isChecked(), true);

  // One that Ghost had switched off says why where it is changed, and saving it starts it again.
  await l.open();
  await l.menu("Run the benchmarks", "Edit");
  await l.editing
    .getByText("Ghost switched it off. Its last 3 runs failed.", { exact: false })
    .waitFor();
  const save = page.getByTestId("schedule-save");
  assert.equal(await save.textContent(), "Save and switch on");
  await l.audit("edit-stopped");
  await save.click();
  await l.editing.waitFor({ state: "detached" });
  assert.equal(await l.row("Run the benchmarks").getByTestId("schedule-enabled").isChecked(), true);
  // One the person switched off stays off, and says so before.
  await l.menu("Tidy the old branches", "Edit");
  await l.line
    .getByText("It is off. Switched on now, it would start today at 09:00.", { exact: false })
    .waitFor();
  assert.equal(await save.textContent(), "Save");
  await save.click();
  await l.editing.waitFor({ state: "detached" });
  assert.equal(
    await l.row("Tidy the old branches").getByTestId("schedule-enabled").isChecked(),
    false,
  );
}

/** One that a service starts: remote access goes on with it, and its address is shown once. */
async function checkAddress(l) {
  const { page, automations, making } = l;
  const calls = () => page.evaluate(() => window.remoteFixture.calls());
  const enabled = page.getByTestId("automations-remote-enabled");
  await l.open();
  await automations
    .getByText("This needs remote access, which is off.", { exact: false })
    .waitFor();
  await automations.getByText("No address yet", { exact: true }).waitFor();
  assert.equal(await enabled.isChecked(), false);
  await page.getByTestId("automation-new").click();
  await page.getByTestId("automation-starts-sent").check({ force: true });
  await l.next.click();
  const create = making.getByRole("button", { name: "Create automation" });
  await making.getByRole("textbox", { name: "Name" }).fill("New issues");
  await choose(making.getByRole("combobox", { name: "Project" }), "project-api");
  assert.equal(await create.isDisabled(), true);
  await making
    .getByRole("textbox", { name: "What its agent does with what is sent" })
    .fill("Reproduce the issue and fix it on a branch.");
  // Back and on again keeps it, and nothing was made or turned on by looking.
  await making.getByRole("button", { name: "Back" }).click();
  await l.next.click();
  assert.equal(await making.getByRole("textbox", { name: "Name" }).inputValue(), "New issues");
  assert.deepEqual(await calls(), []);
  await l.audit("new-address");
  await create.click();
  assert.match(
    await making.getByRole("textbox", { name: "Automation address" }).inputValue(),
    /\/hook\//,
  );
  await making.getByText("It is shown once and works like a password", { exact: false }).waitFor();
  assert.deepEqual(await calls(), ["enabled:true", "create-automation:New issues:project-api"]);
  await l.audit("address-shown");
  await making.getByRole("button", { name: "Done" }).click();
  await making.waitFor({ state: "detached" });
  const row = automations.locator(".settings-row", { hasText: "New issues" });
  await row.getByText("In api. Not used yet", { exact: true }).waitFor();
  assert.equal(await enabled.isChecked(), true);

  // The row opens to what its agent is told, and is renewed and removed here as in Settings.
  await automations.getByRole("button", { name: "New issues", exact: false }).first().click();
  await row.getByText("Reproduce the issue and fix it on a branch.", { exact: true }).waitFor();
  await automations.getByRole("button", { name: "Remove New issues" }).click();
  await row.waitFor({ state: "detached" });
  // The switch is remote access' own.
  await enabled.click();
  await automations
    .getByText("This needs remote access, which is off.", { exact: false })
    .waitFor();
  assert.equal((await calls()).at(-1), "enabled:false");

  // Without an account there is no remote access: it says so, and leads to where one signs in.
  await l.open("account=out&remote=on");
  await page.getByTestId("automations-signed-out").waitFor();
  await page.getByTestId("automation-new").click();
  await making.waitFor();
  await making.getByText("Sign in under Settings, Remote access.", { exact: false }).waitFor();
  assert.equal(await page.getByTestId("automation-starts-sent").isDisabled(), true);
  await l.audit("signed-out-new");
  await escapeByItself(page);
  await making.waitFor({ state: "detached" });
  await l.audit("signed-out");
  await page.getByRole("button", { name: "Open remote access" }).click();
  await automations.waitFor({ state: "detached" });
  assert.equal(await l.opened(), "remote");
}

/** What it shows while there is nothing, not yet anything, or no way on. */
async function checkStates(l) {
  const { page, automations } = l;
  const make = page.getByTestId("automation-new");
  await l.open("case=empty");
  await automations.getByText("Nothing on a schedule", { exact: true }).waitFor();
  assert.equal(
    await page.getByTestId("automations-summary").textContent(),
    "Work that starts by itself: at a time, or when something is sent.",
  );
  await l.audit("empty");

  // The database is busy: that is said, it is asked again by itself, and the rows come.
  await l.open("case=error");
  await automations
    .getByRole("alert")
    .getByText("Ghost could not read the schedules and tries again. The database is busy.", {
      exact: true,
    })
    .waitFor();
  assert.equal(await make.isDisabled(), true);
  await l.audit("error");
  await page.evaluate(() => window.schedulesFixture.breaks(false));
  await automations.getByText("Nothing on a schedule", { exact: true }).waitFor();
  assert.equal(await automations.getByRole("alert").count(), 0);
  assert.equal(await make.isEnabled(), true);

  // As many as there may be: no other one, and it says why wherever one could be made.
  await l.open("case=most");
  assert.equal(await l.rows.count(), 30);
  await automations
    .getByText("That is 30 schedules, the most there can be.", { exact: false })
    .waitFor();
  await l.rows.first().getByTestId("schedule-more").click();
  assert.equal(
    await page.getByRole("menuitem", { name: "Duplicate" }).getAttribute("aria-disabled"),
    "true",
  );
  await page.keyboard.press("Escape");
  await make.click();
  await l.making.getByText("You have 30 schedules, which is the most.", { exact: false }).waitFor();
  assert.equal(await page.getByTestId("automation-starts-time").isDisabled(), true);
  assert.equal(await page.getByTestId("automation-starts-sent").isChecked(), true);

  // No project: one is made right there, and the schedule works in it.
  await l.open("case=no-project&new");
  await l.next.click();
  const none = page.getByTestId("schedule-no-project");
  await none.waitFor();
  await l.message.fill("Read the news");
  assert.equal(await l.next.isDisabled(), true);
  await l.audit("no-project");
  await none.getByRole("button", { name: "New project" }).click();
  const project = page.getByRole("dialog", { name: "New project" });
  await project.waitFor();
  await escapeByItself(page);
  await project.waitFor({ state: "detached" });
  assert.equal(await l.message.inputValue(), "Read the news");
  // Once chats without a folder are there, it needs none.
  await l.open("case=no-project&new&loose");
  await l.next.click();
  await l.message.fill("Read the news");
  assert.deepEqual(await labels(page.getByTestId("schedule-place")), ["No project"]);
  await l.next.click();
  assert.equal(await page.getByTestId("schedule-worktree").count(), 0);
  await l.create.click();
  await l.making.waitFor({ state: "detached" });
  assert.equal((await l.saved()).folder_id, null);

  // No agent: the demo alone, which says what it is, and the way to get one.
  await l.open("case=no-agent&new");
  await l.next.click();
  await page
    .getByTestId("schedule-no-agent")
    .getByText("No agent is ready on this computer. The demo only shows how a run looks.")
    .waitFor();
  await l.audit("no-agent");
  await page.getByRole("button", { name: "Open Agents" }).click();
  await automations.waitFor({ state: "detached" });
  assert.equal(await l.opened(), "agents");

  // While agents are looked for the form waits for a moment, and is there when they are not found.
  await l.open("case=detecting&new");
  await l.making.waitFor();
  await l.next.click();
  await l.message.waitFor();

  // As late as the app's own answers come, all of it is there at once.
  await l.open("remote=on&late");
  await l.rows.last().waitFor();
  assert.deepEqual(await l.said(), ROWS);
}

/** Names and reasons as long as they get, in the smallest window. */
async function checkLong(l) {
  const { page } = l;
  await l.open("case=long");
  await l.rows.last().waitFor();
  await l.audit("long");
  await l.menu("Read every message in the support channel", "Edit");
  await l.editing.waitFor();
  await l.audit("long-edit");
  await page.getByRole("tab", { name: "When it runs" }).click();
  await l.audit("long-edit-when");
  await escapeByItself(page);
  await l.editing.waitFor({ state: "detached" });
  await l.menu("Read every message in the support channel", "Delete…");
  await page.getByRole("dialog", { name: "Delete this schedule?" }).waitFor();
  await l.audit("long-delete");
}

/** What leads to the page from the chats: the sidebar with its dot, the bell and the palette. */
async function checkWindow(l) {
  const { page, automations } = l;
  await l.open("window");
  const button = page.getByRole("button", { name: "Automations, 1 switched off" });
  await button.waitFor();
  assert.equal(await button.getAttribute("aria-expanded"), "false");
  assert.equal(await button.locator('[data-tone="red"]').count(), 1);
  await l.audit("sidebar", '[data-testid="automations-button"]');

  // The bell says which one, and leads to the page. Looking at the page settles it everywhere.
  const bell = page.getByTestId("notifications-bell");
  await bell.click();
  const notice = page.getByTestId("schedule-stopped");
  await notice.getByText("Ghost switched off “Run the benchmarks”", { exact: true }).waitFor();
  await l.audit("notice", ".chat-inbox");
  await notice.getByRole("button", { name: "Open automations" }).click();
  await l.rows.last().waitFor();
  const quiet = page.getByRole("button", { name: "Automations", exact: true, includeHidden: true });
  await quiet.waitFor({ state: "attached" });
  assert.equal(await quiet.getAttribute("aria-expanded"), "true");
  assert.equal(await quiet.locator('[data-tone="red"]').count(), 0);
  // Said twice here, where React mounts what opens twice (StrictMode); once in the app.
  assert.deepEqual([...new Set(await l.calls())], ["seen"]);
  await escapeByItself(page);
  await automations.waitFor({ state: "detached" });
  assert.equal(await quiet.getAttribute("aria-expanded"), "false");

  // The button itself: Escape comes back to it.
  await quiet.click();
  await automations.waitFor();
  await escapeByItself(page);
  await automations.waitFor({ state: "detached" });
  assert.equal(
    await quiet.evaluate((node) => document.activeElement === node),
    true,
    "the keyboard is on the button again",
  );

  // The palette opens the page, and what makes one at once.
  const palette = async (words) => {
    await page.keyboard.press("ControlOrMeta+k");
    await page.getByRole("combobox", { name: "Search and commands" }).fill(words);
    await page.getByRole("option", { name: words, exact: false }).first().click();
  };
  await palette("New automation");
  await l.making.waitFor();
  await escapeByItself(page);
  await l.making.waitFor({ state: "detached" });
  await escapeByItself(page);
  await automations.waitFor({ state: "detached" });
  await palette("Open automations");
  await automations.waitFor();
  assert.equal(await l.making.count(), 0);

  // One that is settled in the bell alone is settled for that one.
  await l.open("window");
  await button.waitFor();
  await bell.click();
  await notice.getByRole("button", { name: "Dismiss", exact: false }).click();
  await notice.waitFor({ state: "detached" });
  assert.deepEqual(await l.calls(), ["seen:bench"]);
  await quiet.waitFor();
}

const each = (run) => [{ run }];
const everyLook = (run) => THEMES.flatMap((theme) => SIZES.map((size) => ({ run, theme, size })));
const small = (run) => THEMES.map((theme) => ({ run, theme, size: SIZES[1] }));

const PARTS = {
  page: everyLook(checkPage),
  rows: [
    { run: checkRows, theme: "light" },
    { run: checkRows, theme: "dark", size: SIZES[1] },
  ],
  made: each(checkMade),
  form: [
    { run: checkForm, theme: "light", size: SIZES[1] },
    { run: checkForm, theme: "dark" },
  ],
  address: each(checkAddress),
  states: small(checkStates),
  long: small(checkLong),
  window: everyLook(checkWindow),
};

export async function checkAutomations(browser, url, out, engine, only = Object.keys(PARTS)) {
  for (const part of only)
    for (const { run, ...shown } of PARTS[part]) {
      const at = [shown.theme ?? "light", (shown.size ?? SIZES[0]).join("x")].join(" ");
      try {
        await look(browser, url, engine, out, run, shown);
      } catch (error) {
        error.message = `${part}, ${engine}, ${at}: ${error.message}`;
        throw error;
      }
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { checkEngines } = await import("./engines.mjs");
  const { only } = parseArgs({ options: { only: { type: "string" } } }).values;
  const parts = only?.split(",") ?? Object.keys(PARTS);
  for (const part of parts)
    if (!(part in PARTS))
      throw new Error(`--only takes ${Object.keys(PARTS).join(", ")}, not ${part}`);
  const out = fileURLToPath(new URL("../../../target/automations-browser/", import.meta.url));
  await mkdir(out, { recursive: true });
  for (const [engine, browserType] of checkEngines()) {
    const browser = await browserType.launch();
    try {
      await checkAutomations(browser, await previewUrl(), out, engine, parts);
      console.log(`${engine}: Automations passed: ${parts.join(", ")}`);
    } finally {
      await browser.close();
    }
  }
}
