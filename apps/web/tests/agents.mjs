// The agents of the home page (app/home/Agents.tsx): nine names in one sentence, a line about the one
// in turn, and the row of windows that brings its picture to the middle. Checked in a page that
// browser.mjs has opened.
import assert from "node:assert/strict";
import { bring, decoded, REST, settled, until } from "./page.mjs";

export const AGENTS = [
  "claude-code",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "antigravity",
  "pi",
  "oh-my-pi",
  "hermes",
];
const radio = (page, id) => page.locator(`#pick-${id}`);
export const nameOf = (page, id) => page.locator(`#name-${id}`);
export const chosen = (page) => page.locator(".name input:checked").getAttribute("value");

/** Where every name stands, line by line, and which of them is not wholly on the page. */
const names = (page) =>
  page.locator(".roll-names").evaluate((group) =>
    [...group.querySelectorAll("[id^=name-]")].map((name) => {
      const lines = [...name.getClientRects()];
      return {
        name: name.textContent,
        places: lines.map(({ left, top }) => [left, top + window.scrollY].map(Math.round)),
        on: lines.every(({ left, right }) => left >= 0 && right <= window.innerWidth + 0.5),
      };
    }),
  );

/** The window of the agent in turn is in the middle of the screen, on whole pixels, one at each side. */
const middle = (page, id) =>
  until(
    page,
    (id) => {
      const all = [...document.querySelectorAll(".reel-window")];
      const boxes = all.map((each) => each.getBoundingClientRect());
      const mine = boxes[all.findIndex((each) => each.htmlFor === `pick-${id}`)];
      const wide = document.documentElement.clientWidth;
      const beside = (gap) => gap > 8 && gap < 28;
      return (
        Math.abs(mine.left + mine.right - wide) <= 8 &&
        Number.isInteger(mine.left) &&
        boxes.some(({ right }) => beside(mine.left - right)) &&
        boxes.some(({ left }) => beside(left - mine.right))
      );
    },
    id,
    `the window of ${id} is in the middle, with one at each side`,
  );

/**
 * Nine names, each whole and on the page, and the one in turn with its line and its window. The row
 * has rolled in once the reader has come to it.
 */
export async function roster(page, wanted) {
  const group = page.getByRole("radiogroup", { name: "Agents Ghost runs" });
  assert.equal(await group.getByRole("radio").count(), AGENTS.length);
  // A tap comes to the page as a click a moment after the finger has left the glass.
  if (wanted)
    await until(
      page,
      (id) => document.querySelector(".name input:checked").value === id,
      wanted,
      `${wanted} is the one in turn`,
    );
  const id = wanted ?? (await chosen(page));
  assert.deepEqual(
    await page
      .locator(".about p")
      .evaluateAll((lines) =>
        lines.filter((line) => getComputedStyle(line).visibility === "visible").map(({ id }) => id),
      ),
    [`agent-${id}`],
    "one line, about the one in turn",
  );
  assert.deepEqual(
    (await names(page)).filter(({ on }) => !on).map(({ name }) => name),
    [],
    "every name is on the page",
  );
  await middle(page, id);
}

/**
 * Every agent has its line and its picture of the app, sharp on this screen. Whoever is chosen, the
 * names stay where they are, and one that was pressed stays while the page goes by under the
 * pointer, which rests on the names.
 */
export async function agentsShown(page) {
  const before = await names(page);
  for (const id of AGENTS) {
    await nameOf(page, id).click();
    await page.mouse.wheel(0, 120);
    await page.mouse.wheel(0, -120);
    await roster(page, id);
    assert.ok((await page.locator(`#agent-${id}`).textContent()).length > 60, id);
    const picture = page.locator(`label[for="pick-${id}"] img`);
    await decoded(picture);
    assert.deepEqual(
      await picture.evaluate((img) => {
        const { width, height } = img.getBoundingClientRect();
        const file = Number(/-(\d+)\.webp$/.exec(img.currentSrc)?.[1]);
        return {
          sharp: file >= width * devicePixelRatio,
          // The app's window on a wide screen, and its upright one on a phone's.
          whole: Math.abs(width / height - (window.innerWidth < 600 ? 4 / 5 : 3 / 2)) < 0.01,
          told: img.alt.length > 30,
        };
      }),
      { sharp: true, whole: true, told: true },
      id,
    );
  }
  assert.deepEqual(await names(page), before, "the names stand still");
  await nameOf(page, "claude-code").click();
}

/**
 * The turn goes round by itself. A hand on a name takes it and holds it, one that moves over the
 * windows puts it off, and a press keeps it. So does a press on a window beside the one in the
 * middle, pulling the row along, a swipe, or an arrow key. The row is only ever moved: nothing in it changes how
 * solid it is.
 */
export async function agentsTurn(page) {
  await bring(page, "#agents .about");
  await until(
    page,
    () => document.querySelector(".name input:checked").value !== "claude-code",
    null,
    "the next name takes its turn",
  );
  assert.deepEqual(
    await page.locator(".reel").evaluate((reel) =>
      reel
        .getAnimations({ subtree: true })
        .filter(({ effect }) => effect.getKeyframes().some((frame) => "opacity" in frame))
        .map(({ effect }) => effect.target.className),
    ),
    [],
    "no window fades",
  );
  await nameOf(page, "opencode").hover();
  await until(
    page,
    () => document.querySelector(".name input:checked").value === "opencode",
    null,
    "a hand on a name takes the turn",
  );
  await page.waitForTimeout(4000);
  assert.equal(await chosen(page), "opencode", "a name holds under the pointer");
  await page.mouse.move(0, 0);
  await until(
    page,
    () => document.querySelector(".name input:checked").value !== "opencode",
    null,
    "the turn goes on",
  );
  const over = await page.locator(".reel").boundingBox();
  await page.mouse.move(page.viewportSize().width / 2, over.y + 40);
  const looked = await chosen(page);
  for (let step = 0; step < 9; step += 1) {
    await page.waitForTimeout(500);
    await page.mouse.move(page.viewportSize().width / 2 + step, over.y + 40 + step);
  }
  assert.equal(await chosen(page), looked, "a window that is looked at stays");
  await nameOf(page, "hermes").click();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(4000);
  await roster(page, "hermes");

  // A window at the side comes to the middle when it is pressed, as its name would bring it. The row
  // goes round: after the last window stands the first. It is pressed in the middle of what shows of
  // it: after a scroll a Mac has the page's scroll bar lying over the last pixels at the edge.
  await bring(page, ".reel");
  const { width } = page.viewportSize();
  const { y, height } = await page.locator(".reel").boundingBox();
  const place = () => page.evaluate(() => Math.round(window.scrollY));
  const before = await place();
  const beside = await page.locator('label[for="pick-claude-code"]').boundingBox();
  await page.mouse.click((beside.x + width) / 2, y + height / 2);
  await roster(page, "claude-code");
  assert.equal(await place(), before, "the page stays where it is");
  assert.equal(
    await page.evaluate(() => document.activeElement?.closest(".name, .reel") === null),
    true,
    "and the arrow keys go on moving the page",
  );
  // Pulled to the right, the one before comes back, and the pull itself presses nothing.
  await page.mouse.move(width / 2, y + height / 2);
  await page.mouse.down();
  await page.mouse.move(width / 2 + 60, y + height / 2, { steps: 4 });
  await page.mouse.move(width / 2 + 520, y + height / 2, { steps: 8 });
  await page.mouse.up();
  await roster(page, "hermes");
  // However long a swipe on a trackpad goes on, it brings one window and moves the page nowhere.
  for (const by of [18, 34, 60, 52, 40, 26, 14, 6]) await page.mouse.wheel(by, 0);
  await roster(page, "claude-code");
  await page.waitForTimeout(600);
  await roster(page, "claude-code");
  assert.equal(await place(), before, "nor does a swipe move it");
  await page.mouse.move(0, 0);
  await radio(page, "claude-code").press("ArrowRight");
  await page.waitForTimeout(4000);
  await roster(page, "codex");
  await page.evaluate(() => document.activeElement.blur());
  await settled(page);
}

/**
 * Under a finger, which picks no name before it presses one: the window beside, then the name that
 * was in turn until then, and any other. The window at the left is pressed, the last of the row: at
 * the right edge a Mac has the page's scroll bar, and a tap on that turns a whole page further.
 */
export async function agentsTapped(page) {
  await bring(page, ".reel");
  await roster(page, "claude-code");
  const { y, height } = await page.locator(".reel").boundingBox();
  await page.touchscreen.tap(6, y + height / 2);
  await roster(page, "hermes");
  for (const id of ["claude-code", "codex", "cursor"]) {
    await nameOf(page, id).tap();
    await roster(page, id);
  }
}

/** By pointer and by keyboard, where nothing moves: the row stands at once where it belongs. */
export async function agentsChosen(page) {
  await bring(page, "#agents");
  await roster(page, "claude-code");
  await nameOf(page, "codex").hover();
  await until(
    page,
    () => document.querySelector(".name input:checked").value === "codex",
    null,
    "a hand on a name takes the turn",
  );
  await roster(page, "codex");
  // Back to one that has been in turn before.
  await radio(page, "codex").press("ArrowLeft");
  await roster(page, "claude-code");
  await nameOf(page, "hermes").click();
  await roster(page, "hermes");
  // A press keeps it, whatever name the pointer goes over next.
  await nameOf(page, "pi").hover();
  await page.waitForTimeout(REST);
  await roster(page, "hermes");
  await page.mouse.move(0, 0);
}
