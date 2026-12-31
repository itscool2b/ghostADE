// The built site in owned headless browsers. Requests to anything but the local server are refused.
// Every pass in every engine, one after another; `browser.mjs webkit moving` runs one by itself, and
// `browser.mjs webkit looks` or `moves` one half, as CI does.
import assert from "node:assert/strict";
import { access, mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";
import sharp from "sharp";
import AxeBuilder from "../../desktop/scripts/audit.mjs";
import { chromium, firefox, webkit } from "../../desktop/scripts/engines.mjs";
import { directoryId, GROUPS, relatedFeature } from "../app/feature-catalog.ts";
import {
  AGENTS,
  agentsChosen,
  agentsShown,
  agentsTapped,
  agentsTurn,
  nameOf,
  roster,
} from "./agents.mjs";
import {
  featureGroups,
  featureIndex,
  featureLanded,
  filmFits,
  filmLessens,
  filmPlays,
  filmStands,
} from "./film.mjs";
import { besideCamera, misfits, POINTED, TOUCHED } from "./fits.mjs";
import { ghostComes, ghostsRest, HERO, headingClear, heroVisits, questionsRead } from "./ghost.mjs";
import {
  cardsLevel,
  closeWhole,
  facesFetched,
  fieldsBlue,
  ghostsBoxed,
  hiddenUndrawn,
  linesHold,
  neverEnlarged,
  nothingBig,
  partsFit,
  typeHolds,
} from "./look.mjs";
import {
  bring,
  changes,
  eventually,
  hide,
  listened,
  PATIENT,
  REST,
  reached,
  Silence,
  settled,
  toTop,
  until,
} from "./page.mjs";
import {
  downloadLives,
  linksMoved,
  pageStirs,
  placesTaken,
  railFollows,
  thanksGlad,
  zeroStrays,
} from "./pages.mjs";
import {
  answerGiven,
  answerWaits,
  chapterKept,
  chaptersLinked,
  chaptersStand,
  chaptersTold,
  scenesAsPrinted,
  scenesRest,
} from "./stories.mjs";

const LIGHT = "rgb(255, 255, 255)";
const DARK = "rgb(9, 9, 9)";
const pageColour = (page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

/** Each surface follows the device, including the page behind a floating browser bar. */
async function homeAppearance(page, colour) {
  assert.equal(await page.locator("html").getAttribute("data-theme"), null);
  const expected = {
    html: colour,
    body: colour,
    ".site-nav": colour,
    main: colour,
    "#subscriptions": colour,
    ".site-footer": colour,
    // The tour is cut from the light app. Its frame stays the same colour between shots.
    ".film-frame": LIGHT,
  };
  const backgrounds = await page.evaluate(
    (selectors) =>
      Object.fromEntries(
        selectors.map((s) => [s, getComputedStyle(document.querySelector(s)).backgroundColor]),
      ),
    Object.keys(expected),
  );
  assert.deepEqual(backgrounds, expected, "the home page follows the device appearance");
}

const ready = (page) =>
  page.waitForFunction(() => document.documentElement.hasAttribute("data-ready"));

/** The page's own rest: the film's bar always runs, and with scripts off nothing in it can be waited for. */
const audit = async (page, where, include) => {
  const rest = () => settled(page);
  let builder = new AxeBuilder({ page, rest }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]);
  if (include) builder = builder.include(include);
  const axe = await builder.analyze();
  assert.deepEqual(
    axe.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
    [],
    where,
  );
};

/**
 * Another size for a page that is open. Every picture has its shape from the markup, so the page
 * stands as soon as it is laid out, whatever file a picture goes on to fetch for its new size.
 */
const resize = (page, width, height = 900) => page.setViewportSize({ width, height });

const sideways = (page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

/**
 * Scrolls the whole page through the window, so every lazy picture loads and every block arrives.
 * A block arrives once enough of it is inside the window less its last 8% (enhance.tsx), so the
 * steps are half a window: at a whole one, a small block in that last strip is above the window
 * by the next step and never arrives. Each step jumps, where the page's own scrolling glides (a
 * glide cut short by the next step skips whatever a slow machine had no frame for), and is drawn
 * before the next: the observer sees only what a frame has shown it.
 */
const travel = async (page) => {
  const step = await page.evaluate(() => Math.round(window.innerHeight / 2));
  for (
    let top = 0;
    top < (await page.evaluate(() => document.documentElement.scrollHeight));
    top += step
  ) {
    await page.evaluate(
      (y) =>
        new Promise((done) => {
          window.scrollTo({ top: y, behavior: "instant" });
          requestAnimationFrame(() => requestAnimationFrame(done));
        }),
      top,
    );
    await page.waitForTimeout(60);
  }
  await page.evaluate(() =>
    window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" }),
  );
};

/** Every block that arrives has arrived. */
const arrived = (page) =>
  until(
    page,
    () =>
      [...document.querySelectorAll("[data-reveal]")].every((block) =>
        block.hasAttribute("data-revealed"),
      ),
    null,
    "every block arrives",
  ).catch(async () =>
    assert.deepEqual(
      await page.evaluate(() =>
        [...document.querySelectorAll("[data-reveal]:not([data-revealed])")].map(
          (block) =>
            `${block.tagName.toLowerCase()}.${[...block.classList].join(".")} at ${Math.round(
              block.getBoundingClientRect().top + window.scrollY,
            )}px`,
        ),
      ),
      [],
      "blocks that never arrived",
    ),
  );

/**
 * Glides to a part the way the page's own scrolling does, and says where the page came to rest:
 * where it stands once no scroll has ended for a second and a half (an arrival lasts 900ms).
 */
const glideTo = (page, selector) =>
  page.evaluate(
    (part) =>
      new Promise((done) => {
        let rest;
        const stop = () => {
          document.removeEventListener("scrollend", ended);
          done(Math.round(window.scrollY));
        };
        const ended = () => {
          clearTimeout(rest);
          rest = setTimeout(stop, 1500);
        };
        document.addEventListener("scrollend", ended);
        rest = setTimeout(stop, 10000);
        document.querySelector(part).scrollIntoView({ block: "center" });
      }),
    selector,
  );

/* ------------------------------------------------------------------------------ the opening */

/** The opening keeps its type, mark and actions in their own columns or rows. */
async function checkOpening(page) {
  await opened(page);
  const result = await page.evaluate(() => {
    const rect = (selector) => document.querySelector(selector).getBoundingClientRect();
    const title = rect(".hero-title");
    const actions = rect(".hero-actions");
    const mark = rect(".hero-ghost");
    const lines = rect(matchMedia("(min-width:860px)").matches ? ".hero-lines" : ".hero-mobile");
    const brands = rect(".hero-brands");
    const heading = document.querySelector(".hero-title");
    const wide = matchMedia("(min-width:860px)").matches;
    const landscape = matchMedia("(max-height:510px) and (min-width:540px)").matches;
    return {
      lines: Math.round(title.height / parseFloat(getComputedStyle(heading).lineHeight)),
      clear: wide
        ? title.right <= mark.left && actions.right <= mark.left && mark.right <= lines.left
        : landscape
          ? title.right <= mark.left
          : mark.bottom <= title.top && title.bottom <= lines.top && lines.bottom <= actions.top,
      centered:
        (!wide && landscape) ||
        Math.abs(mark.left + mark.width / 2 - document.documentElement.clientWidth / 2) < 2,
      row: brands.top > actions.bottom && brands.top > mark.bottom,
      links: document.querySelectorAll(".hero-agent").length,
    };
  });
  assert.deepEqual(
    result,
    { lines: 2, clear: true, centered: true, row: true, links: 6 },
    JSON.stringify(page.viewportSize()),
  );
}

/** A visible SVG can still disappear into the page when a filter changes. Check the paint. */
async function agentMarks(page, colour) {
  const links = await page.locator(".hero-agent").all();
  for (const state of ["rest", "hover", "focus"]) {
    await page.mouse.move(0, 0);
    if (state === "focus") await page.keyboard.press("Tab");
    for (const link of links) {
      if (state !== "rest") await link[state]();
      const id = await link.getAttribute("data-brand");
      const mark = await link.locator("svg").screenshot();
      const ink = await sharp(mark).removeAlpha().greyscale().raw().toBuffer();
      assert.ok(
        ink.some((pixel) => (colour === DARK ? pixel > 96 : pixel < 160)),
        `${id} has visible ink on ${colour} at ${state}`,
      );
    }
  }
}

async function agentLinks(page) {
  for (const link of await page.locator(".hero-agent").all()) {
    await toTop(page);
    const id = await link.getAttribute("data-brand");
    await link.click();
    await page.waitForURL(/#agents$/);
    await roster(page, id);
  }
}

async function checkButtonMotion(page, reduced) {
  const button = page.locator(".hero-actions .btn-primary");
  await opened(page);
  await settled(page);
  const rest = await button.boundingBox();
  // Press near the old edge. A shrinking link must still receive the pointer release.
  const x = rest.x + rest.width - 1;
  const y = rest.y + rest.height / 2;
  await page.mouse.move(x, y);
  await settled(page);
  const hover = await button.boundingBox();
  await page.mouse.down();
  await settled(page);
  const pressed = await button.boundingBox();
  assert.ok(
    await button.evaluate((el, [x, y]) => el.contains(document.elementFromPoint(x, y)), [x, y]),
  );
  await page.mouse.move(0, 0);
  await page.mouse.up();
  await eventually(
    page,
    async () => isDeepStrictEqual(await button.boundingBox(), rest),
    "a button let go is as it was",
  );
  if (reduced) {
    assert.deepEqual(hover, rest);
    assert.deepEqual(pressed, rest);
  } else {
    assert.ok(hover.y < rest.y && pressed.width < rest.width);
    const transitions = await button.evaluate((el) => getComputedStyle(el).transitionProperty);
    assert.match(transitions, /translate/);
    assert.match(transitions, /scale/);
  }
}

/** The opening has played: its words, its button and its mark have come up. */
const opened = (page) =>
  until(
    page,
    () =>
      document
        .querySelector(".hero")
        .getAnimations({ subtree: true })
        .every(
          ({ animationName, playState }) =>
            !/^(?:hero|ghost)-in$/.test(animationName ?? "") || playState === "finished",
        ),
    null,
    "the opening has played",
  );

/* ---------------------------------------------------------------------------------- the bar */

/**
 * GitHub sits on the page. Download takes over as the filled button when the page's own
 * button leaves the viewport. Both have at least a full target's height to press.
 */
async function checkHeaderActions(page) {
  const buttons = page.locator(".nav-end > .btn");
  assert.equal(await buttons.count(), 2);
  for (const button of await buttons.all()) {
    for (const hover of [false, true]) {
      if (hover) await button.hover();
      else await page.mouse.move(0, 0);
      await settled(page);
      const { quiet, words, ground, step, room } = await button.evaluate((el) => {
        const style = getComputedStyle(el);
        const target = getComputedStyle(el, "::after");
        const channels = (colour) => (colour.match(/\d+(?:\.\d+)?/g) ?? []).slice(0, 3).map(Number);
        const probe = document.createElement("i");
        probe.style.color = "var(--s-step)";
        el.append(probe);
        const step = channels(getComputedStyle(probe).color);
        probe.remove();
        return {
          quiet: el.classList.contains("btn-quiet"),
          words: channels(style.color),
          ground: channels(style.backgroundColor),
          step,
          room: el.offsetHeight - Number.parseFloat(target.top) - Number.parseFloat(target.bottom),
        };
      });
      const paint = JSON.stringify({ quiet, hover, words, ground });
      const grey = (channels) => Math.max(...channels) - Math.min(...channels) < 24;
      assert.ok(words.length === 3 && ground.length === 3, paint);
      assert.ok(room >= 44, `the button has ${room}px to press`);
      assert.ok(grey(words), `the bar's words are neutral ${paint}`);
      if (quiet && hover) assert.deepEqual(ground, step, paint);
      else assert.ok(grey(ground), `the bar's buttons are neutral ${paint}`);
    }
  }
  await page.mouse.move(0, 0);
}

/**
 * One page never shows two filled buttons (owner, 24 December 2026): wherever the reader is, there
 * is one in the window, and never a second. The bar's own takes over where the page has none. On a
 * phone the bar has no room for it.
 */
async function oneFilled(page, where, least = 1) {
  const filled = () =>
    page.evaluate(() =>
      [...document.querySelectorAll(".btn-primary")]
        .filter((button) => {
          const { top, bottom } = button.getBoundingClientRect();
          const under = button.closest(".site-nav") ? 0 : 64;
          return (
            button.checkVisibility({ visibilityProperty: true }) &&
            bottom > under &&
            top < window.innerHeight
          );
        })
        .map((button) => button.textContent.trim()),
    );
  const { height } = page.viewportSize();
  const end = await page.evaluate(() => document.documentElement.scrollHeight - window.innerHeight);
  for (let top = 0; ; top += Math.round(height / 2)) {
    const to = Math.min(top, end);
    await page.evaluate((to) => window.scrollTo({ top: to, behavior: "instant" }), to);
    let seen = [];
    await eventually(
      page,
      async () => {
        seen = await filled();
        return seen.length <= 1 && seen.length >= least;
      },
      where,
    ).catch(() => assert.fail(`filled buttons ${where} at ${to}px: ${seen.join(", ") || "none"}`));
    if (to === end) return;
  }
}

/** The bar's own ground: its colour, and whether it is there. */
const ground = (page) =>
  page.locator(".site-nav").evaluate((nav) => {
    const under = getComputedStyle(nav, "::before");
    return `${under.backgroundColor} ${Number.parseFloat(under.opacity)}`;
  });
const groundIs = (page, colour, opacity, where) =>
  until(
    page,
    (wanted) => {
      const under = getComputedStyle(document.querySelector(".site-nav"), "::before");
      return `${under.backgroundColor} ${Number.parseFloat(under.opacity)}` === wanted;
    },
    `${colour} ${opacity}`,
    `the bar ${where}`,
  );

/** The bar stays at the top and takes the page's background once the page has moved. */
async function checkBar(page, colour) {
  const main = page.getByRole("navigation", { name: "Main" });
  assert.deepEqual(await main.locator(":scope > a").allTextContents(), ["Features", "Changelog"]);
  const product = main.locator("summary").first();
  for (const [key, link] of [
    ["ArrowDown", "Ecosystem"],
    ["ArrowUp", "Plugins and MCP"],
  ]) {
    await product.press(key);
    assert.equal(await main.locator("a:focus").textContent(), link);
    await page.keyboard.press("Escape");
    assert.ok(await product.evaluate((el) => el.matches(":focus")));
  }
  await product.press("Enter");
  assert.equal(await main.locator(".nav-group[open] a").count(), 18);
  assert.equal(await ground(page), `${colour} 1`, "the open menu matches the page");
  await page.keyboard.press("Escape");
  assert.equal(await main.locator("details[open]").count(), 0);
  await product.evaluate((el) => el.blur());
  await product.hover();
  await main.locator(".nav-panel:visible").waitFor();
  const browserLink = main.getByRole("link", { name: "Browser", exact: true });
  const destination = await browserLink.boundingBox();
  await page.mouse.move(destination.x + 8, destination.y + 8, { steps: 10 });
  assert.ok(await browserLink.evaluate((link) => link.matches(":hover")), "diagonal menu path");
  await page.mouse.move(0, 0);
  await main.locator(".nav-panel:visible").waitFor({ state: "hidden" });
  const bar = await page.locator(".site-nav").evaluate((nav) => {
    const { top, height } = nav.getBoundingClientRect();
    return { top, height, position: getComputedStyle(nav).position };
  });
  assert.deepEqual(bar, { top: 0, height: 64, position: "sticky" });
  await groundIs(page, colour, 0, "is clear at the page's top");
  await page.evaluate(() => window.scrollTo({ top: 2400, behavior: "instant" }));
  await groundIs(page, colour, 1, "matches the page after scrolling");
  assert.equal(
    await page.locator(".site-nav").evaluate((nav) => nav.getBoundingClientRect().top),
    0,
    "the bar is still at the top after a scroll",
  );
  // The opening's own button is out of sight, so the bar's is the one that is filled.
  await page.locator(".nav-cta.btn-primary").waitFor();
  await checkHeaderActions(page);
  await toTop(page);
  await groundIs(page, colour, 0, "is clear again at the top");
  await page.locator(".nav-cta.btn-quiet").waitFor();
}

/* ---------------------------------------------------------------------------- the questions */

/** Start near the top of the phone, with a tall disclosure open above the one being pressed. */
const chooseSecond = async (page, selector, position = 170) => {
  const rows = page.locator(selector);
  if (!(await rows.first().evaluate((row) => row.open))) {
    await rows.first().locator("summary").click();
    await settled(page);
  }
  const second = rows.nth(1).locator("summary");
  await second.evaluate(
    (head, y) =>
      window.scrollBy({ top: head.getBoundingClientRect().top - y, behavior: "instant" }),
    position,
  );
  await second.click();
  await rows.first().locator(".faq-answer").waitFor({ state: "hidden" });
  await until(
    page,
    (selector) => {
      const [first, second] = document.querySelectorAll(selector);
      const head = second.querySelector("summary");
      const box = head.getBoundingClientRect();
      return (
        !first.open &&
        second.open &&
        document.activeElement === head &&
        box.top >= document.querySelector(".site-nav").getBoundingClientRect().bottom &&
        box.bottom <= window.innerHeight
      );
    },
    selector,
    "the question that was pressed stays under the hand",
  );
};

/**
 * Whatever is too low for a finger on this phone. What is pressed may be larger than what is seen
 * (a box of its own over or under it); a link in running text and an agent's name in its sentence
 * keep to their line, and the link that skips to the content is the keyboard's.
 */
const tooSmall = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("button, a[href], label, summary")]
      .filter(
        (one) =>
          one.checkVisibility({ visibilityProperty: true }) &&
          !one.closest("[aria-hidden=true], .skip") &&
          !(one.matches("a, .name") && getComputedStyle(one).display === "inline"),
      )
      .filter((one) => {
        const grown = ["::before", "::after"].some((part) => {
          const box = getComputedStyle(one, part);
          return (
            box.content !== "none" &&
            box.position === "absolute" &&
            Number.parseFloat(box.height) >= 43.5
          );
        });
        return !grown && one.getBoundingClientRect().height < 43.5;
      })
      .map((one) => one.getAttribute("aria-label") ?? one.textContent.trim()),
  );

/**
 * What would still wait for a script or a scroll to be seen. Only the question on the phone's sheet
 * has gone for good by the end of its scene.
 */
const waiting = (page, kinds = "[data-reveal], .ink, [data-part]") =>
  page.evaluate(
    (kinds) =>
      [...document.querySelectorAll(kinds)]
        .filter((element) => !element.closest(".r-sheet"))
        .filter((element) => Number.parseFloat(getComputedStyle(element).opacity) < 1)
        .map((element) => element.className.baseVal ?? element.className),
    kinds,
  );

/* -------------------------------------------------------------------------------- the server */

const root = resolve(fileURLToPath(new URL("../build/client/", import.meta.url)));
const headerText = await readFile(join(root, "_headers"), "utf8");
const csp = headerText.match(/Content-Security-Policy: ([^\n]+)/)[1];
const { release } = JSON.parse(
  await readFile(new URL("../app/release-catalog.json", import.meta.url), "utf8"),
);
const mime = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".json": "application/json",
  ".txt": "text/plain",
  ".xml": "application/xml",
};
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );
/**
 * The built folder served as the site's Worker serves it (apps/web-worker/src/lib.rs): a page it
 * does not have, and /404 itself, is the prerendered 404 page with status 404; a file it does not
 * have is one line.
 */
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, "http://localhost").pathname);
    const page = !extname(path) || path.endsWith(".html");
    let target = resolve(
      root,
      `.${extname(path) ? path : `${path.replace(/\/$/, "")}/index.html`}`,
    );
    if (target !== root && !target.startsWith(root + sep)) throw new Error("path");
    let status = 200;
    if (/^\/404(?:\/|\/index\.html)?$/.test(path) || !(await exists(target))) {
      if (!page) throw new Error("missing");
      target = join(root, "404", "index.html");
      status = 404;
    }
    const body = await readFile(target);
    response.writeHead(status, {
      "Content-Type": mime[extname(target)] ?? "application/octet-stream",
      "Content-Security-Policy": csp,
    });
    response.end(body);
  } catch {
    response.writeHead(404, { "Content-Type": "text/plain" });
    response.end("Not found\n");
  }
});
// It never hangs up on a browser. Node would after five quiet seconds, and a starved Mac then asked for
// the next page on a connection that was just going: "The network connection was lost."
server.keepAliveTimeout = 0;
const artifacts = fileURLToPath(new URL("../../../target/web-checks/", import.meta.url));

/* -------------------------------------------------------------------------------- the passes */

/** Every product destination on the landing page keeps the same document. */
async function singlePage(page) {
  const main = await page.locator("main").elementHandle();
  for (const [link, hash] of [
    [".hero-next", "subscriptions"],
    [".hero-actions .btn-quiet", "tour"],
    [".hero-actions .btn-primary", "download"],
    [".hero-news", "changelog"],
  ]) {
    await page.locator(link).click();
    await page.waitForURL(`**/#${hash}`);
    assert.ok(await main.evaluate((node) => node === document.querySelector("main")));
  }
  const current = page.locator('.nav-bar > .nav-links > a[href="/#changelog"][aria-current]');
  await current.waitFor();
  await toTop(page);
  await current.waitFor({ state: "detached" });
  const all = page.locator(".all-changes > summary");
  await all.click();
  await page.locator(".archive-month summary").first().click();
  assert.ok((await page.locator(".archive-month[open] .change").count()) > 0);
  await all.click();
  await ecosystem(page);
  assert.ok(await main.evaluate((node) => node === document.querySelector("main")));
  await page.locator(".hero-agent").first().click();
  await roster(page, "claude-code");
}

const ecosystemEntries = GROUPS.flatMap(({ entries }) => entries);
const ecosystemIds = ecosystemEntries.map(({ id }) => id);
const ecosystemKey = (page, id) => page.locator(`.eco-key[data-feature="${id}"]`);

async function featureSelected(page, id) {
  const feature = ecosystemEntries.find((entry) => entry.id === id);
  assert.ok(feature, `the catalog includes ${id}`);
  for (const state of ['[aria-pressed="true"]', '[tabindex="0"]']) {
    const selected = page.locator(`.eco-board .eco-key${state}`);
    assert.equal(await selected.getAttribute("data-feature"), id, state);
  }
  const detail = page.locator(".eco-detail");
  assert.ok(await detail.isVisible());
  assert.equal((await detail.locator("a").textContent()).trim(), feature.title);
  assert.equal(
    await detail.locator("svg:first-child path").getAttribute("d"),
    await ecosystemKey(page, id).locator(".eco-glyph path").getAttribute("d"),
    "the current key and its description share a drawing",
  );
  assert.equal(await detail.locator("p").textContent(), feature.copy);
  assert.equal(await detail.locator("a").getAttribute("href"), `/#${directoryId(id)}`);
}

/** Traverse the actual Next control. Every step should match its row in the directory. */
async function followEcosystem(page) {
  const visited = await page.locator("#subscriptions").evaluate(async (section, count) => {
    const steps = [];
    for (let i = 0; i < count; i++) {
      const selected = section.querySelectorAll('.eco-key[aria-pressed="true"]');
      if (selected.length !== 1) throw new Error(`Step ${i} has ${selected.length} keys selected`);
      const trails = section.querySelectorAll(".eco-trail");
      if (trails.length !== 1) throw new Error(`Step ${i} has ${trails.length} paths on screen`);
      steps.push([selected[0].dataset.feature, section.querySelector(".eco-detail a").hash]);
      section.querySelector(".eco-next").click();
      await new Promise(requestAnimationFrame);
    }
    return steps;
  }, ecosystemIds.length);
  assert.deepEqual(visited.map(([id]) => id).sort(), [...ecosystemIds].sort());
  for (const [i, [id, hash]] of visited.entries()) {
    assert.equal(hash, `#${directoryId(id)}`, `directory link for ${id}`);
    assert.equal(visited[(i + 1) % visited.length][0], relatedFeature(id).id, `after ${id}`);
  }
  await featureSelected(page, visited[0][0]);
}

/** The keyboard works without motion. Select a group, inspect a key and follow its link in place. */
async function ecosystem(page) {
  await bring(page, ".eco-board");
  const keys = page.locator(".eco-board button.eco-key");
  assert.deepEqual(
    await keys.evaluateAll((keys) => keys.map((key) => key.dataset.feature).sort()),
    [...ecosystemIds].sort(),
  );
  assert.equal(await page.locator(".eco-board[data-busy]").count(), 0);
  assert.equal(
    await page.getByRole("button", { name: "Replay the ecosystem animation" }).count(),
    0,
  );
  assert.equal(
    await page
      .locator(".eco-tile")
      .evaluateAll((tiles) => tiles.flatMap((tile) => tile.getAnimations()).length),
    0,
    "the keys stay still under reduced motion",
  );
  const drawings = await keys.evaluateAll((buttons) =>
    buttons.map((button) => button.querySelector(".eco-glyph path")?.getAttribute("d")),
  );
  assert.ok(drawings.every(Boolean), "each feature has an icon");
  assert.equal(new Set(drawings).size, ecosystemIds.length, "each key has a distinct drawing");
  const groups = page.locator(".eco-group");
  assert.equal(await groups.count(), GROUPS.length);
  for (const [i, group] of GROUPS.entries()) {
    await groups.nth(i).click();
    assert.equal(await page.locator('.eco-group[aria-pressed="true"]').count(), 1);
    assert.equal(await groups.nth(i).getAttribute("aria-pressed"), "true", group.label);
    await featureSelected(page, group.entries[0].id);
  }
  const memory = ecosystemKey(page, "memory");
  await memory.click();
  await featureSelected(page, "memory");
  const from = await memory.boundingBox();
  const left = from.x > page.viewportSize().width / 2;
  await memory.press(left ? "ArrowLeft" : "ArrowRight");
  const neighbor = page.locator(".eco-key:focus");
  const to = await neighbor.boundingBox();
  assert.ok(left ? to.x < from.x : to.x > from.x, "focus follows the arrow across the board");
  await featureSelected(page, await neighbor.getAttribute("data-feature"));
  await memory.press("Space");
  await page.locator(".eco-next").press("Enter");
  await featureSelected(page, "handoffs");
  await page.locator(".eco-prev").click();
  await featureSelected(page, "memory");
  await followEcosystem(page);
  await ecosystemKey(page, "pairing").press("Space");
  await featureSelected(page, "pairing");
  await page.locator(".eco-detail a").press("Enter");
  await featureLanded(page, "feature-pairing");
  const opened = page.locator("#sections details[open]");
  await opened.locator("summary").press("Enter");
  await opened.waitFor({ state: "hidden" });
  await page.goBack();
  await page.locator(".eco-detail a:focus").waitFor();
  const { width, height } = page.viewportSize();
  await resize(page, 844, 390);
  await bring(page, ".eco-board");
  await memory.focus();
  for (const key of ["ArrowDown", "ArrowUp"]) {
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press(key);
      const box = await neighbor.boundingBox();
      assert.ok(box.y >= 64 && box.y + box.height <= 391, `${key} stays below the header`);
    }
  }
  await resize(page, width, height);
}

async function tapEcosystem(page) {
  await bring(page, ".eco-board");
  await ecosystemKey(page, "browser").tap();
  await featureSelected(page, "browser");
  await page.locator(".eco-next").tap();
  await featureSelected(page, "annotate");
  const picker = page.getByRole("combobox", { name: "Pick a feature" });
  assert.deepEqual(
    await picker.locator("option").evaluateAll((options) => options.map((item) => item.value)),
    ecosystemIds,
  );
  await picker.selectOption("remote-chat");
  await featureSelected(page, "remote-chat");
  await toTop(page);
}

/** Every installer has its link, by its name and to its own counted address. */
async function installersLinked(page) {
  for (const download of release?.downloads ?? [])
    assert.equal(
      await page
        .getByRole("link", { name: `Download ${download.label}`, exact: true })
        .getAttribute("href"),
      `/get/v${release.version}/${download.file}`,
    );
}

/** The home page where motion is not welcome: all of it there, still, and every control working. */
async function still({ open, base, name }) {
  const { page, failures } = await open({ reducedMotion: "reduce", colorScheme: "dark" });
  // A stale preference from the old site must neither override the device nor be rewritten.
  await page.addInitScript(() => localStorage.setItem("auracode-appearance", "dark"));
  await page.goto(base);
  await ready(page);
  await homeAppearance(page, DARK);
  await checkOpening(page);
  await agentMarks(page, DARK);
  await checkBar(page, DARK);
  await audit(page, "the dark home page");
  await page.emulateMedia({ colorScheme: "light" });
  await homeAppearance(page, LIGHT);
  assert.deepEqual(await page.evaluate(() => Object.entries(localStorage)), [
    ["auracode-appearance", "dark"],
  ]);
  // The Appearance key explains the desktop preference. The site has no theme switch.
  const appearance = page.getByLabel("Appearance");
  assert.equal(await appearance.count(), 1);
  assert.equal(await appearance.getAttribute("data-feature"), "colorways");
  await checkOpening(page);
  await agentMarks(page, LIGHT);
  await checkBar(page, LIGHT);
  // A tall screen used to expose the top of the animated keyboard before the first scroll.
  await toTop(page);
  for (const [width, height] of [
    [1773, 1272],
    [3840, 2160],
    [568, 320],
    [320, 568],
  ]) {
    await resize(page, width, height);
    await checkOpening(page);
    const edge = await page.locator("#subscriptions").boundingBox();
    assert.equal(Math.round(edge.y), height, `the opening fills ${width} by ${height}`);
  }
  // The desktop links must clear both actions from the first desktop width.
  for (const width of [881, 920, 1024, 1132, 1280, 1440]) {
    await resize(page, width, 1000);
    const room = await page.locator(".nav-github").evaluate((action) => {
      const links = document.querySelector(".nav-links").getBoundingClientRect();
      return action.getBoundingClientRect().left - links.right;
    });
    assert.ok(room >= 8, `Download has ${room}px of clearance at ${width}px`);
    await checkOpening(page);
  }
  await travel(page);
  await toTop(page);
  await settled(page);
  await page.screenshot({ path: join(artifacts, `${name}-home.png`), fullPage: true });
  await checkButtonMotion(page, true);
  await page.reload();
  await ready(page);
  await homeAppearance(page, LIGHT);
  // The two-line opening names the platform download and links to the full tour.
  await page.getByRole("heading", { level: 1, name: "Ecosystem for all your agents" }).waitFor();
  await toTop(page);
  assert.equal(await page.locator(".hero-actions a:visible").count(), 2);
  assert.equal(await page.locator(".hero-actions .btn-primary").getAttribute("href"), "/#download");
  assert.equal(await page.locator(".hero-actions .btn-quiet").getAttribute("href"), "/#tour");
  assert.equal(await page.locator("#faq summary:visible").count(), 14);
  assert.deepEqual(await page.locator("#faq h3").allTextContents(), [
    "Getting started",
    "Working with agents",
    "Privacy and security",
  ]);
  assert.equal(await page.locator("#faq .text-link").getAttribute("href"), "/privacy");
  assert.equal(await page.locator(".close .btn-primary").count(), 1);
  await featureIndex(page);
  await singlePage(page);
  assert.equal((await page.locator("#trust .faq-item").count()) > 0, true);
  await travel(page);
  await toTop(page);
  await settled(page);
  await audit(page, "the light home page");
  // How it looks, in the window the owner looks at it in, in a laptop's and in the lowest.
  await typeHolds(page);
  await fieldsBlue(page);
  await ghostsBoxed(page);
  await hiddenUndrawn(page);
  await facesFetched(page, "the home page");
  for (const [width, height, windows] of [
    [1142, 1272, 1],
    [1440, 900, 1],
    [1280, 720, 1.25],
  ]) {
    await resize(page, width, height);
    await partsFit(page, windows);
    await nothingBig(page);
    await cardsLevel(page);
    await linesHold(page);
    await closeWhole(page);
  }
  // And in a small one, whose scroll bar takes its room from the page.
  await resize(page, 585, 810);
  await closeWhole(page);
  await resize(page, 1440, 1000);
  await toTop(page);
  // Start at a fresh document. The Tool index summary kept focus after its interaction check.
  await page.goto(base);
  await ready(page);
  // This Windows WebKit harness does not expose OS full-keyboard-access settings.
  // Chromium verifies Tab order; WebKit verifies the same link's explicit focus and activation.
  if (name === "webkit") await page.getByRole("link", { name: "Skip to content" }).focus();
  else await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Skip to content");
  await page.keyboard.press("Enter");
  assert.equal(new URL(page.url()).hash, "#main");
  await page.evaluate(() => document.activeElement?.blur());

  await agentsChosen(page);
  await agentsShown(page);

  assert.equal(await page.locator(".agent-preview .handoff-chat").count(), AGENTS.length);
  assert.equal(await page.locator("#agents img, #agents picture").count(), 0);
  assert.deepEqual(
    await page.getByRole("button", { name: /pause|play/i }).allTextContents(),
    [],
    "nothing offers to play or to pause",
  );

  // Nothing waits unseen, and nothing moves: every scene shows its end.
  assert.deepEqual(await waiting(page), [], "nothing waits unseen");
  assert.deepEqual(
    await page.evaluate(() =>
      document
        .getAnimations()
        .filter((animation) => animation.playState === "running")
        .map((animation) => animation.animationName ?? animation.transitionProperty),
    ),
    [],
    "nothing moves",
  );
  await ghostsRest(page, await (await page.request.get(base)).text());
  await oneFilled(page, "on the home page");
  await checkOpening(page);
  await scenesRest(page);
  await chaptersStand(page);
  await answerWaits(page);

  // The questions open on the first answer and keep one open at a time.
  const questions = page.locator("details.faq-item");
  assert.equal(await page.locator("details.faq-item[open]").count(), 1);
  assert.equal(await questions.first().getAttribute("open"), "");
  await questions.nth(1).locator("summary").click();
  await until(
    page,
    () => document.querySelectorAll("details.faq-item[open]").length === 1,
    null,
    "one answer at a time",
  );
  assert.equal(await questions.nth(1).getAttribute("open"), "");
  await page.locator(".close-files > summary").click();
  await page.locator(".close .installers").waitFor();
  await installersLinked(page);
  await settled(page);
  await audit(page, "every installer", ".close");
  await page.goto(`${base}/features`);
  await ready(page);
  await featureGroups(page);
  await filmFits(page, "at its end");
  await filmStands(page);
  assert.match(
    await page.locator('.film-still[data-still="browser"]').getAttribute("alt"),
    /Annotate.*Cadence.*Download/,
  );
  assert.match(await page.locator("#about-browser").textContent(), /Annotate sends/);
  await audit(page, "the feature guide including its tour");
  // The stored value is left as it was: the site keeps no appearance of its own.
  assert.equal(await page.evaluate(() => localStorage.getItem("auracode-appearance")), "dark");
  assert.deepEqual(failures, []);

  // Beside the page as it was printed, every scene says the same.
  const small = { viewport: { width: 1142, height: 900 }, reducedMotion: "reduce" };
  const awake = await open(small);
  const printed = await open({ ...small, javaScriptEnabled: false });
  await Promise.all([awake, printed].map((each) => each.page.goto(base)));
  await ready(awake.page);
  await scenesAsPrinted(awake.page, printed.page);
  assert.deepEqual([...awake.failures, ...printed.failures], []);
  if (name === "chromium") await endsBesideABar(base);
}

/** The end of the page beside a scroll bar that takes room, which only Chromium shows without a screen. */
async function endsBesideABar(base) {
  const browser = await chromium.launch({ ignoreDefaultArgs: ["--hide-scrollbars"] });
  try {
    const page = await browser.newPage({ viewport: { width: 1142, height: 1272 } });
    await page.goto(base);
    await ready(page);
    assert.ok(
      await page.evaluate(() => window.innerWidth > document.documentElement.clientWidth),
      "the scroll bar takes room",
    );
    await closeWhole(page);
  } finally {
    await browser.close();
  }
}

/** The home page on phones: the same, one thing under another, with its menu. */
async function phone({ open, base, name }) {
  const { page, failures } = await open({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    deviceScaleFactor: 3,
    reducedMotion: "reduce",
    colorScheme: "dark",
  });
  await page.goto(base);
  await ready(page);
  await homeAppearance(page, DARK);
  await checkOpening(page);
  assert.ok(await sideways(page), "the home page scrolls sideways at 390px");
  // Before any picture of the whole page: Playwright's takes the finger away from a phone.
  assert.deepEqual(await tooSmall(page), [], "small for a finger");
  // A measure in ch used to change by a line when the page's face arrived on a slow phone.
  const moved = await page.locator(".hero-mobile").evaluate((lead) => {
    const app = document.querySelector(".hero-actions");
    const top = () => app.getBoundingClientRect().top + window.scrollY;
    const loaded = top();
    lead.style.fontFamily = "system-ui";
    const fallback = top();
    lead.style.removeProperty("font-family");
    return Math.abs(loaded - fallback);
  });
  assert.ok(moved < 1, "the actions stay in place when the line over it changes font");
  await tapEcosystem(page);
  await agentsTapped(page);
  await checkOpening(page);
  await chaptersStand(page);

  await ghostsRest(page, await (await page.request.get(base)).text());
  await travel(page);
  await toTop(page);
  await page.screenshot({
    path: join(artifacts, `${name}-phone.png`),
    fullPage: true,
    scale: "css",
  });
  await typeHolds(page);
  await nothingBig(page);
  await fieldsBlue(page);
  await linesHold(page);
  await chooseSecond(page, ".faq-item");
  await page.evaluate(() => document.activeElement?.blur());
  assert.equal(await page.locator(".nav-cta").isVisible(), false);

  // The menu is a solid sheet under the bar, over whatever the page shows behind it.
  await page.evaluate(() => {
    const features = document.querySelector("#features");
    const top = features.getBoundingClientRect().top + window.scrollY + 400;
    window.scrollTo({ top, behavior: "instant" });
  });
  const button = page.locator(".nav-menu-button");
  const menu = page.getByRole("navigation", { name: "Menu" });
  await button.click();
  await menu.waitFor();
  assert.deepEqual(await menu.locator(":scope > a").allTextContents(), ["Features", "Changelog"]);
  assert.equal(
    await menu.getByRole("link", { name: "Features" }).getAttribute("href"),
    "/#features",
  );
  const product = menu.locator("summary").first();
  await product.click();
  assert.equal(await menu.locator(".nav-group[open] .nav-products a").count(), 18);
  await product.click();
  await page.waitForFunction(() =>
    document
      .querySelector(".nav-sheet")
      .getAnimations()
      .every((animation) => animation.playState === "finished"),
  );
  await settled(page);
  await audit(page, "the phone menu", ".nav-sheet");
  const cover = await page.locator(".nav-sheet").evaluate((sheet) => {
    const hit = document.elementFromPoint(window.innerWidth / 2, window.innerHeight - 140);
    return {
      colour: getComputedStyle(sheet).backgroundColor,
      foot: sheet.getBoundingClientRect().bottom >= window.innerHeight - 1,
      covers: sheet.contains(hit),
    };
  });
  assert.deepEqual(cover, { colour: DARK, foot: true, covers: true }, "the menu covers the page");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".nav-menu-button:focus").count(), 1);
  // Focus beyond the sheet must reveal the page underneath. WebKit here skips links on Tab.
  await button.click();
  await page.locator(".nav-sheet > .btn").last().focus();
  if (name === "webkit") await page.locator(".hero-actions .btn-primary").focus();
  else await page.keyboard.press("Tab");
  assert.equal(await page.locator(".nav-menu[open]").count(), 0);
  assert.equal(await page.locator("main :focus").count(), 1);
  // A link to a part of this page closes the menu and goes there.
  await button.click();
  await product.click();
  await menu.getByRole("link", { name: "FAQ" }).click();
  await menu.waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).hash, "#faq");
  await toTop(page);

  // The narrowest phones still in use: nothing may scroll sideways at 320px either.
  await resize(page, 320, 640);
  assert.ok(await sideways(page), "the home page scrolls sideways at 320px");
  await checkOpening(page);
  await roster(page);
  await linesHold(page);
  await travel(page);
  await settled(page);
  await audit(page, "the home page at 320px");
  for (const title of await page.locator(".hero-title, .close .title, #agents-title").all()) {
    const fits = await title.evaluate((element) => {
      const style = getComputedStyle(element);
      const size = parseFloat(style.fontSize);
      const line = parseFloat(style.lineHeight);
      element.style.fontSize = `${size * 2}px`;
      element.style.lineHeight = `${line * 2}px`;
      const column = element.closest(".wrap");
      return element.scrollWidth <= column.clientWidth;
    });
    assert.ok(fits, `fits with enlarged text: ${await title.textContent()}`);
  }
  assert.deepEqual(failures, []);

  // The densest screens there are: a Galaxy at its full resolution, the largest iPhone, and a desk's.
  for (const [width, height, deviceScaleFactor] of [
    [412, 915, 3.5],
    [440, 956, 3],
    [1440, 900, 3],
  ]) {
    const phone = width < 600;
    const dense = await open({
      viewport: { width, height },
      deviceScaleFactor,
      isMobile: phone,
      hasTouch: phone,
      reducedMotion: "reduce",
    });
    await dense.page.goto(base);
    await ready(dense.page);
    await neverEnlarged(dense.page, `${width}px wide with ${deviceScaleFactor} dots to a point`);
    assert.deepEqual(dense.failures, []);
    await dense.page.context().close();
  }
}

/** The pages beside the home page, at the narrowest width. */
async function pages({ open, base, name }) {
  const { page, failures } = await open({
    viewport: { width: 320, height: 640 },
    reducedMotion: "reduce",
    colorScheme: "dark",
  });
  const holds = async (what) => {
    for (const [scheme, colour] of [
      ["light", LIGHT],
      ["dark", DARK],
    ]) {
      await page.emulateMedia({ colorScheme: scheme });
      await settled(page);
      assert.equal(await pageColour(page), colour, what);
      assert.ok(await sideways(page), `${what} scrolls sideways at 320px`);
      await audit(page, `${what} in ${scheme}`);
    }
  };
  for (const path of ["bots", "compare", "from/conductor"]) {
    await page.goto(`${base}/${path}`);
    await page.locator("main h1").waitFor();
    await holds(`guide ${path}`);
    for (const [width, height] of [
      [844, 390],
      [1366, 620],
      [3840, 2160],
    ]) {
      await page.setViewportSize({ width, height });
      await settled(page);
      assert.ok(await sideways(page), `${path} at ${width}`);
      if (width === 1366 && name === "chromium")
        await page.screenshot({ path: join(artifacts, `guide-${path.replace("/", "-")}.png`) });
    }
    await page.setViewportSize({ width: 320, height: 640 });
  }
  // The changelog page is built from CHANGELOG.md: by month, newest first, every change with
  // a link to its pull request, and it holds at the narrowest width.
  await page.goto(base);
  await ready(page);
  await page.goto(`${base}/changelog`);
  await page.getByRole("heading", { name: "Changelog.", level: 1, exact: true }).waitFor();
  const changes = await page.locator(".change").count();
  assert.ok(changes > 100, "the changelog lists its changes");
  assert.equal(await page.locator(".change a.change-pull").count(), changes);
  assert.match(await page.locator(".release-month h2").first().textContent(), /20\d\d/);
  await holds("the changelog page");
  // A different fragment was visited on home. It must not restore that scroll position
  // over this jump. Choose by keyboard, then return and jump again.
  await page.locator(".index-menu summary").click();
  const monthLink = page.locator(".index-menu a").nth(1);
  // The URL changes first. Wait for the router to finish positioning its destination.
  const belowBar = () =>
    until(
      page,
      () => {
        const top = document.getElementById(location.hash.slice(1))?.getBoundingClientRect().top;
        return top >= 64 && top < 260;
      },
      null,
      "the destination comes in under the bar",
    );
  await reached(monthLink);
  await page.keyboard.press("Enter");
  await page.waitForURL(/#month-\d{4}-\d{2}$/);
  await belowBar();
  const month = page.locator(".release-month h2").nth(1);
  assert.ok(await month.evaluate((heading) => document.activeElement === heading), "month focus");
  await page.locator(".index-return").nth(1).click();
  await page.waitForURL(/#months$/);
  await belowBar();
  await monthLink.click();
  await page.waitForURL(/#month-\d{4}-\d{2}$/);
  await belowBar();
  // The compact footer exposes every column with the keyboard, including the complete guide.
  const footer = page.getByRole("navigation", { name: "Footer" });
  const folds = footer.locator(".footer-fold");
  assert.equal(await folds.count(), 6);
  for (const fold of await folds.all()) {
    const summary = fold.locator("summary");
    await summary.press("Enter");
    assert.ok((await fold.getByRole("link").count()) > 0);
    await summary.press("Enter");
    assert.equal(await fold.getByRole("link").count(), 0);
  }
  await folds.first().locator("summary").press("Enter");
  await footer.getByRole("link", { name: "Features" }).click();
  await page.waitForURL(`${base}/#features`);
  await ready(page);
  await page.locator("#features-title").waitFor();
  await page.goto(`${base}/features`);
  await ready(page);
  await holds("the feature guide");
  await page.locator(".index-menu summary").click();
  await reached(page.locator('.index-menu a[href$="#review"]'));
  await page.keyboard.press("Enter");
  await page.waitForURL(/\/features#review$/);
  await belowBar();
  assert.ok(await page.locator("#review").evaluate((node) => node === document.activeElement));
  await page.locator(".page-part:has(#review) .index-return").click();
  await page.waitForURL(/#sections$/);
  await belowBar();
  // The Ghost Plus pages, which the Worker serves only where accounts are on: the two plans,
  // and where Stripe's Checkout comes back to. Both hold at the narrowest width.
  await page.goto(`${base}/plus`);
  await page.getByRole("heading", { name: "Ghost Plus.", exact: true }).waitFor();
  assert.deepEqual(await page.locator(".tier h3").allTextContents(), ["Free", "Ghost Plus"]);
  await holds("the Ghost Plus page");
  await page.setViewportSize({ width: 744, height: 900 });
  for (const line of ["h3", ".tier-price strong", ".places", ".ticks"]) {
    const [free, plus] = await page
      .locator(`.tier > ${line}, .tier > * > ${line}`)
      .evaluateAll((both) => both.map((one) => Math.round(one.getBoundingClientRect().top)));
    assert.equal(free, plus, `${line} of the two plans stand on one line`);
  }
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(`${base}/plus/done`);
  await page.getByRole("heading", { name: "Thank you. Now go back to Ghost." }).waitFor();
  await holds("the page after Checkout");
  await page.goto(`${base}/download`);
  // The download page follows the committed catalog: its installers once one is published,
  // and three disabled buttons until then.
  const soon = page.getByRole("button", { name: "Installer coming soon" });
  if (release) {
    assert.ok((await page.locator(".installer .btn-primary").count()) <= 1);
    await installersLinked(page);
    assert.equal(await soon.count(), 0);
  } else {
    assert.equal(await soon.count(), 3);
  }
  await holds("the download page");
  for (const path of ["privacy", "terms", "third-party-notices"]) {
    await page.goto(`${base}/${path}`);
    await page.getByRole("heading", { level: 1 }).waitFor();
    await holds(`the ${path} page`);
  }
  // A page that is not there: the site's page saying so, served with status 404, which comes
  // to life as what the router finds at that address (nothing), without an error.
  for (const width of [1440, 320]) {
    await page.setViewportSize({ width, height: 900 });
    const missing = await page.goto(`${base}/no-such-page`);
    assert.equal(missing.status(), 404);
    await page
      .getByRole("heading", { level: 1, name: "This page does not exist. It may have moved." })
      .waitFor();
    await ready(page);
    assert.equal(await page.title(), "Page not found · Ghost");
    assert.equal(await page.getByRole("link", { name: "Go home" }).getAttribute("href"), "/");
    await holds(`the 404 page at ${width}px`);
    await page.screenshot({ path: join(artifacts, `${name}-404-${width}.png`) });
  }
  assert.deepEqual(failures, []);
}

/**
 * Nothing goes on where nobody can see it: no animation runs in a part that is out of the window,
 * and no script draws or changes anything there. In a hidden tab that is the whole page.
 */
async function restsUnseen(page, where) {
  const stirs = () =>
    page.evaluate(
      (within) =>
        new Promise((done) => {
          const said = new Set();
          const nameOf = (node) => node.className.baseVal ?? node.className;
          const unseen = (node) => {
            if (document.hidden) return true;
            const part = node.closest("section, footer") ?? node;
            const { top, bottom } = part.getBoundingClientRect();
            return bottom < 0 || top > window.innerHeight;
          };
          const watch = new MutationObserver((changes) => {
            for (const { target, attributeName } of changes) {
              const node = target instanceof Element ? target : target.parentElement;
              if (node && unseen(node)) said.add(`${attributeName ?? "words"} of ${nameOf(node)}`);
            }
          });
          watch.observe(document.body, {
            subtree: true,
            attributes: true,
            characterData: true,
            childList: true,
          });
          setTimeout(() => {
            watch.disconnect();
            for (const { playState, timeline, effect, animationName } of document.getAnimations())
              if (
                playState === "running" &&
                timeline === document.timeline &&
                unseen(effect.target)
              )
                said.add(`${animationName ?? "a transition"} on ${nameOf(effect.target)}`);
            done([...said]);
          }, within);
        }),
      2 * REST,
    );
  let left = [];
  await eventually(
    page,
    async () => {
      left = await stirs();
      return left.length === 0;
    },
    where,
  ).catch(() => assert.deepEqual(left, [], where));
}

const keepsMotion = (page) =>
  page.evaluate(() => document.documentElement.classList.contains("js"));

/** The pages that wait for their scripts for as long as these take. */
const patient = new WeakSet();

/**
 * Opens a page in motion. A page whose scripts have not come alive four seconds after its first one
 * ran gives up its motion (the root loses "js") and shows everything whole. GitHub's Macs can be that
 * late load after load while another check runs beside this one, and the passes that come here are
 * about the motion: their pages wait. What a page does when it is late, and that as a rule it is not,
 * is asked by `waking`.
 */
async function comeAlive(page, address) {
  if (!patient.has(page)) {
    patient.add(page);
    await page.addInitScript(() => {
      // The boot script comes first on every page, so the first timer is its four seconds.
      const { setTimeout } = window;
      window.setTimeout = (run, wait, ...rest) => {
        window.setTimeout = setTimeout;
        window.waits = wait === 4000;
        return window.waits ? 0 : setTimeout(run, wait, ...rest);
      };
    });
  }
  await page.goto(address);
  await ready(page);
  assert.ok(await page.evaluate(() => window.waits), "the page's first timer ends its motion");
  assert.ok(await keepsMotion(page), "a page that waits for its scripts keeps its motion");
}

/**
 * The dark home page in motion. Two readers at once, as each waits for its own animation.
 */
async function moving({ open, base, name }) {
  const wide = {
    viewport: { width: 1440, height: 900 },
    reducedMotion: "no-preference",
    colorScheme: "dark",
  };
  const other = await open(wide);
  const { page, failures } = await open(wide);
  await Promise.all([
    (async () => {
      await comeAlive(other.page, base);
      await agentsTurn(other.page);
    })(),
    (async () => {
      await comeAlive(page, base);
      await openingLives(page, name);
      await heroVisits(page);
      await everythingArrives(page);
      await replayEcosystem(page);
    })(),
  ]);
  assert.deepEqual([...failures, ...other.failures], []);
}

/** Replay assembles the keys again, then leaves the board ready for input. */
async function replayEcosystem(page) {
  await bring(page, ".eco-board");
  const board = page.locator(".eco-board");
  const replay = page.getByRole("button", { name: "Replay the ecosystem animation" });
  await replay.waitFor({ state: "visible" });
  await page.locator(".eco-board[data-busy]").waitFor({ state: "detached", timeout: PATIENT });
  await replay.click({ timeout: PATIENT });
  await until(
    page,
    (count) => {
      const tiles = document.querySelectorAll(".eco-board[data-busy] .eco-key .eco-tile");
      return tiles.length === count && [...tiles].some((tile) => tile.getAnimations().length > 0);
    },
    ecosystemIds.length,
    "the ecosystem keys animate on replay",
  );
  await until(
    page,
    () => !document.querySelector(".eco-board[data-busy]"),
    null,
    "the entrance finishes",
  );
  assert.equal(await board.locator("button.eco-key:visible").count(), ecosystemIds.length);
  await ecosystemKey(page, "memory").click();
  await featureSelected(page, "memory");
}

/** The opening as it comes and stands, at every width of a desktop, and the first things to press. */
async function openingLives(page, name) {
  await homeAppearance(page, DARK);
  await page.screenshot({ path: join(artifacts, `${name}-moving-top.png`) });
  await checkButtonMotion(page, false);
  await page.mouse.move(0, 0);
  // It stands the same whatever the width, before and after a scroll.
  for (const width of [1024, 1132, 1280, 1366, 1440]) {
    await page.setViewportSize({ width, height: 900 });
    await checkOpening(page);
    await page.evaluate(() => window.scrollTo({ top: 200, behavior: "instant" }));
    await checkOpening(page);
    await toTop(page);
  }
  // A block that takes focus arrives at once, however far from the window it is: the keyboard
  // gets to a control before the scroll has brought its block in, and the browser shows what
  // takes focus only just inside the window.
  const waits = await page.evaluateHandle(() => {
    const control = (block) =>
      [...block.querySelectorAll("a[href], button, input")].find((one) =>
        one.checkVisibility({ visibilityProperty: true }),
      );
    const block = [...document.querySelectorAll("[data-reveal]:not([data-revealed])")]
      .filter((block) => block.getBoundingClientRect().top > window.innerHeight)
      .findLast(control);
    control(block).focus({ preventScroll: true });
    return block;
  });
  assert.ok(
    await waits.evaluate((block) => block.hasAttribute("data-revealed")),
    "a block that takes focus arrives",
  );
  await page.evaluate(() => document.activeElement.blur());
}

/** A reader who goes down the page once has seen all of it. */
async function everythingArrives(page) {
  await travel(page);
  assert.ok(await sideways(page), "the moving home page scrolls sideways at its foot");
  await arrived(page);
  await settled(page);
  // A scene that was left while it played waits for the reader to come back.
  assert.deepEqual(await waiting(page, "[data-reveal], .ink"), [], "nothing is left unseen");
}

/** The home page in motion: everything on it that tells itself, and what a reader can do to it. */
async function stories({ open, base }) {
  const wide = { viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" };
  // Three readers at once, one of them with a phone: each of them has to wait for scenes to play.
  const one = await open(wide);
  const other = await open(wide);
  const small = await open({ ...wide, viewport: { width: 390, height: 844 } });
  await Promise.all([
    (async () => {
      await comeAlive(one.page, base);
      await chaptersTold(one.page);
      await chapterKept(one.page);

      await chaptersLinked(one.page, base);
    })(),
    (async () => {
      await comeAlive(other.page, base);
      await questionsRead(other.page);
      await featureIndex(other.page);
      await answerGiven(other.page);
    })(),
    (async () => {
      await comeAlive(small.page, base);
      await heroVisits(small.page);
    })(),
  ]);
  assert.deepEqual([...one.failures, ...other.failures, ...small.failures], []);
}

/**
 * The film, while two other readers wait for theirs: one tries the opening's links, and one has a
 * screen of twice the dots, on which every picture of the app is sharp all the same.
 */
async function film({ open, base }) {
  const wide = { viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" };
  const one = await open(wide);
  const other = await open(wide);
  const fine = await open({ ...wide, deviceScaleFactor: 2, reducedMotion: "reduce" });
  await Promise.all([
    (async () => {
      await comeAlive(one.page, base);
      await filmPlays(one.page);
      await filmFits(one.page, "as it plays");
    })(),
    (async () => {
      await comeAlive(other.page, base);
      await agentLinks(other.page);
    })(),
    (async () => {
      await fine.page.goto(base);
      await ready(fine.page);
      await agentsShown(fine.page);
      await fine.page.goto(`${base}/features`);
      await ready(fine.page);
      await filmStands(fine.page);
    })(),
  ]);
  assert.deepEqual([...one.failures, ...other.failures, ...fine.failures], []);
}

/**
 * The same page at every width, and what it does when it is not looked at and when somebody asks
 * for less motion while it moves.
 */
async function sizes({ open, base, name }) {
  const { page, failures } = await open({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "no-preference",
    colorScheme: "light",
  });
  await comeAlive(page, base);
  for (const width of [2560, 1440, 1024, 744, 390, 320]) {
    await resize(page, width);
    await toTop(page);
    await ghostComes(page, HERO);
    await bring(page, "#agents .agents-grid");
    await roster(page);
    assert.ok(await sideways(page), `the moving home page scrolls sideways at ${width}px`);
    for (const part of [
      "plans",
      "agents",
      "factory",
      "remote",
      "tour",
      "features",
      "faq",
      "updates",
      "close",
    ])
      await headingClear(page, `#${part}-title`);
    await toTop(page);
    await checkOpening(page);
  }
  await resize(page, 390, 844);
  await toTop(page);
  await ghostComes(page, HERO);
  await page.screenshot({ path: join(artifacts, `${name}-moving-phone.png`) });

  await chooseSecond(page, ".faq-item", 105);

  await resize(page, 1440);
  await travel(page);
  await arrived(page);
  await page.mouse.move(0, 0);
  // What is out of sight rests, and so does the whole page in a hidden tab.
  await restsUnseen(page, "what goes on over the page's foot");
  for (const part of [HERO]) {
    await bring(page, part);
    await hide(page, true);
    await restsUnseen(page, `what goes on in a hidden tab at ${part}`);
    await hide(page, false);
    assert.ok(
      await changes(page, `${part}, ${part} *`, null, PATIENT),
      `${part} goes on once the tab is back`,
    );
  }
  await toTop(page);
  await restsUnseen(page, "what goes on under the page's top");
  await settled(page);
  await audit(page, "the home page with motion");
  await bring(page, ".close-actions");
  await page.screenshot({ path: join(artifacts, `${name}-moving-end.png`) });

  // Somebody asks for less motion while all of it moves: it stops, whole.
  await toTop(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await until(
    page,
    () => !document.getAnimations().some((animation) => animation.playState === "running"),
    null,
    "all of it stops",
  );
  await ghostsRest(page, await (await page.request.get(base)).text());
  assert.deepEqual(await waiting(page), [], "nothing waits unseen once it is still");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await comeAlive(page, `${base}/features`);
  for (const width of [2560, 1440, 1024, 744, 390, 320]) {
    await resize(page, width);
    await filmFits(page, `at ${width}px`);
  }
  await resize(page, 390, 844);
  await filmLessens(page);
  assert.deepEqual(failures, []);
}

/** The home page is walked at every size, the others at the ones that change how they are laid out. */
const ADDRESSES = [
  "features",
  "download",
  "changelog",
  "privacy",
  "terms",
  "third-party-notices",
  "plus",
  "plus/done",
  "404",
  "remote",
];
const WIDTHS = new Set([320, 390, 744, 844, 1024, 1280, 1440, 3840]);

/**
 * Every page in every window, at rest. Each is opened once for a finger and once for a pointer, and
 * then turned and resized, as a phone is turned and a window is dragged.
 */
async function windows({ open, base, name }) {
  const found = {};
  const reported = [];
  const tab = async (options) => {
    const { page, failures } = await open({ reducedMotion: "reduce", ...options });
    reported.push(failures);
    return page;
  };
  const strip = 62;
  /** Lying down, an iPhone keeps 47 to 62px at both sides for its camera. Only Chromium plays one. */
  const phone = async () => {
    const page = await tab({ hasTouch: true, isMobile: true });
    const session = await page.context().newCDPSession(page);
    const insets = { left: strip, right: strip, top: 0, bottom: 21 };
    await session.send("Emulation.setSafeAreaInsetsOverride", { insets });
    return page;
  };
  const visit = async (page, address, sizes, look) => {
    const faults = [];
    await page.goto(`${base}/${address}`);
    await ready(page);
    for (const [width, height] of sizes) {
      await resize(page, width, height);
      await settled(page);
      for (const fault of await look(page)) faults.push([fault, `${width} by ${height}`]);
    }
    return faults;
  };
  /**
   * One tab through all of these addresses. On a walk as long as this Chromium now and then locks up on
   * GitHub's Linux machines: its drawing thread waits for a frame that never gets ready, the page waits
   * for that thread, and nothing asked of it is answered (Chromium 153). So an address whose tab fell
   * silent is walked again from its start in a new tab, and there it has to answer.
   */
  const walk = async ({ addresses, sizes, opens, look, where }) => {
    let page = await opens();
    for (const address of addresses) {
      const visited = () => listened(page, visit(page, address, sizes(address), look));
      const faults = await visited().catch(async (error) => {
        if (!(error instanceof Silence)) throw error;
        console.log(
          `${name} windows: ${error.message}, so /${address} is walked again in a new tab`,
        );
        page
          .context()
          .close()
          .catch(() => undefined);
        page = await opens();
        return visited();
      });
      for (const [fault, size] of faults) {
        found[fault] ??= [];
        found[fault].push(where(address, size));
      }
    }
  };
  const few = (sizes) => sizes.filter(([width]) => WIDTHS.has(width));
  const hands = [
    ["finger", TOUCHED, { hasTouch: true, isMobile: true }],
    ["pointer", POINTED, {}],
  ];
  await Promise.all([
    ...hands.flatMap(([hand, sizes, options]) =>
      [[""], ADDRESSES].map((addresses) =>
        walk({
          addresses,
          sizes: (address) => (address ? few(sizes) : sizes),
          opens: () => tab(options),
          look: misfits,
          where: (address, size) => `/${address} at ${size}, with a ${hand}`,
        }),
      ),
    ),
    ...(name === "chromium"
      ? [
          walk({
            addresses: ["", ...ADDRESSES],
            sizes: () => [
              [667, 375],
              [844, 390],
              [956, 440],
            ],
            opens: phone,
            look: (page) => besideCamera(page, strip),
            where: (address, size) => `beside the camera of /${address} at ${size}`,
          }),
        ]
      : []),
  ]);
  assert.deepEqual(reported.flat(), []);
  assert.deepEqual(found, {}, "everything stands in its place in every window");
}

/**
 * A page that opens in its middle, at a link's part or where a reload puts the reader back, stands
 * there from its first frame on: nothing on screen waits for a script, comes in or moves. What lies
 * below still arrives as the reader comes to it.
 */
async function opensMidway({ page }, base, part) {
  await page.addInitScript(() => {
    window.shown = [];
    let began;
    const look = (now) => {
      // Five seconds from the first frame on: a busy machine is long in coming to it.
      began ??= now;
      // The page is there to its end, and the reader has been put where they belong.
      if (document.querySelector("#download") && window.scrollY > 100) {
        const here = [...document.querySelectorAll("[data-reveal]")].filter((block) => {
          const { top, bottom } = block.getBoundingClientRect();
          return bottom > 80 && top < window.innerHeight - 10;
        });
        const waits = here.filter((one) => {
          const { opacity, translate } = getComputedStyle(one);
          return Number(opacity) < 0.99 || !/^(?:none|0px)$/.test(translate);
        });
        window.shown.push([Math.round(window.scrollY), waits.map((one) => one.className)]);
      }
      if (now - began < 5000) requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
  const stood = async (what) => {
    await ready(page);
    await page.waitForTimeout(REST);
    const shown = await page.evaluate(() => window.shown);
    assert.ok(shown.length > 5, `${what}: ${shown.length} frames`);
    assert.deepEqual([...new Set(shown.flatMap(([, waits]) => waits))], [], `${what}: it waits`);
    // The page's face may still come after the jump and move what lies over the part by a line.
    const places = [...new Set(shown.map(([place]) => place))];
    assert.ok(places.length <= 2, `${what}: it moves: ${places}`);
    assert.deepEqual(
      await page.evaluate(() => {
        const left = [...document.querySelectorAll("[data-reveal]:not([data-revealed])")];
        return {
          above: left.filter((block) => block.getBoundingClientRect().bottom < 0).length,
          below: left.some((block) => block.getBoundingClientRect().top > window.innerHeight),
        };
      }),
      { above: 0, below: part !== "trust" },
      `${what}: only what lies below still arrives`,
    );
  };
  await page.goto(`${base}/#${part}`);
  await stood(`a link to #${part}`);
  await page.evaluate(() => {
    history.replaceState(history.state, "", location.pathname);
    window.scrollBy({ top: 40, behavior: "instant" });
  });
  await page.waitForTimeout(REST);
  await page.reload();
  await stood(`a reload at #${part}`);
}

/**
 * A glide reaches the part it set out for, and the page then stands. On a page just opened the
 * blocks on the way arrive as the glide passes them, rising into place by transform. WebKit's
 * scroll anchoring followed such a block as if the layout had moved: it crept the page after it
 * stopped and ended a glide part of the way, until the page opted out of anchoring (base.css). On
 * macOS that needed a pointer in the page, so there is one.
 */
async function glide({ open, base }) {
  const wide = { viewport: { width: 1440, height: 900 }, reducedMotion: "no-preference" };
  const { page, failures } = await open(wide);
  await comeAlive(page, base);
  await page.mouse.move(40, 450);
  await page.mouse.move(0, 0);
  const rested = await glideTo(page, ".feature-index");
  await toTop(page);
  await bring(page, ".feature-index");
  const listAt = await page.evaluate(() => Math.round(window.scrollY));
  assert.ok(Math.abs(listAt - rested) <= 2, `the glide lands on the list: ${rested}, ${listAt}`);
  const parts = ["agents", "factory", "features", "trust"];
  const others = await Promise.all(parts.map(() => open(wide)));
  await Promise.all(others.map((other, at) => opensMidway(other, base, parts[at])));
  assert.deepEqual([...failures, ...others.flatMap((other) => other.failures)], []);
}

/** Who comes, as their browser names itself, by the system a Download names: a phone's has none. */
const VISITORS = {
  Windows:
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
  macOS:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15",
  Linux: "Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0",
  none: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1",
};

/**
 * What a page has to say about a Download, and what stands beside it: the words on screen, where they
 * are and how much room they take.
 */
const downloadsStand = (page) =>
  page
    .locator(".nav-end > *, .hero-actions .btn, .page-act > *, .footer-call > *")
    .evaluateAll((all) =>
      all
        .filter((one) => one.checkVisibility())
        .map((one) => {
          const { left, top, width, height } = one.getBoundingClientRect();
          const box = [left, top + window.scrollY, width, height];
          // biome-ignore lint/performance/useDomNodeTextContent: textContent includes the other platforms hidden by CSS.
          return [one.innerText.trim(), ...box.map((side) => side.toFixed(1))].join(" ");
        }),
    );

/**
 * Nothing moves as the scripts come. They are held back until the page has been drawn: by then a
 * Download names the visitor's system already, and it and what stands beside it have the words and
 * the place that they keep once the page runs. Each width has a page of its own, as Playwright's
 * Firefox hangs when a page that waits for its scripts gets another size.
 */
async function waking({ open, base }) {
  const wake = async (system, width) => {
    const { page, failures } = await open({
      viewport: { width, height: 900 },
      userAgent: VISITORS[system],
      reducedMotion: "reduce",
    });
    let scripts;
    await page.route(/\.js$/, (route) => scripts.then(() => route.fallback()));
    for (const [path, unnamed] of [
      ["", "Download Ghost"],
      ["download", "Choose your installer"],
      // The foot has a button of its own under a page that has none.
      ["changelog", "Download Ghost"],
    ]) {
      const where = `/${path} at ${width}px, with ${system === "none" ? "a phone" : system}`;
      let come;
      scripts = new Promise((go) => {
        come = go;
      });
      await page.goto(`${base}/${path}`, { waitUntil: "commit" });
      await until(
        page,
        () =>
          document.querySelector(".footer-base") &&
          document.fonts.status === "loaded" &&
          [...document.fonts].some(
            ({ family, status }) => /Timeless Sans/.test(family) && status === "loaded",
          ),
        null,
        `${where} is drawn, in its own letters`,
      );
      const drawn = await downloadsStand(page);
      assert.equal(await page.locator("html[data-ready]").count(), 0, "it has no scripts yet");
      const words = release && system !== "none" ? `Download for ${system}` : unnamed;
      const said = drawn.filter((one) => one.startsWith(`${words} `)).length;
      // Both the opening and the end offer the detected platform.
      assert.equal(
        said,
        path === "" && release && system !== "none" ? 2 : 1,
        `${where} says "${words}": ${drawn.join(" | ")}`,
      );
      come();
      await ready(page);
      await settled(page);
      assert.deepEqual(await downloadsStand(page), drawn, `${where} stands as it was drawn`);
    }
    assert.deepEqual(failures, []);
  };
  await Promise.all([
    wake("Windows", 1440),
    wake("Windows", 390),
    wake("macOS", 1440),
    wake("macOS", 390),
    wake("Linux", 1440),
    wake("none", 390),
    wakesLate({ open, base }),
  ]);
  await wakesInTime({ open, base });
}

/**
 * A reader's page is alive before its four seconds are over, and so keeps its motion. A machine that
 * has other work can be late time after time: it has a minute to be in time once.
 */
async function wakesInTime({ open, base }) {
  const { page, failures } = await open({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "no-preference",
  });
  const end = Date.now() + 60_000;
  await page.goto(base);
  await ready(page);
  while (!(await keepsMotion(page))) {
    assert.ok(Date.now() < end, "the page's scripts come alive in time for it to keep its motion");
    await page.reload();
    await ready(page);
  }
  assert.deepEqual(failures, []);
}

/**
 * The home page on a slow phone or a busy computer: its scripts come after the four seconds in which it
 * keeps its motion. It stays whole, and what is no motion works as it does everywhere: the bar, its
 * menus, and the agent picker, whose initial selection is in the markup.
 */
async function wakesLate({ open, base }) {
  const { page, failures } = await open({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "no-preference",
    colorScheme: "light",
  });
  let come;
  const scripts = new Promise((go) => {
    come = go;
  });
  await page.route(/\.js$/, (route) => scripts.then(() => route.fallback()));
  await page.goto(base, { waitUntil: "commit" });
  await until(
    page,
    () =>
      document.querySelector(".footer-base") &&
      !document.documentElement.classList.contains("js") &&
      !document.documentElement.hasAttribute("data-ready"),
    null,
    "a page that waits too long for its scripts gives its motion up",
  );
  await groundIs(page, LIGHT, 1, "has its line before the scripts arrive");
  await roster(page, "claude-code");
  come();
  await ready(page);
  await groundIs(page, LIGHT, 0, "is clear at the top once the scripts are there");
  await nameOf(page, "codex").click();
  await roster(page, "codex");
  await toTop(page);
  const position = () =>
    page.locator(".site-nav").evaluate((nav) => getComputedStyle(nav).position);
  await page.getByRole("navigation", { name: "Main" }).locator("summary").first().press("Enter");
  assert.equal(await position(), "sticky", "a menu that is open leaves the bar where it is");
  await groundIs(page, LIGHT, 1, "has the page's white behind an open menu");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.scrollTo({ top: 2400, behavior: "instant" }));
  await groundIs(page, LIGHT, 1, "is white over a page that came late");
  // A slow visit and a fast reload must reserve the same scroll distance above the FAQ.
  // There is no fragment here to correct the browser's restored pixel position.
  const trackHeights = () =>
    page
      .locator("#factory, #remote")
      .evaluateAll((sections) => sections.map((el) => el.offsetHeight));
  const slow = await trackHeights();
  await page.reload();
  await ready(page);
  await page.evaluate(() => document.fonts.ready);
  assert.deepEqual(await trackHeights(), slow, "the two stories keep their scroll distance");
  assert.deepEqual(failures, []);
}

/** The pages beside the home page, in motion: one ghost lives on each, and one button is filled. */
async function others({ open, base }) {
  const { page, failures } = await open({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "no-preference",
  });
  await downloadLives(page, base);
  await railFollows(page, base);
  await placesTaken(page, base);
  await thanksGlad(page, base);
  for (const path of [
    "download",
    "features",
    "changelog",
    "plus",
    "plus/done",
    "privacy",
    "no-such-page",
  ]) {
    await page.goto(`${base}/${path}`);
    await ready(page);
    // The download page's own button is the only one it has, and the bar has none beside it.
    await oneFilled(page, `on /${path}`, path === "download" ? 0 : 1);
    await toTop(page);
    await hide(page, true);
    await eventually(page, async () => !(await pageStirs(page, 2 * REST)), `/${path} rests unseen`);
    await hide(page, false);
  }
  await zeroStrays(page, base);
  await linksMoved(page, base);
  assert.deepEqual(failures, []);
}

/** The page as it was printed: without scripts everything is there, and most of it still works. */
async function scriptless({ open, base }) {
  const { page, failures } = await open({
    viewport: { width: 1440, height: 1000 },
    javaScriptEnabled: false,
    colorScheme: "dark",
  });
  for (const path of ["bots", "compare", "from/conductor"]) {
    await page.goto(`${base}/${path}`);
    assert.ok(await page.locator("main h1").isVisible());
    assert.ok(await sideways(page));
  }
  await page.goto(base);
  await homeAppearance(page, DARK);
  await page.emulateMedia({ colorScheme: "light" });
  await homeAppearance(page, LIGHT);
  assert.equal(await page.locator(".footer-top").getAttribute("href"), "#main");
  assert.equal(await page.locator("#faq summary:visible").count(), 14);
  assert.equal(await page.locator("details.faq-item[open]").count(), 1);
  await opened(page);
  await checkOpening(page);
  // Scroll-linked ink follows the reader without a script; a script is waited for nowhere.
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await waiting(page), [], "nothing waits for a script to arrive");
  assert.equal(
    await page.locator("main :is(.replay, .chapter-again, .r-again):visible").count(),
    0,
    "nothing offers what it cannot do",
  );
  await answerWaits(page);
  for (const width of [1440, 390]) {
    await resize(page, width, 1000);
    await roster(page, "claude-code");
    assert.ok(await sideways(page), `without scripts it scrolls sideways at ${width}px`);
  }
  await resize(page, 1440, 1000);
  await nameOf(page, "grok").click();
  await roster(page, "grok");
  await chaptersStand(page);

  await checkOpening(page);
  await featureIndex(page);
  await page.locator(".close-files > summary").click();
  await page.locator(".close .installers").waitFor();
  await installersLinked(page);
  await resize(page, 390, 844);
  await checkOpening(page);
  await toTop(page);
  await page.locator(".nav-menu-button").click();
  assert.equal(
    await page.locator(".nav-sheet").evaluate((sheet) => sheet.offsetWidth),
    await page.evaluate(() => window.innerWidth),
  );
  await page.locator(".nav-sheet summary").first().click();
  await page.locator('.nav-sheet a[href="/#faq"]').click();
  await page.waitForURL("**/#faq");
  const title = await page.locator("#faq-title").boundingBox();
  assert.ok(title.y >= 0 && title.y + title.height <= 844, "Questions are in view");
  const sheet = await page.locator(".nav-sheet").boundingBox();
  assert.ok(sheet.y + sheet.height < 0, "the open menu has scrolled away");
  await page.goto(`${base}/features`);
  await filmFits(page, "on a phone without scripts");
  await filmStands(page);
  await resize(page, 1440, 1000);
  await filmStands(page);
  // Two pages cannot do anything without scripts, and say so.
  for (const path of ["admin", "remote"]) {
    await page.goto(`${base}/${path}`);
    await page.getByText(/This page needs JavaScript/).waitFor();
    assert.equal(await page.locator(".script-loading").isVisible(), false, path);
  }
  for (const [scheme, colour] of [
    ["dark", DARK],
    ["light", LIGHT],
  ]) {
    await page.emulateMedia({ colorScheme: scheme });
    assert.equal(
      await page.locator(".remote").evaluate((el) => getComputedStyle(el).backgroundColor),
      colour,
      `the phone's page before it knows a computer follows a ${scheme} system`,
    );
  }
  await page.goto(`${base}/download`);
  // Without scripts the page names every system, and every installer once one is published.
  for (const system of ["Windows", "macOS", "Linux"])
    await page.getByRole("heading", { name: system, exact: true }).waitFor();
  await installersLinked(page);
  // And a page that is not there says so without one.
  await page.goto(`${base}/no-such-page`);
  await page
    .getByRole("heading", { level: 1, name: "This page does not exist. It may have moved." })
    .waitFor();
  assert.deepEqual(failures, []);
}

/** No pass takes this long, on the slowest of GitHub's Macs either. One that does hangs. */
const LONGEST = 5 * 60_000;
const hangs = (what) =>
  new Promise((_, fail) => {
    setTimeout(() => fail(new Error(`${what} hangs`)), LONGEST).unref();
  });

const ENGINES = { chromium, webkit, firefox };
/** The page as it stands, and the page as it moves: a step each in CI, about as long as each other. */
const HALVES = {
  looks: { still, phone, pages, sizes, windows, scriptless },
  moves: { moving, stories, film, glide, waking, others },
};
const PASSES = { ...HALVES.looks, ...HALVES.moves };
/**
 * What Chromium is started with for a pass. On the long walks of `windows` it locks up in one round of
 * eight on GitHub's Linux machines, and in one of fifty with this switch, Chromium's own for tests:
 * each frame is done before the next one begins. Those pages stand still, so nothing they show depends
 * on it. What a page that still falls silent asks for is in `windows`.
 */
const STARTED_WITH = { windows: ["--run-all-compositor-stages-before-draw"] };
const [engineAsked, passAsked] = process.argv.slice(2);
assert.ok(!engineAsked || ENGINES[engineAsked], `no such engine: ${engineAsked}`);
assert.ok(!passAsked || PASSES[passAsked] || HALVES[passAsked], `no such pass: ${passAsked}`);

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
await mkdir(artifacts, { recursive: true });
try {
  for (const [name, engine] of Object.entries(ENGINES)) {
    if (engineAsked && engineAsked !== name) continue;
    for (const [pass, run] of Object.entries(HALVES[passAsked] ?? PASSES)) {
      if (PASSES[passAsked] && passAsked !== pass) continue;
      const browser = await engine.launch({
        headless: true,
        ...(name === "chromium" && { args: STARTED_WITH[pass] }),
      });
      const began = Date.now();
      const pages = [];
      /** A page of its own, which may ask no other server for anything and must report no error. */
      const open = async (options) => {
        const context = await browser.newContext({
          viewport: { width: 1440, height: 1000 },
          ...options,
          // Playwright's Firefox has touch, and no phone's viewport.
          ...(name === "firefox" && { isMobile: undefined }),
        });
        const page = await context.newPage();
        pages.push(page);
        const failures = [];
        page.on("pageerror", (error) => failures.push(error.message));
        // Any error counts, a failed hydration's included; the 404 page's own status is not one.
        page.on("console", (message) => {
          if (message.type() === "error" && !/status of 404/.test(message.text()))
            failures.push(message.text());
        });
        await page.route("**/*", (route) =>
          route.request().url().startsWith(base) ? route.continue() : route.abort(),
        );
        return { page, failures };
      };
      try {
        await Promise.race([run({ open, base, name }), hangs(`${name} ${pass}`)]);
        console.log(`${name} ${pass}: passed in ${Math.round((Date.now() - began) / 1000)} s`);
      } catch (error) {
        for (const [at, page] of pages.entries())
          await page
            .screenshot({ path: join(artifacts, `${name}-${pass}-failed${at || ""}.png`) })
            .catch(() => undefined);
        throw error;
      } finally {
        await browser.close();
      }
    }
  }
} finally {
  await new Promise((resolve) => server.close(resolve));
}
