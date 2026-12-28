// The scenes of the home page: the parts told in chapters (app/home/Chapters.tsx), and the scenes
// that stand by themselves. Checked in a page that browser.mjs has opened.
import assert from "node:assert/strict";
import { bring, eventually, PATIENT, REST, toTop, until } from "./page.mjs";

/** The parts told in chapters: each chapter by its name, and what is there only at its scene's end. */
const TOLD = {
  handoff: {
    next: ".handoff .app-answer:last-child",
    plan: ".planned .planned-built",
    limit: ".limit .limit-ways [data-chosen]",
  },
  factory: {
    goal: ".board .board-said .ui-pill",
    routes: ".routing .routing-who[data-swapped]",
    report: ".report li:last-child .tick[data-done]",
  },
  remote: {
    answer: ".r-reply[data-in]",
    pair: ".r-camera[data-gone]",
    assistant: ".r-task-foot[data-done]",
  },
};
/** The request on the phone waits for its reader wherever nothing answers it by itself. */
const WAITS = ".r-ask:not([data-gone])";
const stoodAt = (part, name) => (name === "answer" ? WAITS : TOLD[part][name]);
/** A link to one of these goes to the part and chooses the chapter. */
const LINKED = {
  switching: ["handoff", "plan"],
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
      const place = [sceneOf(part, name), stoodAt(part, name)];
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
  (await page.locator(`#${part} .ui`).allInnerTexts()).join(" ").replace(/\s+/g, " ").trim();

/**
 * Where motion is not welcome a scene says what was printed, word for word: the page with its
 * scripts beside the same page without them, as it wakes up, with another chapter chosen, and with
 * the first one chosen again. A page learns only after its first effects that motion is not welcome,
 * and a scene that had gone to its beginning by then once stayed there, half of it at its end.
 */
export async function scenesAsPrinted(page, printed) {
  for (const part of ["handoff", "factory"]) {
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

/**
 * The parts tell themselves: the chosen scene plays to its end while the bar over its chapter fills,
 * and the next one follows from its beginning, round and round, until somebody chooses. All of them
 * are told at once, in a window as tall as they are.
 */
export async function chaptersTold(page) {
  const { width, height } = page.viewportSize();
  const parts = Object.keys(TOLD);
  const tall = await page.evaluate((parts) => {
    const [first, last] = [parts[0], parts.at(-1)].map((id) =>
      document.getElementById(id).getBoundingClientRect(),
    );
    return Math.ceil(last.bottom - first.top) + 200;
  }, parts);
  await page.setViewportSize({ width, height: tall });
  await bring(page, `#${parts[0]}`, "start");
  const told = await page.evaluate(
    ([told, within]) => {
      const ended = (scene, last) => {
        const part = scene.querySelector(last);
        return Boolean(part) && Number.parseFloat(getComputedStyle(part).opacity) > 0.99;
      };
      const tell = (part, chapters) =>
        new Promise((done) => {
          const names = Object.keys(chapters);
          const box = document.getElementById(part);
          const scenes = names.map((name) => box.querySelector(`[data-scene="${name}"]`));
          const bars = [...box.querySelectorAll(".chapter-bar i")];
          const on = () => scenes.findIndex((scene) => scene.hasAttribute("data-on"));
          const said = [];
          let at = on();
          const watch = new MutationObserver(() => {
            const next = on();
            if (next === at || next < 0) return;
            said.push({
              from: names[at],
              ended: ended(scenes[at], chapters[names[at]]),
              full: bars[at].style.getPropertyValue("--to"),
              to: names[next],
              anew: !ended(scenes[next], chapters[names[next]]),
              radio: box.querySelector(".chapter > :checked").value,
            });
            at = next;
            if (said.length === names.length) end();
          });
          const rest = setTimeout(() => end(), within);
          const end = () => {
            watch.disconnect();
            clearTimeout(rest);
            done(said);
          };
          for (const scene of scenes) watch.observe(scene, { attributeFilter: ["data-on"] });
        });
      return Promise.all(Object.entries(told).map(([part, chapters]) => tell(part, chapters)));
    },
    [TOLD, 8 * PATIENT],
  );
  for (const [index, part] of parts.entries()) {
    const names = Object.keys(TOLD[part]);
    assert.deepEqual(
      told[index],
      names.map((name, at) => {
        const next = names[(at + 1) % names.length];
        return { from: name, ended: true, full: "1", to: next, anew: true, radio: next };
      }),
      `${part} tells its chapters one after another, and begins again`,
    );
  }
  await page.setViewportSize({ width, height });
}

/** The chapter that somebody chose plays from its beginning and stays, and can be played again. */
export async function chapterKept(page) {
  const [part, name] = ["handoff", "limit"];
  const scene = sceneOf(part, name);
  const place = [scene, TOLD[part][name]];
  await bring(page, `#${part} .chapter-scenes`);
  await titleOf(page, part, name).click();
  await until(page, atFirst, place, "it plays from its beginning");
  const again = againOf(page, part, name);
  await again.waitFor({ timeout: 2 * PATIENT });
  await until(page, ended, place, "it plays to its end");
  // Longer than a part that goes on by itself lets a scene stand.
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

/* ----------------------------------------------------------------------- the chat's next turn */

const NEXT = ["claude-code", "codex", "cursor", "opencode", "pi"];

/**
 * Choosing who takes the next turn, by pointer and by keyboard, says that agent in every place the
 * chat names it.
 */
export async function handoffTurns(page) {
  await titleOf(page, "handoff", "next").click();
  await bring(page, ".dock");
  const radio = (agent) => page.locator(`.dock input[value="${agent}"]`);
  const choose = (agent) => page.locator(`.dock label:has([value="${agent}"])`).click();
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
  // The one that has the chat already is a choice too: the turn goes to it, and no hand comes
  // after that to pick another.
  const [first, ...others] = NEXT;
  await choose(first);
  await page.locator(".handoff-chat .app-asked[data-in]").waitFor();
  await shows(first);
  for (const agent of others) {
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

/* ------------------------------------------------------------- the scenes that stand by themselves */

/** What privacy shows, side by side, and what is there only at each one's end. */
const TRUST = [
  ["#trust .scene.keys", ".night-sheet > :last-child[data-kept]"],
  ["#trust .scene.gate", '.gate-over > .belt[data-at="2"]'],
  ["#trust .scene.relay", '.relay-between .belt[data-at="4"]'],
];
const replayOf = (scene) => `${scene} + .replay`;

/**
 * The app's window in the opening plays its task once, from the question to the answer, and then
 * offers to begin again; a key that takes it up keeps its place.
 */
export async function windowPlays(page) {
  await toTop(page);
  const beat = () =>
    page.evaluate(() => Number(document.querySelector(".hero .app[data-started]")?.dataset.beat));
  await eventually(page, async () => (await beat()) >= 1, "the opening's window begins");
  await page.locator(".app-stage > .replay[data-on]").waitFor({ timeout: 3 * PATIENT });
  const end = await beat();
  assert.ok(await page.locator(".app-chat[data-open] .app-when").isVisible(), "a chat is open");
  const replay = page.locator(".app-stage > .replay");
  await replay.press("Enter");
  await eventually(page, async () => (await beat()) < end, "it begins again");
  await page.waitForTimeout(REST);
  assert.ok(await replay.evaluate((el) => document.activeElement === el), "the keyboard stays");
  await replay.evaluate((el) => el.blur());
}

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

/* ----------------------------------------------------------------------------- the library */

/**
 * The library's twelve drawings play once, one after another, when the reader comes to them, then
 * under a hand, and when a link leads to one. Each ends on the picture it began with.
 */
export async function libraryPlays(page, base) {
  const drawn = (index) =>
    page
      .locator(".library li > svg")
      .nth(index)
      .evaluate((art) =>
        [...art.querySelectorAll("*")]
          .map((one) => {
            const { transform, translate, scale, rotate, opacity } = getComputedStyle(one);
            return [transform, translate, scale, rotate, opacity].join(" ");
          })
          .join("|"),
      );
  const before = await drawn(0);
  /** Which drawings begin until so many have ended. The page keeps it: a busy machine looks too late. */
  const playing = (count) =>
    page.evaluate(
      ([count, within]) =>
        new Promise((done) => {
          const all = [...document.querySelectorAll(".library li")];
          const [began, ended] = [[], []];
          const watch = new MutationObserver((changes) => {
            for (const { target } of changes)
              (target.hasAttribute("data-plays") ? began : ended).push(all.indexOf(target));
            if (ended.length >= count) end();
          });
          const rest = setTimeout(() => end(), within);
          const end = () => {
            watch.disconnect();
            clearTimeout(rest);
            done({ began, ended: ended.length });
          };
          for (const one of all) watch.observe(one, { attributeFilter: ["data-plays"] });
        }),
      [count, 2 * PATIENT],
    );
  const turns = playing(12);
  await page.mouse.move(0, 0);
  await bring(page, ".library ul");
  const twelve = Array.from({ length: 12 }, (_, index) => index);
  assert.deepEqual(await turns, { began: twelve, ended: 12 }, "each plays once, in its turn");
  assert.equal(await drawn(0), before, "it ends on the picture it began with");
  const hand = playing(1);
  await page.locator(".library li").nth(5).hover();
  assert.deepEqual(await hand, { began: [5], ended: 1 }, "it plays under a hand, that one alone");
  await page.mouse.move(0, 0);
  const games = await page
    .locator("#games")
    .evaluate((one) => [...document.querySelectorAll(".library li")].indexOf(one));
  const linked = playing(1);
  await page.goto(`${base}/#games`);
  assert.deepEqual(await linked, { began: [games], ended: 1 }, "it plays when a link leads to it");
  const { top, bottom } = await page
    .locator("#games")
    .evaluate((one) => one.getBoundingClientRect().toJSON());
  const { height } = page.viewportSize();
  assert.ok(top >= 64 && bottom <= height, `the link brings it into view: ${top} to ${bottom}`);
}

/** Where motion is not welcome a hand on an entry starts nothing. */
export async function libraryRests(page) {
  await bring(page, ".library ul");
  await page.locator(".library li").nth(5).hover();
  assert.equal(await page.locator(".library li[data-plays]").count(), 0, "no drawing plays");
  assert.equal(
    await page.evaluate(
      () => document.querySelector(".library").getAnimations({ subtree: true }).length,
    ),
    0,
    "nothing in the library moves",
  );
  await page.mouse.move(0, 0);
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
const ASKS = /^A chat waits for you to allow a command\.$/;
const ANSWERS = /^The small window holds up\. .+ Both sidebar tests pass\.$/;
const holdsKeyboard = (page, button, what) =>
  eventually(page, () => button.evaluate((el) => document.activeElement === el), what);

/**
 * The request on the phone is a real one: whoever presses Allow once has the work go on, may be
 * asked again, and from then on the part waits for them. The keyboard goes along.
 */
export async function answerGiven(page) {
  await titleOf(page, "remote", "answer").click();
  await bring(page, ".handset");
  await again(page).waitFor({ timeout: 2 * PATIENT });
  await shows(page, true);
  await again(page).press("Enter");
  await shows(page, false);
  await holdsKeyboard(page, allow(page), "the keyboard is on the question");
  await page.waitForTimeout(2600);
  await shows(page, false);
  await heard(page, ASKS);
  await allow(page).press("Enter");
  await shows(page, true);
  await heard(page, ANSWERS);
  await holdsKeyboard(page, again(page), "the keyboard goes on to Ask again");
  assert.ok(await radioOf(page, "remote", "answer").isChecked(), "the part stays with it");
}

/** Where motion is not welcome nobody answers by themselves, and a press answers at once. */
export async function answerWaits(page) {
  await bring(page, ".handset");
  await page.waitForTimeout(REST);
  await shows(page, false);
  await heard(page, ASKS);
  await allow(page).press("Enter");
  await shows(page, true);
  await heard(page, ANSWERS);
  await again(page).click();
  await shows(page, false);
}
