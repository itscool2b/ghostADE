// The scenes of the home page: the parts told in chapters (app/home/Chapters.tsx), and the scenes
// that stand by themselves. Checked in a page that browser.mjs has opened.
import assert from "node:assert/strict";
import { bring, eventually, PATIENT, REST, until } from "./page.mjs";

/** The parts told in chapters: each chapter by its name, and what is there only at its scene's end. */
const WORK_DONE = ".factory-worker:last-child[data-in]";
const TOLD = {
  factory: { goal: WORK_DONE, routes: WORK_DONE, report: WORK_DONE },
  remote: {
    answer: ".r-ask:not([data-gone])",
    pair: ".r-camera[data-gone]",
    assistant: ".r-task-foot[data-done]",
  },
};
/** A link to one of these goes to the part and chooses the chapter. */
const LINKED = {
  routes: ["factory", "routes"],
  report: ["factory", "report"],
  pairing: ["remote", "pair"],
};
const sceneOf = (part, name) => `#${part} .chapter-scene[data-scene="${name}"]`;
const radioOf = (page, part, name) => page.locator(`#${part}-${name}`);
const titleOf = (page, part, name) => page.locator(`label[for="${part}-${name}"]`);
/** The button at a chapter's line that plays it once more. */
const againOf = (page, part, name) =>
  page.locator(`#${part} .chapter:has(#${part}-${name}) .chapter-again`);

/** What a scene shows last is there, to be seen. */
const ended = ([scene, last]) => {
  const part = document.querySelector(scene).querySelector(last);
  return Boolean(part) && Number.parseFloat(getComputedStyle(part).opacity) > 0.99;
};
/** What a scene shows last is not there yet. */
const atFirst = ([scene, last]) => {
  const part = document.querySelector(scene).querySelector(last);
  return !part || Number.parseFloat(getComputedStyle(part).opacity) < 0.01;
};

/** Which chapter is chosen, which scene is seen, and where everything of the part is. */
const stage = (page, part) =>
  page.evaluate((part) => {
    const all = (what) => [...document.querySelectorAll(`#${part} ${what}`)];
    return {
      chosen: all(".chapter > :checked").map((radio) => radio.value),
      seen: all(".chapter-scene")
        .filter((scene) => getComputedStyle(scene).visibility === "visible")
        .map((scene) => scene.dataset.scene),
      laid: [
        document.documentElement.scrollHeight,
        ...all(".chapter, .chapter p, .chapter-scenes").flatMap((node) => {
          const { left, top, width, height } = node.getBoundingClientRect();
          return [left, top + window.scrollY, width, height].map(Math.round);
        }),
      ],
    };
  }, part);

/**
 * A part told in chapters, where motion is not welcome or no script runs: every word of its list is
 * there all the time, choosing shows that chapter's scene alone, at its end, and moves nothing.
 */
export async function chaptersStand(page) {
  for (const [part, chapters] of Object.entries(TOLD)) {
    const names = Object.keys(chapters);
    await bring(page, `#${part} .chapter-scenes`);
    const group = page.locator(`#${part}`).getByRole("radiogroup").first();
    assert.equal(await group.getByRole("radio").count(), names.length, part);
    assert.equal(await group.locator("h3:visible").count(), names.length);
    for (const text of await group.locator("p").allTextContents())
      assert.ok(text.length > 40, text);
    const { laid } = await stage(page, part);
    // From the last to the first, so the one that was chosen in print is chosen again.
    for (const name of names.toReversed()) {
      await titleOf(page, part, name).click();
      await shown(page, part, name);
      const place = [sceneOf(part, name), TOLD[part][name]];
      await until(page, ended, place, `${part} ${name} at its end`);
      assert.deepEqual((await stage(page, part)).laid, laid, `${name} moves nothing`);
    }
    assert.equal(await page.locator(`#${part} .chapter-again:visible`).count(), 0, "no replay");
    // By keyboard, and by its words: all of a chapter is the button.
    await radioOf(page, part, names[0]).press("ArrowDown");
    await shown(page, part, names[1]);
    const text = page.locator(`#${part}-${names[2]}-text`);
    await text.scrollIntoViewIfNeeded();
    const words = await text.boundingBox();
    await page.mouse.click(words.x + words.width / 2, words.y + words.height / 2);
    await shown(page, part, names[2]);
    await titleOf(page, part, names[0]).click();
  }
}
async function shown(page, part, name) {
  const { chosen, seen } = await stage(page, part);
  assert.deepEqual({ chosen, seen }, { chosen: [name], seen: [name] }, `${part} shows ${name}`);
}

/** What the scene that is seen of a part says, with its spaces folded. */
const wordsOf = async (page, part) =>
  (await page.locator(`#${part} .chapter-scene:visible`).allInnerTexts())
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Where motion is not welcome a scene says what was printed, word for word: the page with its
 * scripts beside the same page without them, as it wakes up, with another chapter chosen, and with
 * the first one chosen again. A page learns only after its first effects that motion is not welcome,
 * and a scene that had gone to its beginning by then once stayed there, half of it at its end.
 */
export async function scenesAsPrinted(page, printed) {
  for (const part of Object.keys(TOLD)) {
    const [first, second] = Object.keys(TOLD[part]);
    await bring(page, `#${part} .chapter-scenes`);
    await page.waitForTimeout(REST);
    for (const name of [null, second, first]) {
      for (const each of name ? [page, printed] : []) {
        await titleOf(each, part, name).click();
        await shown(each, part, name);
      }
      const words = await wordsOf(printed, part);
      assert.ok(words.length > 60, `${part} is printed with its words: ${words}`);
      assert.equal(await wordsOf(page, part), words, `${part}, ${name ?? "as it wakes up"}`);
    }
  }
}

/** A link to a chapter goes to its part, with the chapter chosen. */
export async function chaptersLinked(page, base) {
  for (const [id, [part, name]] of Object.entries(LINKED)) {
    await page.goto(`${base}/download`);
    await page.goto(`${base}/#${id}`);
    await page.waitForFunction(() => document.documentElement.hasAttribute("data-ready"));
    await until(
      page,
      ([part, name]) => {
        const { top, bottom } = document.getElementById(`${part}-title`).getBoundingClientRect();
        return (
          document.getElementById(`${part}-${name}`).checked && top >= 0 && bottom < innerHeight
        );
      },
      [part, name],
      `#${id} shows ${name} in ${part}`,
    );
  }
}

/** Scenes settle on their own. Moving to the next chapter is always a reader’s choice. */
export async function chaptersTold(page) {
  for (const [part, chapters] of Object.entries(TOLD)) {
    await bring(page, `#${part} .chapter-scenes`);
    for (const [name, last] of Object.entries(chapters)) {
      await titleOf(page, part, name).click();
      await shown(page, part, name);
      const scene = sceneOf(part, name);
      await againOf(page, part, name).waitFor({ timeout: PATIENT * 2 });
      await until(page, ended, [scene, last], `${part} ${name} settles`);
      const progress = page.locator(`#${part} .chapter:has(:checked) .chapter-bar i`);
      assert.equal(await progress.evaluate((bar) => bar.style.getPropertyValue("--to")), "1");
      await shown(page, part, name);
    }
  }
}

/** The chapter that somebody chose plays from its beginning and stays, and can be played again. */
export async function chapterKept(page) {
  const [part, name] = ["factory", "report"];
  const scene = sceneOf(part, name);
  const place = [scene, TOLD[part][name]];
  await bring(page, `#${part} .chapter-scenes`);
  await titleOf(page, part, name).click();
  await until(page, atFirst, place, "it plays from its beginning");
  const again = againOf(page, part, name);
  await again.waitFor({ timeout: 2 * PATIENT });
  await until(page, ended, place, "it plays to its end");
  // The selected report stays put long enough to read.
  await page.waitForTimeout(2600);
  assert.ok(await radioOf(page, part, name).isChecked(), "what was chosen stays");
  assert.equal(await page.locator(`#${part} .chapter-again:visible`).count(), 1, "one replay");
  assert.equal(
    await again.getAttribute("aria-label"),
    `Play it again: ${await titleOf(page, part, name).textContent()}`,
  );
  await again.press("Enter");
  await until(page, atFirst, place, "it plays again");
  await again.waitFor({ state: "hidden" });
}

/* ------------------------------------------------------------- the scenes that stand by themselves */

/** What privacy shows, side by side, and what is there only at each one's end. */
const TRUST = [
  ["#trust .scene.keys", ".night-sheet > :last-child[data-kept]"],
  ["#trust .scene.gate", '.gate-over > .belt[data-at="2"]'],
  ["#trust .scene.relay", '.relay-between .belt[data-at="4"]'],
];
const replayOf = (scene) => `${scene} + .replay`;

/**
 * The three sheets play once by themselves when they come on screen, one after another. The page keeps
 * the order itself: on a busy machine a look from here comes after the next one has begun.
 */
export async function trustPlays(page) {
  const begun = page.evaluate(
    ([trust, within]) =>
      new Promise((done) => {
        const said = [];
        const scenes = trust.map(([scene]) => document.querySelector(scene));
        const watch = new MutationObserver((changes) => {
          for (const { target } of changes) {
            const at = scenes.indexOf(target);
            const waited = at === 0 || Boolean(scenes[at - 1].querySelector(trust[at - 1][1]));
            said.push(`${trust[at][0]} ${waited ? "in its turn" : "too soon"}`);
          }
          if (said.length >= scenes.length) end();
        });
        const rest = setTimeout(() => end(), within);
        const end = () => {
          watch.disconnect();
          clearTimeout(rest);
          done(said);
        };
        for (const scene of scenes) watch.observe(scene, { attributeFilter: ["data-started"] });
      }),
    [TRUST, 6 * PATIENT],
  );
  await bring(page, "#trust .night-cards");
  assert.deepEqual(
    await begun,
    TRUST.map(([scene]) => `${scene} in its turn`),
    "each waits for the last thing the one before it shows",
  );
  for (const [scene, last] of TRUST) {
    await page.locator(`${replayOf(scene)}[data-on]`).waitFor({ timeout: 2 * PATIENT });
    await until(page, ended, [scene, last], `${scene} ends`);
  }
  // From its beginning, by keyboard.
  const [scene, last] = TRUST[1];
  const replay = page.locator(replayOf(scene));
  assert.equal(await replay.getAttribute("aria-label"), "Play it again");
  await replay.press("Enter");
  await until(page, atFirst, [scene, last], `${scene} starts again`);
}

/** Where motion is not welcome every scene stands at its end, and offers nothing to play. */
export async function scenesRest(page) {
  for (const [scene, last] of TRUST) {
    await bring(page, scene);
    assert.ok(await page.evaluate(ended, [scene, last]), `${scene} stands at its end`);
    assert.equal(await page.locator(replayOf(scene)).isVisible(), false, `${scene} replays`);
  }
  assert.equal(
    await page.locator(":is(.scene, .screen)[data-started]").count(),
    0,
    "nothing has begun to play",
  );
}

/* --------------------------------------------------------------------- the answer from the phone */

const allow = (page) => page.getByRole("button", { name: "Allow once, on the phone" });
const again = (page) => page.getByRole("button", { name: "Ask again" });
/** The phone shows the chat with its question, or with what the agent said once it was allowed. */
const shows = (page, answered) =>
  until(
    page,
    (answered) => {
      const screen = document.querySelector('.screen[data-screen="answer"]');
      const seen = (what) => {
        const part = screen.querySelector(what);
        const box = part.getBoundingClientRect();
        const glass = document.querySelector(".handset-glass").getBoundingClientRect();
        return (
          Number.parseFloat(getComputedStyle(part).opacity) > 0.99 &&
          part.checkVisibility({ visibilityProperty: true }) &&
          box.top > glass.top &&
          box.bottom < glass.bottom
        );
      };
      return seen(".r-reply") === answered && seen(".r-ask") === !answered;
    },
    answered,
    answered ? "the agent has answered" : "the chat asks",
  );
/** What a reader who cannot see the phone hears of what they did there. */
const heard = async (page, what) =>
  assert.match(
    await page.locator('.screen[data-screen="answer"] [role="status"]').textContent(),
    what,
  );
const ANSWERS = /All seven tests passed.*320 pixels/;
const REJECTED = /Request rejected.*didn’t run/;
const holdsKeyboard = (page, button, what) =>
  eventually(page, () => button.evaluate((el) => document.activeElement === el), what);

/** Nothing selects Allow for the reader. Test both decisions, keyboard focus and the reset. */
export async function answerGiven(page) {
  await titleOf(page, "remote", "answer").click();
  await bring(page, ".handset");
  await againOf(page, "remote", "answer").waitFor({ timeout: PATIENT * 2 });
  await page.waitForTimeout(REST);
  await answerWaits(page);
  assert.ok(await radioOf(page, "remote", "answer").isChecked(), "the part stays with it");
}

export async function answerWaits(page) {
  await bring(page, ".handset");
  await shows(page, false);
  assert.equal(await page.locator("#trial-command").textContent(), "Run pnpm test download");
  if (!(await page.locator("html[data-ready]").count())) {
    assert.equal(await page.locator(".r-static").count(), 2);
    for (const [index, expected] of [ANSWERS, REJECTED].entries()) {
      const summary = page.locator(".r-static summary").nth(index);
      await summary.press("Enter");
      const result = page.locator(".r-static[open] p");
      assert.ok(await result.isVisible(), "the printed page shows the result");
      assert.match(await result.textContent(), expected);
      await summary.press("Enter");
      assert.equal(await page.locator(".r-static[open]").count(), 0);
    }
    return;
  }
  for (const [button, result] of [
    [allow(page), ANSWERS],
    [page.getByRole("button", { name: "Reject, on the phone" }), REJECTED],
  ]) {
    await button.press("Enter");
    await shows(page, true);
    await heard(page, result);
    await holdsKeyboard(page, again(page), "the keyboard goes on to Ask again");
    await again(page).press("Enter");
    await shows(page, false);
    await holdsKeyboard(page, allow(page), "the keyboard returns to the question");
  }
}
