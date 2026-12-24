// What the home page draws and plays: its one ghost, the scenes, the themes and what opens the
// closing part, checked in a page that browser.mjs has opened.
import assert from "node:assert/strict";

export const bring = (page, selector, block = "center") =>
  page.evaluate(
    ([part, block]) => document.querySelector(part).scrollIntoView({ block, behavior: "instant" }),
    [selector, block],
  );

const PATIENT = 8000;
/** A living ghost is drawn at least twelve times a second, so this long without one is rest. */
const REST = 600;

/** Asks until the answer is yes. It asks from here, so it works where scripts are off too. */
async function eventually(page, ask, what, patient = PATIENT) {
  const end = Date.now() + patient;
  while (!(await ask())) {
    assert.ok(Date.now() < end, what);
    await page.waitForTimeout(50);
  }
}
/** Waits until the page answers yes. */
export const until = (page, ask, argument, what, patient) =>
  eventually(page, () => page.evaluate(ask, argument), what, patient);

/** Loaded and decoded. WebKit refuses a decode asked for before a lazy picture starts to load. */
export async function decoded(photo) {
  await until(photo.page(), (el) => el.complete, await photo.elementHandle(), "a picture loads");
  await photo.evaluate((el) => el.decode());
}

/** Whether any of these lines is drawn again within the time given. */
const redrawn = (page, selector, within) =>
  page.evaluate(
    ([lines, within]) =>
      new Promise((done) => {
        const watch = new MutationObserver(() => end(true));
        const rest = setTimeout(() => end(false), within);
        const end = (drawn) => {
          watch.disconnect();
          clearTimeout(rest);
          done(drawn);
        };
        for (const line of document.querySelectorAll(lines))
          watch.observe(line, { attributeFilter: ["d"] });
      }),
    [selector, within],
  );

/* -------------------------------------------------------------------------------- the ghost */

/** Its perches, in the order of the page: one in every part. */
const PERCHES = [
  ".hero-ghost",
  ".agents-perch",
  "#handoff .stage-perch",
  "#factory .stage-perch",
  "#remote .stage-perch",
  ".statement-perch",
  ".film-perch",
  ".library-perch",
  ".themes-perch",
  ".night-head .head-perch",
  ".games-head .head-perch",
  ".level-player",
  ".games-rim",
  ".shipped .line-ghost",
  ".faq-ghost",
  ".close-ghost",
];
const LIVING = ".thread-ghost .g-ghost";

/** How many ghosts of the page's thread can be seen: the living one, and any left on a perch. */
const seen = (page) =>
  page
    .locator(".perch > .g-ghost, .thread-ghost > .g-ghost")
    .evaluateAll(
      (ghosts) => ghosts.filter((ghost) => getComputedStyle(ghost).visibility === "visible").length,
    );

/** The living ghost is on this perch, as large as the perch is. */
export const ghostComes = (page, perch) =>
  until(
    page,
    ([perch, living]) => {
      const box = document.querySelector(perch).getBoundingClientRect();
      const ghost = document.querySelector(living).parentElement.getBoundingClientRect();
      return (
        Math.abs(ghost.left + ghost.right - box.left - box.right) < 6 &&
        Math.abs(ghost.top + ghost.bottom - box.top - box.bottom) < 6 &&
        Math.abs(ghost.width - box.width) < 4
      );
    },
    [perch, LIVING],
    `the ghost comes to ${perch}`,
  );

/**
 * There is one ghost on the page and it goes along with the reader: in every part it comes to that
 * part's perch, as large as the perch is, and goes on living there; the ghosts printed on the
 * perches have stepped back for it.
 */
export async function ghostFollows(page) {
  await page.locator("main[data-thread]").waitFor();
  assert.equal(await page.locator("[data-perch]").count(), PERCHES.length, "a perch in every part");
  assert.equal(await seen(page), 1, "one ghost on the page");
  for (const place of PERCHES) {
    await bring(page, place);
    // A part is being read once its top is a little over the middle of the window.
    await page.evaluate(() =>
      window.scrollBy({ top: window.innerHeight / 8, behavior: "instant" }),
    );
    await ghostComes(page, place);
  }
  assert.ok(await redrawn(page, `${LIVING} path`, PATIENT), "it goes on living on its perch");
  assert.equal(await seen(page), 1, "and there is still one of it");
}

/** Where motion is not welcome a ghost stands in every part, whole, still, as the HTML has it. */
export async function ghostsRest(page, html) {
  await eventually(
    page,
    async () => (await page.locator("main[data-thread]").count()) === 0,
    "no ghost flies",
  );
  assert.equal(await seen(page), PERCHES.length, "a ghost in every part");
  for (const place of PERCHES) {
    const line = `${place} .g-ghost path`;
    // One that was alive a moment ago is told to stand still at the page's next frame.
    await eventually(
      page,
      async () => {
        const drawn = await page.locator(line).first().getAttribute("d");
        return drawn.length > 200 && html.includes(drawn);
      },
      `${place} is the ghost in the HTML`,
    );
  }
  assert.equal(await redrawn(page, ".g-ghost path", REST), false, "every ghost stands still");
}

/* ------------------------------------------------------------------------------- the scenes */

const AGENTS = ["claude-code", "codex", "cursor", "opencode", "pi"];

/**
 * Choosing who takes the next turn, by pointer and by keyboard, says that agent in every place the
 * chat names it.
 */
export async function handoffTurns(page) {
  await bring(page, ".handoff-menu");
  const radio = (agent) => page.locator(`.handoff-menu input[value="${agent}"]`);
  const choose = (agent) => page.locator(`.handoff-menu label:has([value="${agent}"])`).click();
  const shows = async (agent) => {
    assert.ok(await radio(agent).isChecked(), agent);
    await until(
      page,
      (agent) =>
        [...document.querySelectorAll(".handoff .next")].every((place) => {
          const said = [...place.children].filter(
            (each) => getComputedStyle(each).display !== "none",
          );
          return said.length === 1 && said[0].dataset.is === agent;
        }),
      agent,
      `the chat with ${agent} next`,
    );
  };
  for (const agent of AGENTS) {
    await choose(agent);
    await shows(agent);
  }
  await radio("pi").press("ArrowUp");
  await shows("opencode");
  await radio("opencode").press("ArrowDown");
  await shows("pi");
  await choose("codex");
  await shows("codex");
}

/** Every scene that plays by itself, and a part of it that is there only once it has ended. */
const SCENES = [
  [".scene.handoff", ".app-turn > .app-answer:last-child"],
  [".scene.planned", ".plan-build"],
  [".scene.limit", ".limit-said"],
  [".scene.board", ".board-task[data-done]"],
  [".scene.routing", "p:last-of-type .routing-who"],
  [".scene.report", ".report-actions [data-chosen]"],
  [".scene.pair", ".pair-said"],
  [".scene.relay", "p:last-of-type .relay-text"],
  [".scene.told", ".told-back"],
  [".scene.keys", "p[data-kept]:last-of-type"],
  [".scene.gate", ".gate-said[data-ran]"],
  [".scene.jump", ".jump-said"],
  [".scene.mark", ".mark-foot svg"],
];
const replayOf = (scene) => `${scene} + .replay`;

/** The last thing a scene shows is on the page, to be seen. */
const ended = ([scene, last]) => {
  const part = document.querySelector(scene).querySelector(last);
  return Boolean(part) && Number.parseFloat(getComputedStyle(part).opacity) > 0.99;
};

/** Each scene plays once by itself when it comes on screen, and again when it is asked to. */
export async function scenesPlay(page) {
  for (const [scene, last] of SCENES) {
    await bring(page, scene);
    await page.locator(`${scene}[data-started]`).waitFor({ timeout: 2 * PATIENT });
    await page.locator(`${replayOf(scene)}[data-on]`).waitFor({ timeout: 3 * PATIENT });
    await until(page, ended, [scene, last], `${scene} ends`);
  }
  // From the beginning, by keyboard: what came last is gone, and comes again.
  const [scene, last] = SCENES[1];
  await bring(page, scene);
  const replay = page.locator(replayOf(scene));
  assert.equal(await replay.getAttribute("aria-label"), "Play it again");
  await replay.press("Enter");
  await until(
    page,
    ([scene, last]) =>
      Number.parseFloat(
        getComputedStyle(document.querySelector(scene).querySelector(last)).opacity,
      ) < 0.01,
    [scene, last],
    `${scene} starts again`,
  );
  await page.locator(`${replayOf(scene)}[data-on]`).waitFor({ timeout: 3 * PATIENT });
}

/** Where motion is not welcome every scene stands at its end, and offers nothing to play. */
export async function scenesRest(page) {
  for (const scene of SCENES) {
    await bring(page, scene[0]);
    assert.ok(await page.evaluate(ended, scene), `${scene[0]} stands at its end`);
    assert.equal(await page.locator(`${scene[0]}[data-started]`).count(), 0, `${scene[0]} plays`);
    assert.equal(await page.locator(replayOf(scene[0])).isVisible(), false, `${scene[0]} replays`);
  }
}

const state = (page) => page.locator(".scene.answer").getAttribute("data-state");
const allow = (page) => page.getByRole("button", { name: "Allow once, on the phone" });
const again = (page) => page.getByRole("button", { name: "Ask again" });

/** Every state the answered request goes through while something is done to it, until `last`. */
async function states(page, last, act) {
  const [seen] = await Promise.all([
    page.evaluate(
      ([last, within]) =>
        new Promise((done) => {
          const node = document.querySelector(".scene.answer");
          const seen = [];
          const end = () => {
            watch.disconnect();
            clearTimeout(rest);
            done(seen);
          };
          const rest = setTimeout(end, within);
          const watch = new MutationObserver(() => {
            seen.push(node.dataset.state);
            if (seen.at(-1) === last) end();
          });
          watch.observe(node, { attributeFilter: ["data-state"] });
        }),
      [last, 2 * PATIENT],
    ),
    act(),
  ]);
  return seen;
}

/** The request is allowed on the phone, the ghost carries the answer over, and the chat goes on. */
export async function answerCarried(page) {
  await bring(page, ".scene.answer");
  await page.locator('.scene.answer[data-state="answered"]').waitFor({ timeout: 2 * PATIENT });
  assert.deepEqual(await states(page, "asking", () => again(page).click()), ["asking"]);
  assert.deepEqual(await states(page, "answered", () => allow(page).press("Enter")), [
    "carried",
    "answered",
  ]);
  // The button that was pressed has gone: the keyboard is on the one that asks again.
  await until(
    page,
    () => document.activeElement?.classList.contains("answer-again"),
    null,
    "the keyboard goes on to Ask again",
  );
}

/** Where motion is not welcome nobody answers by themselves, and a press answers at once. */
export async function answerWaits(page) {
  await bring(page, ".scene.answer");
  await page.waitForTimeout(REST);
  assert.equal(await state(page), "asking", "the request waits");
  await allow(page).press("Enter");
  assert.equal(await state(page), "answered");
  await again(page).click();
  assert.equal(await state(page), "asking");
}

/* ------------------------------------------------------------------------------- the themes */

/** The window on the wall wears the theme that is picked, and nothing else once it has turned. */
export async function themesTurn(page, scripts = true) {
  await bring(page, ".wall");
  if (scripts) await page.locator(".wall[data-open]").waitFor();
  const tiles = page.getByRole("radiogroup", { name: "Themes" });
  assert.equal(await tiles.getByRole("radio").count(), 16);
  const wears = async (id) => {
    assert.ok(await tiles.locator(`input[value="${id}"]`).isChecked(), id);
    await until(
      page,
      ([id, scripts]) => {
        const ground = (node, look) =>
          getComputedStyle(node.querySelector(`[data-look="${look}"] .app`)).backgroundColor;
        const worn = [...document.querySelectorAll(".wall-stage .wearing")];
        if (scripts && (worn.length !== 1 || worn[0].dataset.wears !== id)) return false;
        const probe = document.querySelector(`.theme-tile[data-wears="${id}"]`);
        const own = (look) =>
          getComputedStyle(probe.querySelector(`[data-look="${look}"]`)).backgroundColor;
        return ["light", "dark"].every((look) => ground(worn.at(-1), look) === own(look));
      },
      [id, scripts],
      `the window wears ${id}`,
    );
  };
  await wears("aura");
  await tiles.locator('label:has([value="claude"])').click();
  await wears("claude");
  await tiles.locator('input[value="claude"]').press("ArrowRight");
  await wears("codex");
  // One picked while another is still turning: the last one stays.
  await tiles.locator('label:has([value="moss"])').click();
  await tiles.locator('label:has([value="void"])').click();
  await wears("void");
  if (scripts) {
    const slider = page.getByRole("slider", { name: "How much of the window is light" });
    const split = () =>
      page
        .locator(".wall-stage")
        .evaluate((stage) =>
          Number.parseFloat(getComputedStyle(stage).getPropertyValue("--split")),
        );
    await slider.press("Home");
    assert.equal(await split(), 0, "all of it is dark");
    await slider.press("End");
    assert.equal(await split(), 100, "all of it is light");
    const box = await page.locator(".wall-stage").boundingBox();
    await page.mouse.move(box.x + box.width * 0.9, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 4, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    assert.ok(Math.abs((await split()) - 25) < 1, "its edge goes where it is pushed");
  }
  await tiles.locator('label:has([value="aura"])').click();
  await wears("aura");
}

/* --------------------------------------------------------------------------- the other pages */

/** Nothing stands over a part's heading: the ghost sits beside it, or over it. */
export async function headingClear(page, heading = "#shipped-title") {
  await bring(page, heading);
  const covered = await page.evaluate((heading) => {
    const title = document.querySelector(heading);
    const { left, top, width, height } = title.getBoundingClientRect();
    const ghosts = [...document.querySelectorAll(".perch, .thread-ghost")]
      .filter((ghost) => getComputedStyle(ghost.firstElementChild).visibility === "visible")
      .map((ghost) => ghost.getBoundingClientRect());
    // As far as the words go: a heading's box runs on to the end of its column.
    const words = document.createRange();
    words.selectNodeContents(title);
    const text = words.getBoundingClientRect();
    const under = Array.from({ length: 24 }, (_, i) => [
      left + (((i % 8) + 0.5) / 8) * width,
      top + ((i >> 3) / 3 + 1 / 6) * height,
    ]).filter(([x, y]) => !title.contains(document.elementFromPoint(x, y)));
    return {
      under: under.length,
      ghosts: ghosts.filter(
        (box) =>
          box.width > 0 &&
          box.right > text.left + 1 &&
          box.left < text.right - 1 &&
          box.bottom > text.top + 1 &&
          box.top < text.bottom - 1,
      ).length,
    };
  }, heading);
  assert.deepEqual(covered, { under: 0, ghosts: 0 }, `${heading} is covered`);
}

/** The ghost on every other page, alive, and nothing of the home page's asked for there. */
export async function ghostElsewhere(page, base) {
  const asked = [];
  const listen = (request) => {
    if (/\/rooftop-game\b/.test(request.url())) asked.push(request.url());
  };
  page.on("request", listen);
  for (const path of ["download", "changelog", "plus/done", "no-such-page"]) {
    await page.goto(`${base}/${path}`);
    await page.waitForFunction(() => document.documentElement.hasAttribute("data-ready"));
    assert.ok(await redrawn(page, "main .g-ghost path", PATIENT), `a living ghost on /${path}`);
    assert.equal(await page.locator("canvas").count(), 0, path);
  }
  page.off("request", listen);
  assert.deepEqual(asked, [], "no page but home asks for its game");
}
