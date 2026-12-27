/**
 * Browser fixture evidence that no press is lost while the window turns to another look, or while the
 * ghost flies from the start screen into New chat (lib/turn.ts). The webview shows pictures of the page
 * then, and a press meets the root instead of the control under it. It ends the pictures and does what
 * it was meant to: a second look or theme chosen in a hurry is chosen, with the keyboard where any
 * press leaves it, and a press during the flight opens what it was made on. Nothing of the first turn
 * is left.
 *
 * A look nobody has just asked for, the system's own, is there at once: no word and no row of the page
 * eases to it a beat after the rest.
 *
 * A dark page on glass is clear while a light look grows over it, and has its own ground again before
 * the pictures go: a Mac's window showed grey behind the sidebar for the frame between the two. A page
 * that opens has its ground with its first content, too, and never eases to it over that grey.
 *
 * What was chosen is marked, whole, in the picture of the look that goes: eased, two choices stood half
 * marked in it, side by side, or the mark went back for a moment to the one before.
 *
 * A look is worn before it is saved, by the window behind the page first where it is dark. One that
 * cannot be saved is taken back by both: the window stayed dark round a light page until another look
 * was chosen. And a choice is not refused because another page of Settings saved something meanwhile.
 *
 * The first turn is given twenty seconds here, so the second press is always made in the middle of it,
 * on a slow machine too. An engine without view transitions changes at once and passes the same way.
 * Usage: node scripts/check-turn.mjs [--server URL] [--engines chromium,webkit]
 */
import assert from "node:assert/strict";
import { parseArgs } from "node:util";
import { chromium, engineList, webkit } from "./engines.mjs";
import { patience } from "./patience.mjs";
import { previewUrl } from "./preview-server.mjs";
import { told } from "./told.mjs";
import { uncaught } from "./uncaught.mjs";

const { values } = parseArgs({
  options: { server: { type: "string" }, engines: { type: "string", default: engineList() } },
});
const url = values.server ?? (await previewUrl());

/** How long the turn and the flight take from now on. */
const lasting = (page, time) =>
  page.evaluate((said) => {
    for (const name of ["--g-dur-ink", "--g-dur-flight"])
      document.documentElement.style.setProperty(name, said);
  }, time);

/** A press as a hand makes it: on the place, whatever is met there. */
async function press(page, control) {
  await control.scrollIntoViewIfNeeded();
  const { x, y, width, height } = await control.boundingBox();
  await page.mouse.click(x + width / 2, y + height / 2);
}

/** Waits until the page is only a picture of itself, where the engine makes any. */
const pictured = (page) =>
  page.waitForFunction(
    () =>
      typeof document.startViewTransition !== "function" ||
      document
        .getAnimations()
        .some(
          ({ effect, playState }) =>
            playState === "running" && effect?.pseudoElement?.startsWith("::view-transition"),
        ),
  );

/** Whether a press at the middle of the window meets nothing but the root. */
const covered = (page) =>
  page.evaluate(
    () => document.elementFromPoint(innerWidth / 2, innerHeight / 2) === document.documentElement,
  );

/** An older Safari's engine, which does not say what is moving. */
const unsaid = () =>
  Object.defineProperty(Document.prototype, "activeViewTransition", { get: () => undefined });

async function inspect(engine, launcher) {
  const browser = await launcher.launch();
  const errors = [];
  const open = async (query, first = null) => {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 900 },
      colorScheme: "light",
    });
    patience(page, 12000);
    uncaught(page, errors);
    if (first) await page.addInitScript(first);
    await page.goto(`${url}/?${query}`);
    return page;
  };
  try {
    const page = await open("preview=settings&page=appearance");
    const mode = (name) => page.getByTestId(`appearance-${name}`);
    const theme = (id) => page.getByTestId(`theme-${id}`);
    await mode("dark").waitFor();
    // Before Safari 18 the window has no pictures to turn: every look is simply there.
    const turns = await page.evaluate(() => typeof document.startViewTransition === "function");
    const holdsKeys = (choice) =>
      choice.locator("input").evaluate((input) => input === document.activeElement);
    // An ordinary press first. WebKit gives the keyboard to no radio that is pressed.
    await lasting(page, "0ms");
    await press(page, mode("light"));
    const usual = await holdsKeys(mode("light"));
    /** Chooses one look, and another while the window still turns to it. */
    const hurry = async (first, second, there) => {
      await lasting(page, "20s");
      await press(page, first);
      await pictured(page);
      if (turns)
        assert.ok(await covered(page), `${engine}: the check has the page behind its pictures`);
      await lasting(page, "20ms");
      await press(page, second);
      await page.waitForFunction(there);
      assert.equal(await holdsKeys(second), usual, `${engine}: the keyboard after the press`);
      await page.waitForFunction(() => {
        const { turn, turning, turnGlass } = document.documentElement.dataset;
        return turn === undefined && turning === undefined && turnGlass === undefined;
      });
      assert.ok(!(await covered(page)), `${engine}: the page answers again`);
    };
    await hurry(mode("dark"), mode("light"), () => {
      const root = document.documentElement;
      const chosen = document.querySelector('[data-testid="appearance-light"] input').checked;
      return root.dataset.theme === "light" && chosen;
    });
    await hurry(mode("dark"), theme("moss"), () => {
      const root = document.documentElement;
      const chosen = document.querySelector('[data-testid="theme-moss"] input').checked;
      return root.dataset.theme === "dark" && root.dataset.palette === "moss" && chosen;
    });
    await hurry(theme("claude"), theme("bone"), () => {
      const root = document.documentElement;
      const chosen = document.querySelector('[data-testid="theme-bone"] input').checked;
      return root.dataset.palette === "bone" && chosen;
    });
    await page.close();

    const chosen = await open("preview=settings&page=appearance&theme=dark");
    await chosen.getByTestId("appearance-light").waitFor();
    await chosen.evaluate(() => {
      window.pictures = [];
      const start = document.startViewTransition;
      if (typeof start !== "function") return;
      const paint = (node) => {
        const { backgroundColor, boxShadow } = getComputedStyle(node);
        return `${backgroundColor} ${boxShadow}`;
      };
      // The change comes when the old look has just been pictured.
      document.startViewTransition = (change) =>
        start.call(document, () => {
          const marked = [];
          const easing = [];
          for (const node of document.querySelectorAll(".g-choice")) {
            const now = paint(node);
            node.style.transition = "none";
            if (paint(node) !== now) easing.push(node.dataset.testid);
            node.style.transition = "";
            if (node.querySelector("input").checked) marked.push(node.dataset.testid);
          }
          window.pictures.push({ marked, easing });
          return change();
        });
    });
    for (const [choice, marked] of [
      ["appearance-light", ["appearance-light", "theme-aura"]],
      ["theme-moss", ["appearance-light", "theme-moss"]],
      ["appearance-dark", ["appearance-dark", "theme-moss"]],
    ]) {
      await chosen.evaluate(() => {
        window.pictures.length = 0;
      });
      await press(chosen, chosen.getByTestId(choice));
      await chosen.waitForFunction(
        (id) =>
          document.querySelector(`[data-testid="${id}"] input`).checked &&
          document.documentElement.dataset.turn === undefined &&
          document.documentElement.dataset.turning === undefined,
        choice,
      );
      const pictures = await chosen.evaluate(() => window.pictures);
      assert.deepEqual(
        pictures,
        turns ? [{ marked, easing: [] }] : [],
        `${engine}: ${choice} in the picture of the look before it`,
      );
    }
    await chosen.close();

    const glass = await open("preview=settings&page=appearance&theme=dark&glass=vibrancy");
    await glass.getByTestId("appearance-light").waitFor();
    await glass.evaluate(() => {
      const root = document.documentElement;
      window.grounds = [];
      new MutationObserver(() => {
        const { turn = "still", turnGlass } = root.dataset;
        window.grounds.push(`${turn}, ${turnGlass === undefined ? "its own ground" : "clear"}`);
      }).observe(root, { attributeFilter: ["data-turn", "data-turn-glass"] });
    });
    await press(glass, glass.getByTestId("appearance-light"));
    if (turns) await glass.waitForFunction(() => window.grounds.at(-1)?.startsWith("still"));
    else await glass.locator("html[data-theme=light]").waitFor();
    assert.deepEqual(
      await glass.evaluate(() => window.grounds),
      turns
        ? ["grow, its own ground", "grow, clear", "grow, its own ground", "still, its own ground"]
        : [],
      `${engine}: a dark page on glass turns light`,
    );
    const opens = await glass.evaluate(() => {
      const root = document.documentElement;
      const ground = () => getComputedStyle(document.body).backgroundColor;
      const own = ground();
      root.dataset.opening = "";
      document.body.style.background = "transparent";
      const before = ground();
      document.body.style.background = "";
      delete root.dataset.opening;
      return { own, before, first: ground() };
    });
    assert.deepEqual(
      [opens.before, opens.first],
      ["rgba(0, 0, 0, 0)", opens.own],
      `${engine}: a page that opens has its ground at once and never eases to it`,
    );
    await glass.close();

    // Dark is chosen while another change is on its way to a disk that will refuse it.
    const kept = await open("preview=settings&page=appearance&theme=light&glass=mica", told);
    const dark = kept.getByTestId("appearance-dark");
    await dark.waitFor();
    const disk = (how) =>
      kept.evaluate((how) => {
        for (const [name, value] of Object.entries(how)) sessionStorage.setItem(name, value);
      }, how);
    /** The looks the window was told of. That a light page covers it is said as often as it does. */
    const coming = (page) =>
      page.evaluate(() => window.told.filter((said) => said !== "look_settled"));
    await disk({ "settings-slow-save": "held", "settings-fail-save": "yes" });
    await press(kept, kept.getByRole("radio", { name: "Compact", exact: true }));
    await press(kept, dark);
    await kept.waitForFunction(() => document.documentElement.dataset.theme === "dark");
    assert.deepEqual(
      await coming(kept),
      ["look_coming dark aura"],
      `${engine}: the window goes dark before the page`,
    );
    await disk({ "settings-slow-save": "" });
    await kept.getByRole("alert").waitFor();
    await kept.waitForFunction(
      () =>
        document.documentElement.dataset.theme === "light" &&
        document.querySelector('[data-testid="appearance-light"] input').checked &&
        window.told.at(-1) === "look_settled",
    );
    assert.deepEqual(
      await coming(kept),
      ["look_coming dark aura", "look_coming light aura"],
      `${engine}: the window goes back to the look that is saved`,
    );
    await kept.close();

    // Instructions saves a switch of its own, so what Appearance has read is behind.
    const behind = await open("preview=settings&page=instructions&theme=light&glass=mica", told);
    const copies = behind.getByTestId("instructions-worktree-copies");
    await copies.waitFor();
    const copied = await copies.isChecked();
    await copies.click();
    await behind.waitForFunction(
      (before) =>
        window.settingsFixture.general().copy_instructions_to_worktrees !== before &&
        !document.querySelector('[data-testid="instructions-worktree-copies"]').disabled,
      copied,
    );
    const pages = behind.getByRole("navigation", { name: "Settings sections" });
    await pages.getByRole("button", { name: "Appearance", exact: true }).click();
    await press(behind, behind.getByTestId("appearance-dark"));
    await behind.waitForFunction(() => window.settingsFixture.appearance() === "dark");
    // And the other way round: that page is behind now, and saves over it all the same.
    await pages.getByRole("button", { name: "Instructions", exact: true }).click();
    await copies.click();
    await behind.waitForFunction(
      (before) => window.settingsFixture.general().copy_instructions_to_worktrees === before,
      copied,
    );
    assert.deepEqual(
      [
        await behind.evaluate(() => document.documentElement.dataset.theme),
        await behind.getByRole("alert").count(),
        await coming(behind),
      ],
      ["dark", 0, ["look_coming dark aura"]],
      `${engine}: two pages of Settings save after one another`,
    );
    await behind.close();

    // The system turns in the evening and back in the morning, with nobody's hand on it.
    const system = await open("preview=settled&theme=system");
    await system.locator(".chat-composer").waitFor();
    await system.evaluate(() => {
      window.eased = [];
      const note = () => {
        for (const change of document.getAnimations())
          if (change instanceof CSSTransition)
            window.eased.push(`${change.transitionProperty}: ${change.effect.target.className}`);
      };
      new MutationObserver(() => {
        note();
        requestAnimationFrame(() => {
          note();
          requestAnimationFrame(note);
        });
      }).observe(document.documentElement, { attributeFilter: ["data-theme"] });
    });
    for (const colorScheme of ["dark", "light"]) {
      await system.emulateMedia({ colorScheme });
      await system.waitForFunction(
        (look) =>
          document.documentElement.dataset.theme === look &&
          document.documentElement.dataset.turning === undefined,
        colorScheme,
      );
      const eased = await system.evaluate(() => window.eased.splice(0));
      assert.deepEqual(eased, [], `${engine}: the system turns ${colorScheme}, all at once`);
    }
    await system.close();

    // The ghost on its way from the start screen: the rest of the window is not waiting for it.
    for (const said of [null, unsaid]) {
      const start = await open("preview=launch", said);
      const ghost = start.locator(".launch-art");
      await ghost.waitFor();
      await lasting(start, "20s");
      await press(start, start.getByRole("button", { name: "New chat", exact: true }).first());
      await pictured(start);
      const search = start.getByRole("button", { name: "Search", exact: true });
      await press(start, search);
      await start.waitForFunction(() =>
        document.querySelector(
          "dialog[open], [role=dialog], [aria-label=Search][aria-expanded=true]",
        ),
      );
      assert.equal(await start.locator("html").getAttribute("data-ghost-flight"), null);
      await start.close();
    }

    assert.deepEqual(errors, [], `${engine}: no page error`);
    console.log(`${engine}: a press while the window turns or the ghost flies is never lost`);
    console.log(`${engine}: what was chosen is marked in the picture of the look that goes`);
    console.log(`${engine}: a look that is not saved is taken back, by the window too`);
    console.log(`${engine}: the system's own change of look is there at once`);
    console.log(`${engine}: glass never shows through a page that opens or has just turned light`);
  } finally {
    await browser.close();
  }
}

const launchers = { chromium, webkit };
await Promise.all(
  values.engines.split(",").map((engine) => {
    if (!launchers[engine]) throw new Error(`Unknown engine: ${engine}`);
    return inspect(engine, launchers[engine]);
  }),
);
