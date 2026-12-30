// The complete directory on the homepage, its legacy route and the shared tour.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { directoryId, GROUPS } from "../app/feature-catalog.ts";
import { FEATURE_NAMES } from "../app/feature-names.ts";
import { CHAPTERS } from "../app/home/film-story.ts";
import {
  bring,
  decoded,
  eventually,
  hide,
  jumps,
  PATIENT,
  reached,
  settled,
  toTop,
  until,
} from "./page.mjs";

const entries = GROUPS.flatMap((group) => group.entries);

/** Search uses the same titles, descriptions and groups. A link restores every entry before jumping. */
async function featureSearch(page, index) {
  const field = index.getByRole("searchbox", { name: "Search features" });
  if (!(await page.locator("html[data-ready]").count())) {
    assert.equal(await field.count(), 0, "no inactive search without scripts");
    return;
  }
  const directory = index.locator("#sections");
  const status = index.getByRole("status");
  const visible = directory.locator(".page-row:visible");
  const projects = GROUPS.find(({ id }) => id === "projects");
  await field.fill("  PrOjEcTs  ");
  assert.equal(
    await directory.locator("#projects .page-row:visible").count(),
    projects.entries.length,
  );
  assert.equal(await status.textContent(), `${await visible.count()} features found`);
  await field.fill("project   MEMORY");
  assert.ok(await directory.locator("#memory p").isVisible());
  assert.equal(await directory.locator("#memory strong").textContent(), FEATURE_NAMES.memory);
  assert.equal(await directory.locator("#tasks:visible").count(), 0);
  const ids = await index.locator("[id]").evaluateAll((list) => list.map(({ id }) => id));
  assert.equal(new Set(ids).size, ids.length, "a matching feature has one target");
  await field.press("Escape");
  assert.equal(await field.inputValue(), "");
  assert.equal(await directory.locator(".page-row").count(), entries.length);

  const memory = projects.entries.find(({ id }) => id === "memory");
  await field.fill(memory.copy);
  assert.equal(await status.textContent(), "1 feature found");
  assert.equal(await visible.getAttribute("id"), memory.id);
  await field.fill("no-result-849632");
  assert.equal(await visible.count(), 0);
  assert.match(await status.textContent(), /No features found/);
  await index.getByRole("button", { name: "Clear search" }).click();
  assert.equal(await field.inputValue(), "");
  assert.ok(await field.evaluate((input) => input === document.activeElement));
  assert.equal(await directory.locator("details").count(), GROUPS.length);

  await field.fill("memory");
  await index.getByRole("link", { name: "Browse by category" }).press("Enter");
  // The page glides there. What is pressed on the way is let go of on something else.
  await featureLanded(page, "sections");
  assert.equal(await field.inputValue(), "");
  assert.equal(await directory.locator(".page-row").count(), entries.length);
}

/** Native disclosures and fragments make the entire directory accessible before hydration. */
export async function featureIndex(page) {
  const index = page.locator("#features");
  const cards = index.locator(".feature-panel");
  assert.deepEqual(
    await cards.evaluateAll((cards) =>
      cards.map((card) => [card.pathname, card.hash, card.querySelector("h3").textContent.trim()]),
    ),
    ["worktrees", "memory", "tasks"].map((id) => ["/", `#${id}`, FEATURE_NAMES[id]]),
  );
  assert.equal(
    await index.getByRole("link", { name: "Browse by category" }).getAttribute("href"),
    "/#sections",
  );
  const groups = index.locator("#sections details.feature-group");
  assert.deepEqual(
    await groups.locator(".page-rows").evaluateAll((lists) => lists.map(({ id }) => id)),
    [
      "feature-agents",
      "projects",
      "automation",
      "tools",
      "review",
      "feature-remote",
      "preferences",
    ],
  );
  await readRows(groups, directoryId);
  await featureSearch(page, index);
  const ids = await page.locator("[id]").evaluateAll((elements) => elements.map(({ id }) => id));
  assert.equal(new Set(ids).size, ids.length, "every fragment has one destination");
  for (const id of ["agents", "remote", "pairing", "feature-pairing"])
    assert.ok(ids.includes(id), `#${id} still has a destination`);
  const active = index.locator(".feature-group[open]");
  const directory = index.locator(".feature-directory");
  const folded = await directory.evaluate((element) => element.offsetHeight);
  await groups.first().locator("summary").click();
  await groups.first().locator(".page-row").first().waitFor({ state: "visible" });
  await reached(groups.first().locator(".feature-next"));
  await page.keyboard.press("Enter");
  await page.waitForURL("**/#projects");
  await active.locator("#projects").waitFor({ state: "visible" });
  assert.equal(await active.count(), 1);
  const field = index.getByRole("searchbox");
  if (await field.count()) {
    await field.fill("memory");
    assert.equal(await directory.locator("#tasks").count(), 0);
  }
  await cards.last().press("Enter");
  await featureLanded(page, "tasks");
  assert.equal(await groups.locator(".page-row").count(), entries.length);
  assert.equal(await active.count(), 1);
  await active.locator("summary").press("Enter");
  await until(
    page,
    (height) => document.querySelector(".feature-directory").offsetHeight === height,
    folded,
    "the feature directory returns to its folded height",
  );
  assert.equal(await active.count(), 0);
  assert.equal(await page.locator("#tour .film").count(), 1, "the tour is part of the home page");
}

export async function featureLanded(page, id) {
  await until(
    page,
    (id) => {
      const target = document.getElementById(id);
      if (!target) return false;
      const bounds = target.getBoundingClientRect();
      // On a tall screen the row can already be visible when the URL changes. Wait for the
      // router's fragment scroll before closing it or the pending navigation will reopen it.
      const landing =
        Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) +
        Number.parseFloat(getComputedStyle(target).scrollMarginTop);
      return (
        location.hash === `#${id}` &&
        target.closest("details")?.open !== false &&
        bounds.height > 0 &&
        Math.abs(bounds.top - landing) < 2 &&
        bounds.top >= document.querySelector(".site-nav").getBoundingClientRect().bottom - 1 &&
        bounds.bottom <= innerHeight
      );
    },
    id,
    `the directory opens and scrolls to #${id}`,
  );
  await settled(page);
}

async function readRows(groups, target = (id) => id) {
  const rows = await groups
    .locator(".page-row")
    .evaluateAll((list) =>
      list.map((item) => [
        item.id,
        item.querySelector("strong").textContent,
        item.querySelector("p").textContent.trim(),
      ]),
    );
  const titles = new Map(rows.map(([id, title]) => [id, title]));
  assert.deepEqual(
    rows,
    entries.map(({ id, title, copy }) => [target(id), title, copy]),
  );
  assert.equal(titles.size, rows.length, "each row has a distinct target");
  assert.ok(
    rows.every(([id, title, copy]) => id && title && copy),
    "every tool has a description",
  );
  for (const [id, label] of Object.entries(FEATURE_NAMES)) {
    assert.equal(titles.get(id), label, `the original bookmark for ${label} leads to its row`);
  }
}

/** The rail on a wide screen and the fold on a phone reach the same groups. */
export async function featureGroups(page) {
  const groups = page.locator("#sections .page-part");
  const ids = ["agents", "projects", "automation", "tools", "review", "remote", "preferences"];
  assert.deepEqual(
    await groups.locator("h2").evaluateAll((headings) => headings.map(({ id }) => id)),
    ids,
  );
  await readRows(groups);
  assert.equal(await page.locator("#tour .film").count(), 1, "the tour has its own anchor");
  const menu = page.locator("#sections .index-menu");
  if ((await menu.isVisible()) && !(await menu.evaluate(({ open }) => open))) {
    await menu.locator("summary").click();
  }
  const nav = page.getByRole("navigation", { name: "Feature groups" });
  await nav.waitFor({ state: "visible" });
  assert.deepEqual(
    await nav.locator("a").evaluateAll((links) => links.map(({ hash }) => hash)),
    ids.map((id) => `#${id}`),
  );
  await reached(nav.locator('a[href$="#review"]'));
  await page.keyboard.press("Enter");
  await until(
    page,
    () => {
      const heading = document.getElementById("review").getBoundingClientRect();
      return (
        location.hash === "#review" &&
        heading.top >= document.querySelector(".site-nav").getBoundingClientRect().bottom - 1 &&
        heading.bottom <= innerHeight
      );
    },
    null,
    "the review heading is in view below the bar",
  );
}

const NAMES = CHAPTERS.map(({ name }) => name);
const chapterOf = (name) => CHAPTERS.find((chapter) => chapter.name === name);
const long = (name) => chapterOf(name).moments.reduce((sum, { ms }) => sum + ms, 0);

const group = (page) => page.getByRole("radiogroup", { name: "Explore the workspace" });
const radio = (page, name) => group(page).locator(`input[value="${name}"]`);
const label = (page, name) => group(page).locator(`label:has([value="${name}"])`);
const pause = (page) => page.getByRole("button", { name: "Pause the film" });
const play = (page) => page.getByRole("button", { name: "Play the film" });

/** The chapter and its moment that are on. */
const at = (page) =>
  page
    .locator(".film-frame")
    .evaluate(({ dataset }) => ({ chapter: dataset.chapter, moment: Number(dataset.moment) }));

/** The notes that can be read, by their ids. */
const told = (page) =>
  page
    .locator(".film-note")
    .evaluateAll((notes) =>
      notes.filter((note) => getComputedStyle(note).visibility === "visible").map(({ id }) => id),
    );

/** A chapter's picture stands there alone, over all of the frame, and its words under its name. */
async function stands(page, name) {
  assert.ok(await radio(page, name).isChecked(), name);
  await bring(page, ".film-frame");
  assert.deepEqual(
    await page
      .locator(".film-still")
      .evaluateAll((all) =>
        all
          .filter((one) => getComputedStyle(one).display !== "none")
          .map((one) => one.dataset.still),
      ),
    [name],
    "the one picture that is there",
  );
  const still = page.locator(`.film-still[data-still="${name}"]`);
  await decoded(still);
  await until(
    page,
    (id) => getComputedStyle(document.getElementById(id)).visibility === "visible",
    `about-${name}`,
    `the words about ${name}`,
  );
  assert.deepEqual(await told(page), [`about-${name}`]);
  // The file the browser took, at its own size: one chosen by its width tells the page another.
  const file = await still.evaluateHandle((photo) =>
    Object.assign(new Image(), { src: photo.currentSrc }),
  );
  await until(page, (one) => one.complete && one.naturalWidth > 0, file, "the file loads");
  assert.deepEqual(
    await still.evaluate((photo, file) => {
      const frame = photo.closest(".film-frame").getBoundingClientRect();
      const box = photo.getBoundingClientRect();
      const names = document.querySelector(".film-names").getBoundingClientRect();
      const note = document.getElementById(`about-${photo.dataset.still}`).getBoundingClientRect();
      const places = [0.06, 0.5, 0.94].flatMap((x) => [0.06, 0.5, 0.94].map((y) => [x, y]));
      return {
        // Upright, on a phone, it is a window that stands upright itself.
        covers:
          box.left <= frame.left + 1 &&
          box.top <= frame.top + 1 &&
          box.right >= frame.right - 1 &&
          box.bottom >= frame.bottom - 1,
        whole: Math.abs(box.width - frame.width) < 1 && Math.abs(box.height - frame.height) < 2,
        sharp: file.naturalWidth >= Math.floor(box.width * devicePixelRatio),
        told: photo.alt.length > 60,
        covered: places.filter(
          ([x, y]) =>
            document.elementFromPoint(
              frame.left + frame.width * x,
              frame.top + frame.height * y,
            ) !== photo,
        ),
        // The names stand under the window, or beside it where the page is low.
        words: note.top >= names.bottom && (names.top >= frame.bottom || names.right <= frame.left),
      };
    }, file),
    { covers: true, whole: true, sharp: true, told: true, covered: [], words: true },
    `${name} stands there`,
  );
}

/**
 * Where motion is not welcome, and without scripts, the film is the picture each chapter ends on,
 * chosen by its name, and there is nothing to play or to pause.
 */
export async function filmStands(page) {
  await bring(page, ".film-frame");
  assert.equal(await group(page).getByRole("radio").count(), NAMES.length);
  assert.equal(await page.locator(".film-fit, .film .playback").count(), 0, "nothing plays");
  for (const name of NAMES) {
    await label(page, name).click();
    await stands(page, name);
  }
  await radio(page, NAMES.at(-1)).press("ArrowUp");
  await stands(page, NAMES.at(-2));
  await radio(page, NAMES.at(-2)).press("ArrowRight");
  await stands(page, NAMES.at(-1));
}

/**
 * Waits for what the film shows on its way. The page itself looks, twenty times a second: the film goes
 * on by itself, and a chapter of six seconds can be over before a slow machine has asked twice. It looks
 * by the clock, as the film plays: one of GitHub's Macs drew no frame in ten seconds of it.
 */
const passes = (page, ask, argument, what, patient = PATIENT) =>
  page
    .waitForFunction(ask, argument, { polling: 50, timeout: patient })
    .catch(({ message }) => assert.fail(`${what}: ${message}`));

/** A chapter is on: its name is chosen, its pictures are in and drawn, and its words can be read. */
const shows = (page, name) =>
  passes(
    page,
    ([name, base]) => {
      const { dataset } = document.querySelector(".film-frame");
      const take = document.querySelector('.film-take[data-state="on"]');
      if (dataset.chapter !== name || !take) return false;
      const photos = [...take.querySelectorAll('[data-from="-1"] img')];
      const words = [...document.querySelectorAll(".film-note")].filter(
        (note) => getComputedStyle(note).visibility === "visible",
      );
      return (
        photos.map((photo) => /film\/(.+)-\d\.webp$/.exec(photo.currentSrc)?.[1]).join() ===
          base.join() &&
        photos.every((photo) => photo.complete && photo.naturalWidth > 0) &&
        words.length === 1 &&
        words[0].id === `about-${name}` &&
        document.querySelector(`.film-names input[value="${name}"]`).checked
      );
    },
    [name, chapterOf(name).base],
    `${name} is on, its name chosen, its pictures in and its words under it`,
  );
/** The film has come to a chapter by itself. */
const comes = (page, name, what, patient) =>
  passes(
    page,
    (name) => document.querySelector(".film-frame").dataset.chapter === name,
    name,
    what,
    patient,
  );

/** The film goes on from the moment it is at. */
async function goesOn(page, when) {
  const { chapter, moment } = await at(page);
  await until(
    page,
    ([chapter, moment]) => {
      const now = document.querySelector(".film-frame").dataset;
      return now.chapter !== chapter || Number(now.moment) !== moment;
    },
    [chapter, moment],
    `the film goes on ${when}`,
  );
}

/** It stays at its moment for longer than that moment has, and nothing in it is still on its way. */
async function holds(page, when) {
  await page.locator(".film-frame[data-held]").waitFor();
  const held = await at(page);
  await page.waitForTimeout(chapterOf(held.chapter).moments[held.moment].ms + 400);
  assert.deepEqual(await at(page), held, `the film holds ${when}`);
  assert.deepEqual(
    await page.locator(".film").evaluate((film) =>
      film
        .getAnimations({ subtree: true })
        .filter(
          ({ playState, timeline }) => playState === "running" && timeline === document.timeline,
        )
        .map(({ animationName, transitionProperty }) => animationName ?? transitionProperty),
    ),
    [],
    `nothing in it moves ${when}`,
  );
}

/** Writes down each picture the film asks to be decoded, and what the film showed at that moment. */
const decodes = (page) =>
  page.evaluate(() => {
    window.decodes = [];
    const { decode } = HTMLImageElement.prototype;
    HTMLImageElement.prototype.decode = function () {
      const take = this.closest(".film-take");
      if (take) {
        const { chapter, moment } = document.querySelector(".film-frame").dataset;
        const shown = document.querySelectorAll(
          '.film-take:is([data-state="on"], [data-state="last"]) [data-in] img',
        );
        window.decodes.push({
          file: new URL(this.src).pathname,
          of: take.dataset.state,
          chapter,
          moment: Number(moment),
          shows: [...shown].some(({ src }) => src === this.src),
        });
      }
      return decode.call(this);
    };
  });

/**
 * A picture was decoded for the moment that was to come next, and never one that showed. Safari
 * leaves a picture out while its file is being decoded for another place: as a chapter began the
 * sidebar was missing for a tenth of a second (iPad mini, iOS 26.5; no engine here does so).
 */
async function decodesAhead(page) {
  const all = await page.evaluate(() => window.decodes);
  const next = all.filter(({ of }) => of === "next");
  assert.ok(next.length > 0, "a chapter that follows by itself has its pictures decoded before it");
  assert.deepEqual(
    all.filter(({ shows }) => shows),
    [],
    "nothing that shows is decoded once more",
  );
  assert.deepEqual(
    next.filter(({ chapter, moment }) => moment !== chapterOf(chapter).moments.length - 1),
    [],
    "a chapter that waits is decoded in the last moment before it",
  );
}

/**
 * The film plays by itself while it can be seen, one chapter after another, holds whenever it
 * cannot or is told to, and goes to the chapter whose name is pressed.
 */
export async function filmPlays(page) {
  await decodes(page);
  await jumps(page);
  await bring(page, ".film");
  await page.locator(".film-frame[data-plays]").waitFor({ timeout: 2 * PATIENT });
  await until(
    page,
    () => document.querySelectorAll(".film-still").length === 0,
    null,
    "the printed pictures have gone",
  );
  await goesOn(page, "by itself");

  // Three things hold it, and it goes on from where it was.
  await pause(page).click();
  await holds(page, "while it is paused");
  await play(page).click();
  await goesOn(page, "once it is told to");
  await toTop(page);
  await holds(page, "while it is out of sight");
  await bring(page, ".film");
  await goesOn(page, "once it is back");
  await hide(page, true);
  await holds(page, "in a hidden tab");
  await hide(page, false);
  await goesOn(page, "once the tab is looked at");

  // From the second name the keyboard goes back to the first, and the second follows that by itself;
  // whoever is on the names by keyboard goes along. The chapter that is left has only just begun: one
  // that ends in the middle of a press takes the keyboard with it, and the press lands on another name.
  const [first, second] = NAMES;
  const last = NAMES.at(-1);
  await label(page, second).click();
  await shows(page, second);
  await radio(page, second).press("ArrowLeft");
  await shows(page, first);
  await comes(page, second, `${second} follows ${first}`, long(first) + PATIENT);
  await shows(page, second);
  await passes(
    page,
    (name) => document.activeElement?.value === name,
    second,
    "the keyboard goes along to the next name",
  );
  // A chapter that is chosen plays, whatever was held before.
  await pause(page).click();
  for (const name of NAMES) {
    await label(page, name).click();
    await shows(page, name);
  }
  assert.equal(await play(page).count(), 0, "a name that is pressed plays");
  // Pressed once more, the one that is on starts again, and so does the line over it.
  const line = await label(page, last).locator(".film-line i").elementHandle();
  await label(page, last).click();
  await passes(page, (line) => !line.isConnected, line, "a name pressed once more starts again");
  await shows(page, last);
  await radio(page, last).press("ArrowLeft");
  await shows(page, NAMES.at(-2));

  // Search finds New chat, opens it, then brings up the agent chooser before the tour loops. Each is
  // there for a second or two, so one wait sees them all.
  await radio(page, NAMES.at(-2)).press("ArrowRight");
  await shows(page, last);
  await passes(
    page,
    (parts) => {
      window.seen ??= [];
      const next = parts[window.seen.length];
      const shown = `.film-take[data-state="on"] [data-in] img[src$="/film/${next}-2.webp"]`;
      if (document.querySelector(shown)) window.seen.push(next);
      return window.seen.length === parts.length;
    },
    ["palette-7", "new-chat", "still-appearance"],
    "Search finds New chat, opens it and offers the agents",
    long(last) + PATIENT,
  );
  await comes(page, first, "the day begins again", long(last) + PATIENT);
  await decodesAhead(page);
}

/**
 * On an iPhone and an iPad the window the camera moves over is made smaller and shown as much larger
 * (film.css). No engine here is one of those, so its rules are taken out of their condition: all that
 * is in the film stands where it stood, and the window is no wider than what stays in one piece.
 */
export async function filmLessens(page) {
  await jumps(page);
  await bring(page, ".film");
  await page.locator(".film-frame[data-plays]").waitFor({ timeout: 2 * PATIENT });
  await pause(page).click();
  await holds(page, "before its window is made smaller");
  const places = () =>
    page.locator('.film-take[data-state="on"] .film-part, .film-hand svg').evaluateAll((all) =>
      all.map((one) => {
        const { x, y, width, height } = one.getBoundingClientRect();
        return [x, y, width, height];
      }),
    );
  const before = await places();
  const zoom = await page.evaluate(() => {
    const rules = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .find((rule) => rule.conditionText?.includes("-webkit-touch-callout"));
    const sheet = new CSSStyleSheet();
    // At once, or the camera would glide from the one to the other.
    sheet.replaceSync(
      ["* { transition: none !important }", ...rules.cssRules]
        .map((rule) => rule.cssText ?? rule)
        .join("\n"),
    );
    document.adoptedStyleSheets = [sheet];
    return Number(getComputedStyle(document.querySelector(".film-world")).zoom);
  });
  assert.ok(zoom < 1 && zoom * 1440 <= 1280.5, `the film's window is ${zoom} of its size`);
  const after = await places();
  assert.ok(before.length > 3 && before.length === after.length, "the film has its parts");
  const off = after.flatMap((box, index) =>
    box.some((side, i) => Math.abs(side - before[index][i]) > 0.5) ? [[before[index], box]] : [],
  );
  assert.deepEqual(off, [], "all of the film stands where it did");
  await page.evaluate(() => {
    document.adoptedStyleSheets = [];
  });
  await play(page).click();
}

/** At any width the film fits in the window, with all of its chapters available under its heading. */
const FITS = {
  inside: true,
  whole: true,
  filled: true,
  small: [],
  off: [],
  broken: [],
  inTour: true,
};
export async function filmFits(page, where) {
  await bring(page, ".film");
  const stands = () =>
    page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      const frame = box(".film-frame");
      const tour = box("#tour");
      const world = document.querySelector(".film-world")?.getBoundingClientRect();
      const names = [...document.querySelectorAll(".film-names label")];
      const boxes = names.map((name) => name.getBoundingClientRect());
      // A finger needs 44 points of height; a mouse is served by a row of names closer together.
      const least = matchMedia("(pointer: coarse)").matches || innerWidth < 744 ? 44 : 32;
      return {
        inside: frame.left >= 0 && frame.right <= window.innerWidth + 0.5,
        whole: box(".film").height <= window.innerHeight - box(".site-nav").height,
        // Whatever the camera looks at, it never sees past the edge of the app's window.
        filled:
          !world ||
          (world.left <= frame.left + 1 &&
            world.top <= frame.top + 1 &&
            world.right >= frame.right - 1 &&
            world.bottom >= frame.bottom - 1),
        small: names
          .filter((_, i) => boxes[i].height < least || boxes[i].width < 24)
          .map((name) => name.textContent),
        off: names
          .filter(
            (name, i) =>
              boxes[i].left < 0 ||
              boxes[i].right > window.innerWidth + 0.5 ||
              (i > 0 &&
                boxes[i].left < boxes[i - 1].right - 0.5 &&
                boxes[i].top < boxes[i - 1].bottom - 0.5) ||
              // On a phone the names are read out and not drawn.
              (getComputedStyle(name.lastElementChild).clipPath === "none" &&
                name.lastElementChild.scrollWidth > name.lastElementChild.clientWidth),
          )
          .map((name) => name.textContent),
        // From a tablet's width on, what is said under the film stands on one line.
        broken: [...document.querySelectorAll(".film-note")]
          .filter(
            (note) =>
              innerWidth >= 744 &&
              box(".film-foot").top >= frame.bottom &&
              note.offsetHeight > 1.5 * Number.parseFloat(getComputedStyle(note).lineHeight),
          )
          .map((note) => note.textContent),
        inTour:
          box("#tour-title").bottom <= frame.top &&
          tour.left <= frame.left &&
          tour.right >= frame.right &&
          tour.bottom >= frame.bottom,
      };
    });
  // It comes up to its full size with the scroll, so a page that jumped there shows it a frame later.
  await eventually(page, async () => isDeepStrictEqual(await stands(), FITS), where).catch(
    async () => assert.deepEqual(await stands(), FITS, `the film ${where}`),
  );
}
