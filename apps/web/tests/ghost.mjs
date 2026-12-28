// The ghost, on the home page and on the others: the one that goes along with the reader, those with
// a place of their own, and the crowd at the end. Checked in a page that browser.mjs has opened.
import assert from "node:assert/strict";
import { bring, changes, eventually, hide, PATIENT, REST, redrawn, toTop, until } from "./page.mjs";

/** The parts of the home page, in their order. Each has one place for a ghost. */
export const PARTS = [
  "#top",
  "#agents",
  "#handoff",
  "#factory",
  "#remote",
  ".statement",
  ".film",
  ".library",
  "#trust",
  "#faq",
  "#download",
];
const PLACES = PARTS.map((part) => `${part} [data-perch]`);
/** The first and the last have a life of their own: the opening's ghost, and the close's crowd. */
export const HERO = "#top [data-perch]";
const CROWD = "#download [data-perch]";
const LIVING = ".thread-ghost";

/** How many ghosts there are to be seen in this place. */
const seenIn = (page, place) =>
  page
    .locator(`${place} .g-ghost`)
    .evaluateAll(
      (ghosts) =>
        ghosts.filter(
          (ghost) =>
            ghost.getBoundingClientRect().width > 0 &&
            getComputedStyle(ghost).visibility === "visible" &&
            !ghost.querySelector(".g-ghost-body").hasAttribute("hidden"),
        ).length,
    );
/** One place in every part, and none beside them. */
async function placed(page) {
  for (const place of PLACES) assert.equal(await page.locator(place).count(), 1, place);
  assert.equal(await page.locator("[data-perch]").count(), PLACES.length, "a ghost for every part");
}

/**
 * The ghost has popped up in this part. The one that goes along stands on the part's perch, as large
 * as the perch is. Where the part has ghosts of its own, one of them is in the window.
 */
export const ghostComes = (page, place) =>
  until(
    page,
    ([place, living]) => {
      const perch = document.querySelector(place);
      const there = (ghost) =>
        !ghost.querySelector(".g-ghost-body").hasAttribute("hidden") &&
        getComputedStyle(ghost).visibility === "visible";
      if (perch.hasAttribute("data-own"))
        return [...perch.querySelectorAll(".g-ghost")].filter(there).some((ghost) => {
          const { left, right, top, bottom } = ghost.getBoundingClientRect();
          return bottom > 0 && top < window.innerHeight && right > 0 && left < window.innerWidth;
        });
      const ghost = document.querySelector(living);
      if (!there(ghost.firstElementChild)) return false;
      const box = perch.getBoundingClientRect();
      const { left, right, top, bottom, width } = ghost.getBoundingClientRect();
      return (
        Math.abs(left + right - box.left - box.right) < 6 &&
        Math.abs(top + bottom - box.top - box.bottom) < 6 &&
        Math.abs(width - box.width) < 4
      );
    },
    [place, LIVING],
    `the ghost comes to ${place}`,
  );

/**
 * One ghost goes along with the reader: it twirls out of the part they leave and pops up in the one
 * they come to, and goes on living there. The ghosts printed on the perches have stepped back for
 * it, so there are never two in the window; only the crowd at the end is more than one.
 */
export async function ghostFollows(page) {
  await page.locator("main[data-thread]").waitFor();
  await placed(page);
  await page.evaluate(() => {
    const ghosts = [
      ...document.querySelectorAll(".perch:not(.crowd) .g-ghost, .thread-ghost .g-ghost"),
    ].map((ghost) => [ghost, ghost.querySelector(".g-ghost-body")]);
    window.most = [];
    const count = () => {
      const here = ghosts.filter(([ghost, body]) => {
        if (body.hasAttribute("hidden") || getComputedStyle(ghost).visibility !== "visible")
          return false;
        const { top, bottom } = ghost.getBoundingClientRect();
        return bottom > 0 && top < window.innerHeight;
      });
      if (here.length > window.most.length)
        window.most = here.map(([ghost]) => ghost.parentElement.className);
      window.counting = requestAnimationFrame(count);
    };
    count();
  });
  for (const place of PLACES) {
    await bring(page, place);
    await ghostComes(page, place);
  }
  // Back up the page, to one it only passes through: there it goes on living.
  await bring(page, PLACES[1]);
  await ghostComes(page, PLACES[1]);
  assert.ok(await redrawn(page, `${LIVING} path`, PATIENT), "it goes on living on its perch");
  const most = await page.evaluate(() => {
    cancelAnimationFrame(window.counting);
    return window.most;
  });
  assert.equal(most.length, 1, `there are never two of it in the window: ${most.join(" and ")}`);
}

/**
 * On a narrow page the phone stands under its words. Once the answer on it went well its ghost comes
 * out from behind it and turns round twice, and in no frame of that does it reach the words.
 */
export async function twirlsUnderWords(page) {
  await bring(page, ".away-phone");
  await page.evaluate(() => {
    const perch = document.querySelector(".away-ghost");
    const body = perch.querySelector(".g-ghost-body");
    const words = document.querySelector(".away-line");
    window.hop = { air: null, over: false };
    const follow = () => {
      const { pose } = perch.dataset;
      const out = pose === "out" || window.hop.air !== null;
      if (out) {
        const air = body.getBoundingClientRect().top - words.getBoundingClientRect().bottom;
        window.hop.air = Math.min(window.hop.air ?? air, air);
      }
      window.hop.over = out && pose === "up";
      if (!window.hop.over) requestAnimationFrame(follow);
    };
    follow();
  });
  // The scene plays by itself, up to the answer.
  await until(page, () => window.hop.over, null, "the phone's ghost twirls", 4 * PATIENT);
  const { air } = await page.evaluate(() => window.hop);
  assert.ok(air > 0, `the phone's ghost twirls ${Math.round(-air)}px into the words over it`);
}

/**
 * The opening's ghost lives behind the app's window. At each of its places along the window's edge
 * all of it is behind the window until it comes up, clear of the round corners.
 */
async function hidesBehind(page) {
  await toTop(page);
  const seen = await page.evaluate(() => {
    const perch = document.querySelector(".hero-ghost");
    const ghost = perch.querySelector(".g-ghost");
    const app = document.querySelector(".hero .app");
    const { left, right, top } = app.getBoundingClientRect();
    const { at, pose } = perch.dataset;
    // What stands in front of it is asked as a press is, which a ghost otherwise never takes.
    ghost.style.pointerEvents = "auto";
    const seen = ["home", "west", "mid"].flatMap((place) => {
      Object.assign(perch.dataset, { at: place, pose: "down" });
      const box = ghost.getBoundingClientRect();
      const middle = [(box.left + box.right) / 2, (box.top + box.bottom) / 2];
      const behind =
        box.top >= top &&
        box.left > left + 16 &&
        box.right < right - 16 &&
        app.contains(document.elementFromPoint(...middle));
      Object.assign(perch.dataset, { pose: "up" });
      return behind && ghost.getBoundingClientRect().top < top ? [] : [place];
    });
    Object.assign(perch.dataset, { at, pose });
    ghost.style.removeProperty("pointer-events");
    return seen;
  });
  assert.deepEqual(seen, [], "the opening's ghost comes up from behind the app's window");
}

/** Where motion is not welcome a ghost stands in every part, whole, still, as the HTML has it. */
export async function ghostsRest(page, html) {
  await eventually(
    page,
    async () => (await page.locator("main[data-thread]").count()) === 0,
    "no ghost goes along",
  );
  await placed(page);
  await hidesBehind(page);
  assert.equal(await seenIn(page, LIVING), 0, "the one that goes along is nowhere");
  for (const place of PLACES) {
    const here = place === CROWD ? await crowdStands(page, html) : 1;
    assert.equal(await seenIn(page, place), here, `a ghost at ${place}`);
    // One that was alive a moment ago is told to stand still at the page's next frame.
    await eventually(
      page,
      async () =>
        (
          await page
            .locator(`${place} .g-ghost-body`)
            .evaluateAll((bodies) => bodies.map((body) => body.getAttribute("d")))
        ).every((drawn) => drawn.length > 200 && html.includes(drawn)),
      `${place} is the ghost in the HTML`,
    );
  }
  assert.equal(await redrawn(page, ".g-ghost path", REST), false, "every ghost stands still");
}

/**
 * The opening's ghost comes and goes by itself: up from behind the window at one place, gone, and
 * back at another. It is held while the reader is elsewhere, and in a hidden tab.
 */
export async function heroVisits(page) {
  await toTop(page);
  const visits = page.evaluate(
    (within) =>
      new Promise((done) => {
        const node = document.querySelector(".hero-ghost");
        const said = [];
        const watch = new MutationObserver(() => {
          const now = `${node.dataset.at} ${node.dataset.pose}`;
          if (said.at(-1) !== now) said.push(now);
          if (new Set(said.map((one) => one.split(" ")[0])).size > 2) end();
        });
        const rest = setTimeout(() => end(), within);
        const end = () => {
          watch.disconnect();
          clearTimeout(rest);
          done(said);
        };
        watch.observe(node, { attributeFilter: ["data-at", "data-pose"] });
      }),
    4 * PATIENT,
  );
  const said = await visits;
  const places = new Set(said.map((one) => one.split(" ")[0]));
  assert.ok(places.size > 2, `the opening's ghost turns up at one place after another: ${said}`);
  assert.ok(
    said.some((one) => one.endsWith(" down")) && said.some((one) => /(?:up|out)$/.test(one)),
    `it comes up from behind the window: ${said}`,
  );
  const stirs = () =>
    changes(page, ".hero-ghost, .hero-ghost *", ["data-at", "data-pose", "d"], 2 * REST);
  await hide(page, true);
  await eventually(page, async () => !(await stirs()), "a hidden page holds it");
  await hide(page, false);
  assert.ok(await stirs(), "it goes on once the page is back");
  await bring(page, "#faq");
  await eventually(page, async () => !(await stirs()), "it is held while nobody sees it");
  await toTop(page);
}

/* -------------------------------------------------------------------------------- the crowd */

/** How each of the crowd's ghosts stands that a window this wide has room for. */
const poses = (page) =>
  page
    .locator(".crowd-spot")
    .evaluateAll((spots) =>
      spots.filter((spot) => spot.offsetWidth).map((spot) => spot.dataset.pose),
    );
const all = (page, how, what) =>
  eventually(page, async () => (await poses(page)).every((pose) => how.includes(pose)), what);
/** Whether any of them does anything for a while. */
const crowdStirs = (page) =>
  changes(page, ".crowd-spot, .crowd-spot *", ["d", "data-pose", "hidden"], 2 * REST);

/** Where motion is not welcome they stand as they are in print. Answers how many there are. */
async function crowdStands(page, html) {
  const printed = [...html.matchAll(/<span class="crowd-spot" data-pose="(\w+)"/g)].map(
    ([, pose]) => pose,
  );
  assert.ok(printed.length >= 5 && !printed.includes("down"), `a crowd in print: ${printed}`);
  const spots = page.locator(".crowd-spot");
  assert.deepEqual(
    await spots.evaluateAll((all) => all.map((spot) => spot.dataset.pose)),
    printed,
    "the crowd stands as it is in print",
  );
  const here = (await poses(page)).length;
  assert.ok(here >= 5, "there are five of them in the narrowest window");
  return here;
}

/**
 * The crowd comes up out of the blue once the reader is there, each with a life of its own. A hand
 * on the button has them all up on their toes; pressing it sends them off, and they are back. Out of
 * the window, and in a hidden tab, not one of them does anything.
 */
export async function crowdLives(page) {
  const button = page.locator(".close-actions .btn-primary");
  const goOn = () => changes(page, ".crowd-spot", ["data-pose"], PATIENT);
  await toTop(page);
  await all(page, ["down"], "nobody stands there before the reader comes");
  await bring(page, ".close-actions");
  await all(page, ["peek", "up", "tall", "out"], "the crowd comes up");
  assert.equal(await seenIn(page, LIVING), 0, "the page's one ghost leaves the reader to them");
  assert.ok(await goOn(), "they go on by themselves");
  await button.hover();
  await all(page, ["tall"], "a hand on the button has them all up");
  assert.equal(
    await changes(page, ".crowd-spot", ["data-pose"], REST),
    false,
    "they stay up while the hand is there",
  );
  await page.mouse.move(0, 0);
  await all(page, ["down", "peek", "up", "out"], "they go back to their places");
  await button.evaluate((link) =>
    link.addEventListener("click", (event) => event.preventDefault(), { once: true }),
  );
  await button.press("Enter");
  await eventually(page, async () => (await seenIn(page, CROWD)) === 0, "off they go");
  await button.evaluate((link) => link.blur());
  await eventually(
    page,
    async () => (await seenIn(page, CROWD)) === (await poses(page)).length,
    "a reader who is still there gets them back",
  );
  await all(page, ["peek", "up", "tall", "out"], "they are up again");
  await hide(page, true);
  await eventually(page, async () => !(await crowdStirs(page)), "a hidden page holds them");
  await hide(page, false);
  assert.ok(await goOn(), "they go on once it is back");
  await toTop(page);
  await all(page, ["down"], "they are gone when the reader is");
  await eventually(
    page,
    async () => !(await crowdStirs(page)),
    "out of the window nothing goes on",
  );
}

/* --------------------------------------------------------------------------- where it stands */

/**
 * Nothing stands over a part's heading: the ghost's place is beside it, or over it. Every place in the
 * window counts, whether the ghost is at it yet or not. The living one counts while it is drawn: once
 * it has vanished, its box stays behind where nobody sees anything.
 */
export async function headingClear(page, heading) {
  await bring(page, heading);
  const covered = await page.evaluate(async (heading) => {
    const title = document.querySelector(heading);
    const places = [...document.querySelectorAll(".perch")].filter((place) => place.offsetWidth);
    // The heading rises as the reader comes to it, and the film's window grows under its place.
    const arrives = title.closest("[data-reveal]");
    const late = performance.now() + 4000;
    for (let last, still = 0; still < 3 && performance.now() < late; ) {
      await new Promise(requestAnimationFrame);
      const now = [title, ...places]
        .map((el) => el.getBoundingClientRect())
        .filter(({ top, bottom }) => bottom > 0 && top < window.innerHeight)
        .map(({ left, top, width }) => [left, top, width].map(Math.round))
        .join();
      const come = !arrives || arrives.hasAttribute("data-revealed");
      still = come && now === last ? still + 1 : 0;
      last = now;
    }
    const { left, top, width, height } = title.getBoundingClientRect();
    const nameOf = (el) =>
      el ? `${el.tagName.toLowerCase()}.${el.classList[0] ?? ""}` : "nothing";
    const edges = ({ left, top, right, bottom }) =>
      [left, top, right, bottom].map(Math.round).join(" ");
    const upon = Array.from({ length: 24 }, (_, i) =>
      document.elementFromPoint(
        left + (((i % 8) + 0.5) / 8) * width,
        top + ((i >> 3) / 3 + 1 / 6) * height,
      ),
    ).filter((el) => !title.contains(el));
    // The lines of its words: a heading's box runs on to the end of its column.
    const lines = [];
    const words = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
    while (words.nextNode()) {
      const range = document.createRange();
      range.selectNodeContents(words.currentNode);
      lines.push(...range.getClientRects());
    }
    const met = [];
    const living = document.querySelector(".thread-ghost");
    const drawn = !living.querySelector(".g-ghost-body").hasAttribute("hidden");
    for (const ghost of drawn ? [...places, living] : places) {
      const box = ghost.getBoundingClientRect();
      const line = lines.find(
        (line) =>
          Math.min(box.width, line.width) > 0 &&
          box.right > line.left + 1 &&
          box.left < line.right - 1 &&
          box.bottom > line.top + 1 &&
          box.top < line.bottom - 1,
      );
      if (line) met.push(`${ghost.className} at ${edges(box)} over words at ${edges(line)}`);
    }
    return [...new Set(upon.map(nameOf)), ...met];
  }, heading);
  assert.deepEqual(covered, [], `${heading} is covered`);
}

/* ---------------------------------------------------------------------------- at a question */

/** Where the questions' ghost is: beside their title, or at the answer that was asked for. */
const reads = (page) =>
  page.evaluate(() => {
    const here = (ghost) =>
      Boolean(ghost) &&
      ghost.getBoundingClientRect().width > 0 &&
      !ghost.querySelector(".g-ghost-body").hasAttribute("hidden");
    return [
      ...(here(document.querySelector(".faq-ghost .g-ghost")) ? ["title"] : []),
      ...[...document.querySelectorAll(".faq-item")].flatMap((item, index) =>
        item.open && here(item.querySelector(".faq-reader .g-ghost")) ? [index] : [],
      ),
    ];
  });

/**
 * The ghost beside the questions' title goes to the answer that somebody asks for and reads it
 * there, goes on to the next one, and is back at the title once the last is folded. There is one of
 * it all the while.
 */
export async function questionsRead(page) {
  await bring(page, "#faq");
  const at = async (place, what) =>
    eventually(page, async () => (await reads(page)).join() === String(place), what);
  const press = (index) => page.locator(".faq-item summary").nth(index).click();
  await at("title", "it stands beside the title");
  await press(2);
  await at(2, "it goes to the answer that was asked for");
  await press(4);
  await at(4, "and to the next one");
  await press(2);
  await at(2, "and back to one it has been to");
  await press(2);
  await at("title", "it goes back once nothing is asked");
  const { ghost, line } = await page.evaluate(async () => {
    const item = document.querySelectorAll(".faq-item")[6];
    item.querySelector("summary").click();
    await new Promise((done) => setTimeout(done, 1500));
    const box = (what) => item.querySelector(what).getBoundingClientRect();
    return { ghost: box(".faq-reader").toJSON(), line: box(".faq-answer > p").toJSON() };
  });
  assert.ok(
    ghost.left >= line.right || ghost.right <= line.left || ghost.top >= line.bottom,
    `it stands beside the answer, not over it: ${JSON.stringify({ ghost, line })}`,
  );
}
