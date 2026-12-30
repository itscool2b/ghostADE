import assert from "node:assert/strict";
import { chosen } from "./choose.mjs";

const PAGES = [
  "General",
  "Appearance",
  "Chats",
  "Voice",
  "Shortcuts",
  "Agents",
  "Customize",
  "Instructions",
  "Project memory",
  "Browser",
  "Mobile",
  "Game",
  "Terminal",
  "Experiments",
  "Remote access",
  "Data & privacy",
  "About",
];

/**
 * One Settings screen (owner's plan, 4 November 2026): every page opens from its section with the
 * heading focused, Customize's pages keep what was typed in them, and the search finds every row
 * on every page and opens it, in view also in the smallest window and while the page fills in. A
 * page that opens stands still as its answers come.
 */
export async function checkSettingsNavigation(page, url) {
  const nextFrames = () =>
    page.evaluate(
      () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
    );
  const sections = page.getByRole("navigation", { name: "Settings sections" });
  for (const theme of ["light", "dark"]) {
    await page.emulateMedia({ colorScheme: theme });
    await page.goto(`${url}/?preview=settings&theme=system`);
    for (const label of PAGES) {
      const link = sections.getByRole("button", { name: label, exact: true });
      await link.focus();
      await page.keyboard.press("Enter");
      const heading =
        label === "About"
          ? page.getByRole("heading", { name: "About Ghost ADE", exact: true })
          : page.getByRole("heading", { name: label, exact: true, level: 1 });
      await page.waitForFunction(
        (name) =>
          document.activeElement?.tagName === "H1" && document.activeElement.textContent === name,
        label === "About" ? "About Ghost ADE" : label,
      );
      assert.equal(await link.getAttribute("aria-current"), "page");
      // Mount effects must not take focus back once someone moves on.
      await link.focus();
      await nextFrames();
      assert.equal(await link.evaluate((node) => node === document.activeElement), true, label);
      await heading.waitFor();
    }
    // Instructions open on the scope Settings was opened for.
    await sections.getByRole("button", { name: "Instructions", exact: true }).click();
    assert.equal(await chosen(page.getByRole("combobox", { name: "Applies to" })), "global");
  }
  for (const scope of ["folder", "chat"]) {
    await page.goto(`${url}/?preview=settings&page=instructions&scope=${scope}`);
    await page.getByRole("combobox", { name: "Applies to" }).waitFor();
    await page.waitForFunction(
      (value) =>
        document
          .querySelector('[role="combobox"][aria-label="Applies to"]')
          ?.getAttribute("data-value") === value,
      `${scope}:fixture-${scope}`,
    );
  }

  // A page keeps what was typed in it across visits, as Customize's tabs did.
  await page.goto(`${url}/?preview=settings&page=memory&scope=folder`);
  const memory = page.getByRole("textbox", { name: "Markdown", exact: true });
  await memory.fill("# Unsaved note\n\nKeep this while visiting other pages.");
  await sections.getByRole("button", { name: "Appearance", exact: true }).click();
  await sections.getByRole("button", { name: "Project memory", exact: true }).click();
  assert.match(await memory.inputValue(), /Keep this while visiting/);

  // The search finds every row on every page by its title, and opens it.
  await page.goto(`${url}/?preview=settings`);
  const search = page.getByRole("searchbox", { name: "Search settings" });
  const titles = [];
  for (const label of PAGES) {
    await sections.getByRole("button", { name: label, exact: true }).click();
    await nextFrames();
    for (const title of await page
      .locator(".settings-page:not([hidden]) [data-setting]")
      .evaluateAll((nodes) => nodes.map((node) => node.dataset.setting))) {
      // A row of the person's own data (a project memory note, named `note:<name>`) is not a
      // setting: the search finds the page's settings, not what was saved in them.
      if (title.includes(":")) continue;
      titles.push([label, title]);
    }
  }
  assert.ok(titles.length >= 25, `only ${titles.length} rows found`);
  const results = page.getByRole("navigation", { name: "Matching settings" });
  for (const [label, title] of titles) {
    await search.fill(title);
    await results
      .getByRole("button", { name: title, exact: false })
      .first()
      .waitFor({ timeout: 2000 })
      .catch(() => {
        throw new Error(`Search does not find "${title}" on ${label}`);
      });
  }
  // The shortcut field appears once Quick window is on. Its match should still reach the switch.
  await search.fill("quick window shortcut");
  await results
    .getByRole("button", { name: /Shortcut/ })
    .first()
    .click();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Quick window",
  );
  await search.fill("menu bar");
  await results.getByRole("button").first().click();
  await page.locator('[data-setting="Keep running in the background"]').waitFor();
  await page.waitForFunction(
    () => document.activeElement?.getAttribute("aria-label") === "Keep running in the tray",
  );
  await search.fill("text size");
  await search.press("Enter");
  await page.waitForFunction(
    () => document.activeElement?.closest('[data-setting="Text size"]') != null,
  );
  assert.equal(await search.inputValue(), "");
  await everyPageInReach(page, url);
  await foundRowStays(page, url);
  await pagesStandStill(page, url);
  await page.goto(`${url}/?preview=settings`);
  // Esc clears a search before it leaves Settings.
  await search.fill("nothing at all matches this");
  await page.getByRole("status").filter({ hasText: "No setting matches" }).waitFor();
  await search.press("Escape");
  assert.equal(await search.inputValue(), "");
  assert.equal(await sections.count(), 1);

  // Voice's microphone test: the bar, the words as they come, then what finishing heard. Esc
  // cancels the test rather than leaving Settings.
  await sections.getByRole("button", { name: "Voice", exact: true }).click();
  await page.getByText("Parakeet TDT-CTC 110M, built in and ready", { exact: false }).waitFor();
  await page.getByRole("button", { name: "Test", exact: true }).click();
  await page.getByRole("meter", { name: "Microphone level" }).waitFor();
  await page.getByText("Testing one two", { exact: false }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Test", exact: true }).waitFor();
  assert.equal(await sections.count(), 1, "Esc left Settings during the test");
  await page.getByRole("button", { name: "Test", exact: true }).click();
  await page.getByRole("button", { name: "Finish the test", exact: true }).click();
  await page.evaluate(() => window.dictationFixture.complete());
  await page.getByRole("status").filter({ hasText: "Heard: Testing one, two, three." }).waitFor();
  await page.getByRole("button", { name: "Test again", exact: true }).waitFor();
}

/**
 * In a low window the list of pages scrolls by itself, and Back and the search stay where they are.
 * (Nothing scrolled it: Experiments, Data & privacy and About stood below the window's foot, and
 * whatever brought one of them into view pushed the whole window up.)
 */
async function everyPageInReach(page, url) {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 960, height: 640 });
  const list = page.locator(".settings-sidebar nav");
  const about = page
    .getByRole("navigation", { name: "Settings sections" })
    .getByRole("button", { name: "About", exact: true });
  /** How far the row's foot is above the list's own. Under 0 it cannot be seen whole. */
  const room = (row) =>
    row.evaluate((node) => {
      const foot = Math.min(node.closest("nav").getBoundingClientRect().bottom, innerHeight);
      return Math.round(foot - node.getBoundingClientRect().bottom);
    });
  const still = async (when) =>
    assert.deepEqual(
      await page.evaluate(() => [
        document.documentElement.scrollHeight - innerHeight,
        document.documentElement.scrollTop,
        Math.round(document.querySelector(".settings-back").getBoundingClientRect().top),
      ]),
      [0, 0, 52],
      `the window itself scrolls ${when}`,
    );
  /** Whether the line shows that rows go under. */
  const line = () =>
    list.evaluate((node) => getComputedStyle(node).borderTopColor !== "rgba(0, 0, 0, 0)");
  await page.goto(`${url}/?preview=settings`);
  await about.waitFor();
  assert.ok((await room(about)) < 0, "the window is too high to ask");
  assert.equal(await line(), false, "a line over a list that has not moved");
  await still("at rest");
  await list.hover();
  await page.mouse.wheel(0, 600);
  await page.waitForFunction(() => document.querySelector(".settings-sidebar nav").scrollTop > 0);
  // Without it the rows ended in the air under the search.
  await page.waitForFunction(
    () => document.querySelector(".settings-sidebar nav").dataset.above === "",
  );
  assert.equal(await line(), true, "no line where the rows go under");
  await about.click();
  await page.getByRole("heading", { name: "About Ghost ADE", exact: true }).waitFor();
  await still("with its last page open");
  // Opened at a page, the list shows that page's row.
  await page.goto(`${url}/?preview=settings&page=about`);
  await about.waitFor();
  assert.ok((await room(about)) >= 0, "the open page's row is out of view");
  await still("as it opens at its last page");
  // They go under that line close below the search field: one was cut in half in the air there.
  assert.equal(
    await list.evaluate((node) => {
      const field = document.querySelector(".settings-search-input").getBoundingClientRect();
      return Math.round(node.getBoundingClientRect().top - field.bottom);
    }),
    4,
    "the list ends short of the search field",
  );
  // What the search finds starts at the first match, which Enter opens, wherever the last list was.
  const search = page.getByRole("searchbox", { name: "Search settings" });
  await search.fill("a");
  await list.hover();
  await page.mouse.wheel(0, 600);
  await page.waitForFunction(() => document.querySelector(".settings-sidebar nav").scrollTop > 0);
  await search.press("End");
  await page.keyboard.type("u");
  await page.waitForFunction(() => document.querySelector(".settings-sidebar nav").scrollTop === 0);
  await page.setViewportSize(size);
}

/**
 * A page is drawn before its answers are here. In a real window the account's card came above
 * "New automation" a moment after the page had moved to it, and left it at the very bottom.
 */
async function foundRowStays(page, url) {
  const size = page.viewportSize();
  await page.setViewportSize({ width: 960, height: 640 });
  for (const [id, title] of [
    ["voice", "Voice"],
    ["chats", "Auto-delete"],
    ["appearance", "Follow my computer"],
    ["instructions", "Copy into new worktree chats"],
    ["remote", "Automations"],
    ["remote", "New automation"],
  ]) {
    await page.goto(`${url}/?preview=settings&page=${id}&setting=${encodeURIComponent(title)}`);
    const row = page.locator(`[data-settings-page="${id}"] [data-setting="${title}"]`);
    await row.waitFor();
    /** How far the row's head is from the pane's bar, and its first lines from the pane's end. */
    const room = () =>
      row.evaluate((node) => {
        const pane = node.closest(".settings-main").getBoundingClientRect();
        const bar = document.querySelector(".settings-bar").getBoundingClientRect();
        const box = node.getBoundingClientRect();
        return {
          above: Math.round(box.top - bar.bottom),
          below: Math.round(pane.bottom - Math.min(box.bottom, box.top + 60)),
        };
      });
    const inView = async (when) => {
      const { above, below } = await room();
      assert.ok(above >= 0 && below >= 0, `${title} ${when}: ${above} above, ${below} below`);
    };
    const card = () =>
      page.evaluate(async (pane) => {
        const late = document.createElement("div");
        late.style.height = "300px";
        document.querySelector(`[data-settings-page="${pane}"]`).prepend(late);
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      }, id);
    // The fixture's own answers come in this time, as the app's do.
    await page.waitForTimeout(500);
    await inView("as its page filled in");
    await card();
    await inView("under a card that came late");
    if (title !== "New automation") continue;
    // Its button takes the keyboard once it can be used, and the row is nobody's any more as soon
    // as somebody moves.
    await page.waitForFunction(() => document.activeElement?.textContent === "New automation");
    const top = () => page.evaluate(() => document.querySelector(".settings-main").scrollTop);
    const from = await top();
    await page.mouse.move(600, 400);
    await page.mouse.wheel(0, -160);
    await page.waitForFunction(
      (was) => document.querySelector(".settings-main").scrollTop < was,
      from,
    );
    await page.waitForTimeout(200);
    const before = await room();
    await card();
    const after = await room();
    assert.ok(
      after.above >= before.above - 1,
      `pulled back from ${before.above} to ${after.above}`,
    );
  }
  await page.setViewportSize(size);
}

/**
 * The app answers a frame or two after a page asks, and the site a fifth of a second after
 * (`?late`, src/dev/late.ts). Cards that came with an answer used to push what was under them, and
 * switches moved by themselves. Asked before every frame from the first one that draws the page.
 */
async function pagesStandStill(page, url) {
  const sections = page.getByRole("navigation", { name: "Settings sections" });
  /**
   * What is laid out elsewhere or switched over by itself in `ms` on the page that opens. A row
   * that rises into its place as it enters is in that place all along.
   */
  const changes = (ms) =>
    page.evaluate(
      (ms) =>
        new Promise((done) => {
          const until = performance.now() + ms;
          const seen = new Map();
          const changed = new Map();
          const place = (node) => {
            let top = 0;
            let left = 0;
            for (let at = node; at; at = at.offsetParent) {
              top += at.offsetTop;
              left += at.offsetLeft;
            }
            return [top, left];
          };
          const look = () => {
            const pane = document.querySelector(".settings-page:not([hidden])");
            if (!pane.hasAttribute("data-waits"))
              for (const node of pane.querySelectorAll("*")) {
                if (!(node instanceof HTMLElement)) continue;
                const is = [...place(node), node.checked].join();
                const was = seen.get(node);
                if (was === undefined) seen.set(node, is);
                else if (was !== is) changed.set(node, `${was} > ${is}`);
              }
            if (performance.now() < until) requestAnimationFrame(look);
            else
              done(
                [...changed].map(
                  ([node, how]) =>
                    `${node.getAttribute("class")} "${node.textContent.trim().slice(0, 40)}": ${how}`,
                ),
              );
          };
          requestAnimationFrame(look);
        }),
      ms,
    );
  for (const [who, state, pages] of [
    // As most people have it: an agent chosen, nothing reaching this computer, nobody signed in.
    ["a new copy", "agent=codex&account=out&paywall=later", PAGES],
    ["signed out", "account=out&known&remote=on", ["Remote access"]],
    ["signed in", "account=free&known&remote=on&plan=room", ["Remote access"]],
    ["a site without accounts", "known&remote=on", ["Remote access"]],
    ["Software Factory on", "agent=codex&factory", ["General", "Software Factory"]],
  ]) {
    await page.goto(`${url}/?preview=settings&late&page=shortcuts&${state}`);
    await page.getByRole("heading", { level: 1, name: "Shortcuts" }).waitFor();
    await page.evaluate(() => document.fonts.ready);
    for (const label of pages) {
      await sections.getByRole("button", { name: label, exact: true }).click();
      // Longer than a page is held back, and than the site takes to say how the account stands.
      const changed = await changes(label === "Remote access" ? 400 : 200);
      assert.deepEqual(changed, [], `${label} moved as its answers came (${who})`);
      assert.equal(await page.locator(".settings-page[data-waits]").count(), 0, label);
    }
  }
}
