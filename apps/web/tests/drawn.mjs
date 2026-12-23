// What the site draws by hand and what the home page plays: the wing, the three stories and
// Recently shipped, checked in a page that browser.mjs has opened.
import assert from "node:assert/strict";

const bring = (page, selector) =>
  page.evaluate(
    (part) => document.querySelector(part).scrollIntoView({ block: "center", behavior: "instant" }),
    selector,
  );

/** Asks until the answer is yes. It asks from here, so it works where scripts are off too. */
async function eventually(page, ask, what) {
  const end = Date.now() + PATIENT;
  while (!(await ask())) {
    assert.ok(Date.now() < end, what);
    await page.waitForTimeout(50);
  }
}
/** Waits until the page answers yes. */
export const until = (page, ask, argument, what) =>
  eventually(page, () => page.evaluate(ask, argument), what);

/** Whether the hand draws this line again within the time given. */
const redrawn = (page, selector, within) =>
  page.evaluate(
    ([part, within]) =>
      new Promise((done) => {
        const watch = new MutationObserver(() => end(true));
        const rest = setTimeout(() => end(false), within);
        const end = (drawn) => {
          watch.disconnect();
          clearTimeout(rest);
          done(drawn);
        };
        watch.observe(document.querySelector(part), { attributeFilter: ["d"] });
      }),
    [selector, within],
  );
/** A drawing on screen is drawn at least twelve times a second, so this long without one is rest. */
const REST = 600;
const PATIENT = 8000;

/**
 * Every state a scene goes through while something is done to it, until the last one given, or as
 * far as it has come when patience ends.
 */
async function states(page, scene, attribute, last, act) {
  const [seen] = await Promise.all([
    page.evaluate(
      ([scene, attribute, last, within]) =>
        new Promise((done) => {
          const node = document.querySelector(scene);
          const seen = [];
          const end = () => {
            watch.disconnect();
            clearTimeout(rest);
            done(seen);
          };
          const rest = setTimeout(end, within);
          const watch = new MutationObserver(() => {
            seen.push(node.getAttribute(attribute));
            if (seen.at(-1) === last) end();
          });
          watch.observe(node, { attributeFilter: [attribute] });
        }),
      [scene, attribute, last, 2 * PATIENT],
    ),
    act(),
  ]);
  return seen;
}

/** The wings of the home page: the hero's, the formation over the last words and the footer's. */
const HOME = [".hero-wing", ".flock", ".footer-signature"];

/** The hand goes on drawing each wing for as long as it is on screen, and rests when it is not. */
export async function wingsFly(page) {
  for (const place of HOME) {
    await bring(page, place);
    const line = `${place} .wing-body`;
    await page
      .locator(`${place}:is(svg), ${place} .wing`)
      .and(page.locator("[data-drawn]"))
      .waitFor();
    assert.ok(await redrawn(page, line, PATIENT), `${place} is drawn while it is on screen`);
    await bring(page, place === HOME[0] ? HOME[2] : HOME[0]);
    await page.waitForFunction(
      (part) => !document.querySelector(part).closest("svg").hasAttribute("data-flying"),
      line,
    );
    assert.equal(await redrawn(page, line, REST), false, `${place} rests offscreen`);
  }
}

/** Every wing is whole, still, and as the page's own HTML has it. */
export async function wingsRest(page, html) {
  for (const place of HOME) {
    const lines = () =>
      page
        .locator(`${place} :is(.wing-body, .wing-ink)`)
        .evaluateAll((paths) => paths.map((path) => path.getAttribute("d")));
    const now = await lines();
    assert.ok(now.length > 0 && now.every((d) => d.length > 200), `${place} is whole`);
    // One that was flying is told to stop at the page's next frame, which can be a moment away.
    await eventually(
      page,
      async () => (await lines()).every((d) => html.includes(d)),
      `${place} is the drawing in the HTML`,
    );
    await bring(page, place);
    assert.equal(await redrawn(page, `${place} .wing-body`, REST), false, `${place} stands still`);
  }
}

const AGENTS = ["claude-code", "codex", "cursor", "opencode", "pi"];

/** Choosing who takes the next turn, by pointer and by keyboard, changes the chat to that agent. */
export async function handoffTurns(page) {
  await bring(page, "#handoff");
  const radio = (agent) => page.locator(`#handoff input[value="${agent}"]`);
  const choose = (agent) => page.locator(`#handoff label:has([value="${agent}"])`).click();
  // The chat handed on lies over the first, and a third agent's own foot over that.
  const shows = async (agent) => {
    assert.ok(await radio(agent).isChecked(), agent);
    await until(
      page,
      (expected) =>
        [...document.querySelectorAll(".handoff-window img")].every(
          (picture, i) => (getComputedStyle(picture).visibility === "visible") === expected[i],
        ),
      AGENTS.map(
        (each) => each === AGENTS[0] || each === agent || (each === "codex" && agent !== AGENTS[0]),
      ),
      `the chat with ${agent} next`,
    );
  };
  await shows("codex");
  for (const agent of AGENTS) {
    await choose(agent);
    await shows(agent);
  }
  await radio("pi").press("ArrowUp");
  await shows("opencode");
  await radio("opencode").press("ArrowDown");
  await shows("pi");
  await choose("codex");
}

const goal = (page) => page.locator(".goal-press");
const answer = (page) => page.locator(".answer-press");

/** Each story plays once by itself when it comes on screen, and again whenever it is pressed. */
export async function storiesPlay(page) {
  await bring(page, "#handoff");
  await page.locator("#handoff[data-live]").waitFor({ timeout: 15000 });
  await bring(page, ".goal");
  await page.locator('.goal[data-goal="sent"]').waitFor({ timeout: 15000 });
  assert.equal(await goal(page).getAttribute("aria-label"), "Start again");
  assert.deepEqual(
    await states(page, ".goal", "data-goal", "sent", () => goal(page).press("Enter")),
    ["typed", "sending", "sent"],
  );
  await bring(page, ".answer");
  await page.locator('.answer[data-answer="answered"]').waitFor({ timeout: 15000 });
  assert.equal(await answer(page).getAttribute("aria-label"), "Ask again");
  assert.deepEqual(
    await states(page, ".answer", "data-answer", "answered", () => answer(page).click()),
    ["asking", "flying", "answered"],
  );
  await page.locator(".answer-peek .wing[data-flying]").waitFor();
}

/** Where motion is not welcome nothing plays by itself: a press shows the other end of the story. */
export async function storiesRest(page) {
  for (const [scene, attribute, press, first, names] of [
    [".goal", "data-goal", goal, null, ["Start again", "Start chat, with this goal"]],
    [".answer", "data-answer", answer, "asking", ["Allow once, on the phone", "Ask again"]],
  ]) {
    await bring(page, scene);
    await page.waitForTimeout(REST);
    const node = page.locator(scene);
    assert.equal(await node.getAttribute(attribute), first, `${scene} waits`);
    const button = press(page);
    assert.equal(await button.getAttribute("aria-label"), names[0]);
    await button.press("Enter");
    const told = attribute === "data-goal" ? ["typed", "sent"] : ["answered", "asking"];
    assert.equal(await node.getAttribute(attribute), told[0]);
    assert.equal(await button.getAttribute("aria-label"), names[1]);
    await button.click();
    assert.equal(await node.getAttribute(attribute), told[1]);
    assert.equal(await button.getAttribute("aria-label"), names[0]);
  }
}

/**
 * Every release by keyboard: its words open, its window stands in front, and the ones that flew
 * past it leave the page no wider and nowhere to go sideways.
 */
export async function releasesTurn(page) {
  await bring(page, ".deck");
  const radios = page.locator('.release input[name="release"]');
  const count = await radios.count();
  assert.ok(count >= 3, "a list of releases");
  assert.equal(await page.locator("label.deck-window").count(), count, "a window for each");
  await radios.first().focus();
  for (let index = 0; index < count; index += 1) {
    if (index > 0) await page.keyboard.press("ArrowDown");
    assert.ok(await radios.nth(index).isChecked());
    // It slides out from behind its first window when it is first seen, which can be a moment later.
    // WebKit calls a transition finished up to a frame before it draws its end, so the words that
    // close are asked for by themselves.
    await until(
      page,
      (index) => {
        const deck = document.querySelector(".shipped");
        const places = [...deck.querySelectorAll(".deck-window")]
          .slice(index)
          .map((each) => each.getBoundingClientRect());
        return (
          deck.getAnimations({ subtree: true }).every(({ playState }) => playState !== "running") &&
          places.every(
            ({ width, top }, i) =>
              i === 0 || (width < places[i - 1].width && top < places[i - 1].top),
          ) &&
          [...deck.querySelectorAll(".release-more")].every(
            (more, each) => (getComputedStyle(more).visibility === "visible") === (each === index),
          )
        );
      },
      index,
      `release ${index + 1} alone is open, the deck runs back from it, and both rest`,
    );
    const now = await page.evaluate(() => {
      const front = document.querySelectorAll(".deck-window");
      const box = document.querySelector(".deck").getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.bottom - box.height / 4);
      window.scrollTo({ left: 600, behavior: "instant" });
      return {
        front: [...front].indexOf(hit?.closest(".deck-window")),
        wider: document.documentElement.scrollWidth - window.innerWidth,
        sideways: window.scrollX,
      };
    });
    assert.deepEqual(
      now,
      { front: index, wider: Math.min(0, now.wider), sideways: 0 },
      `release ${index + 1}`,
    );
  }
  await radios.first().check();
}

/** The far end of the deck runs up to the heading, and stays behind it. */
export async function headingClear(page) {
  await bring(page, "#shipped-title");
  const covered = await page.evaluate(() => {
    const title = document.querySelector("#shipped-title");
    const { left, top, width, height } = title.getBoundingClientRect();
    const spots = Array.from({ length: 24 }, (_, i) => [((i % 8) + 0.5) / 8, (i >> 3) / 3 + 1 / 6]);
    return spots.filter(
      ([x, y]) => document.elementFromPoint(left + x * width, top + y * height) !== title,
    ).length;
  });
  assert.equal(covered, 0, "Recently shipped is covered by its own windows");
}

/** The same ink wing on every other page that has one, drawn as it arrives, with no 3D behind it. */
export async function wingsElsewhere(page, base) {
  const asked = [];
  const listen = (request) => {
    if (/\/studio\b/.test(request.url())) asked.push(request.url());
  };
  page.on("request", listen);
  for (const path of ["download", "changelog", "plus", "plus/done", "no-such-page"]) {
    await page.goto(`${base}/${path}`);
    await page.locator("main .wing[data-drawn]").first().waitFor();
    assert.equal(await page.locator("canvas").count(), 0, path);
  }
  page.off("request", listen);
  assert.deepEqual(asked, [], "no page but home asks for the 3D scene");
}
