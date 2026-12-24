// The built site in owned headless browsers. Requests to anything but the local server are refused.
// Every pass in both engines, one after another; `browser.mjs webkit moving` runs one by itself.
import assert from "node:assert/strict";
import { access, mkdir, readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { chromium, webkit } from "playwright";
import {
  answerCarried,
  answerWaits,
  bring,
  ghostComes,
  ghostElsewhere,
  ghostFollows,
  ghostsRest,
  handoffTurns,
  headingClear,
  scenesPlay,
  scenesRest,
  themesTurn,
  until,
} from "./drawn.mjs";

/** The site is white under both system appearances, and has one dark part. */
const PAGE = "rgb(255, 255, 255)";
const NIGHT = "rgb(8, 9, 11)";
const pageColour = (page) => page.evaluate(() => getComputedStyle(document.body).backgroundColor);

// Graphite settles a control's colours over 300ms when its state changes; audit the settled page.
// Two frames later: WebKit calls a transition finished before it has drawn its end. A page without
// scripts has no frames to ask for.
const settled = async (page) => {
  await until(
    page,
    () => document.getAnimations().every((animation) => !(animation instanceof CSSTransition)),
    null,
    "the page settles",
  );
  await page.evaluate(
    () =>
      document.documentElement.hasAttribute("data-ready") &&
      new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
  );
};
const ready = (page) =>
  page.waitForFunction(() => document.documentElement.hasAttribute("data-ready"));

const audit = async (page, where, include) => {
  let builder = new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa"]);
  if (include) builder = builder.include(include);
  const axe = await builder.analyze();
  assert.deepEqual(
    axe.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => n.target) })),
    [],
    where,
  );
};

/** Loaded and decoded. WebKit refuses a decode asked for before a lazy picture starts to load. */
async function decoded(photo) {
  await until(photo.page(), (el) => el.complete, await photo.elementHandle(), "a picture loads");
  await photo.evaluate((el) => el.decode());
}

/**
 * Another size for a page that is open, and its pictures along with it. One that has a file for
 * phones keeps its old shape until the file for the new width is in, and a lazy one asks for it only
 * once it is near: on a slow machine the page then moved between a press and its release. A page
 * opened at a width has every picture's place from the start.
 */
async function resize(page, width, height = 900) {
  await page.setViewportSize({ width, height });
  await until(
    page,
    () =>
      [...document.querySelectorAll("picture > source")].every((source) => {
        const photo = source.parentElement.querySelector("img");
        photo.loading = "eager";
        const file = matchMedia(source.media).matches ? source.srcset : photo.getAttribute("src");
        return photo.complete && photo.currentSrc.endsWith(file);
      }),
    null,
    `the pictures for ${width}px`,
  );
}

const toTop = (page) => page.evaluate(() => window.scrollTo({ top: 0, behavior: "instant" }));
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

/**
 * The opening: its second line and the app stand in the middle of the page, the ghost stands
 * between that line's two words without touching either, and the one button is on the screen.
 */
async function checkOpening(page) {
  const seen = await page.evaluate(() => {
    const bounds = (selector) => document.querySelector(selector).getBoundingClientRect();
    const one = bounds(".hero-left");
    const word = bounds(".hero-right");
    const ghost = bounds(".hero-ghost > .g-ghost");
    const app = bounds(".hero-window .app");
    const page = document.documentElement.clientWidth;
    return {
      middle: [(one.left + word.right - page) / 2, (app.left + app.right - page) / 2],
      gaps: [ghost.left - one.right, word.left - ghost.right],
      margin: app.left,
      below: window.innerHeight - bounds(".hero-actions .btn-primary").bottom,
    };
  });
  const label = JSON.stringify(seen);
  assert.ok(
    seen.middle.every((off) => Math.abs(off) < 1),
    `the opening is centered ${label}`,
  );
  assert.ok(
    seen.gaps.every((gap) => gap > 4),
    `the ghost has room ${label}`,
  );
  assert.ok(seen.margin >= 19, `the app keeps to the page's margin ${label}`);
  assert.ok(seen.below > 0, `the button is on the first screen ${label}`);
}

async function checkButtonMotion(page, reduced) {
  const button = page.locator(".hero-actions .btn-primary");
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
  await settled(page);
  assert.deepEqual(await button.boundingBox(), rest);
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

/** The opening has played: the words have come up and the ghost has come down between them. */
const opened = (page) =>
  until(
    page,
    () =>
      document
        .querySelector(".hero-title")
        .getAnimations({ subtree: true })
        .every((animation) => animation.playState !== "running"),
    null,
    "the opening has played",
  );

/* ---------------------------------------------------------------------------------- the bar */

/** The bar's two buttons are ink and white, at rest and under the pointer. */
async function checkHeaderActions(page) {
  const buttons = page.locator(".nav-end > .btn");
  assert.equal(await buttons.count(), 2);
  for (const button of await buttons.all()) {
    for (const hover of [false, true]) {
      if (hover) await button.hover();
      else await page.mouse.move(0, 0);
      await settled(page);
      const paint = await button.evaluate((el) => {
        const style = getComputedStyle(el);
        return [style.color, style.backgroundColor].join(" ");
      });
      const colors = [...paint.matchAll(/rgba?\((\d+), (\d+), (\d+)/g)];
      assert.ok(colors.length >= 2);
      for (const [, ...channels] of colors) {
        const spread = Math.max(...channels) - Math.min(...channels);
        assert.ok(spread < 24, `Header actions stay monochrome (${paint})`);
      }
    }
  }
  await page.mouse.move(0, 0);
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

/**
 * The bar stays at the top. At the page's top it has no ground of its own; it takes the page's white
 * once the page has moved, and the dark of the one dark part while it is over that.
 */
async function checkBar(page) {
  const main = page.getByRole("navigation", { name: "Main" });
  assert.deepEqual(await main.locator(":scope > a").allTextContents(), ["Changelog", "FAQ"]);
  const product = main.locator("summary").first();
  await product.press("Enter");
  assert.equal(await main.locator(".nav-group[open] a").count(), 6);
  assert.equal(await ground(page), `${PAGE} 1`, "an open menu has the page's white behind it");
  await page.keyboard.press("Escape");
  assert.equal(await main.locator("details[open]").count(), 0);
  await product.evaluate((el) => el.blur());
  await main.locator("summary").last().hover();
  await main.locator(".nav-panel:visible").waitFor();
  await page.mouse.move(0, 0);
  await main.locator(".nav-panel:visible").waitFor({ state: "hidden" });
  const bar = await page.locator(".site-nav").evaluate((nav) => {
    const { top, height } = nav.getBoundingClientRect();
    return { top, height, position: getComputedStyle(nav).position };
  });
  assert.deepEqual(bar, { top: 0, height: 64, position: "sticky" });
  await groundIs(page, PAGE, 0, "is clear at the page's top");
  await page.evaluate(() => window.scrollTo({ top: 2400, behavior: "instant" }));
  await groundIs(page, PAGE, 1, "is white over the page");
  assert.equal(
    await page.locator(".site-nav").evaluate((nav) => nav.getBoundingClientRect().top),
    0,
    "the bar is still at the top after a scroll",
  );
  // The opening's own button is out of sight, so the bar's is the one that is filled.
  await page.locator(".nav-cta.btn-primary").waitFor();
  await checkHeaderActions(page);
  await bring(page, "[data-night-span]");
  await groundIs(page, NIGHT, 1, "is dark over the dark part");
  await checkHeaderActions(page);
  await bring(page, "#shipped-title");
  await groundIs(page, PAGE, 1, "is white again after it");
  await toTop(page);
  await groundIs(page, PAGE, 0, "is clear again at the top");
  await page.locator(".nav-cta.btn-quiet").waitFor();
}

/* ------------------------------------------------------------------------------- the agents */

const AGENTS = [
  "claude-code",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "antigravity",
  "pi",
  "oh-my-pi",
  "hermes",
  "generic",
];
const agent = (page, id) => page.locator(`.name input[value="${id}"]`);
const nameOf = (page, id) => page.locator(`.name-tag:has([value="${id}"])`);
const chosen = (page) => page.locator(".name input:checked").getAttribute("value");

/** Ten names, each whole, on the page and large enough to press, and one with what belongs to it. */
async function roster(page, selected) {
  const group = page.getByRole("radiogroup", { name: "Agents Ghost runs" });
  assert.equal(await group.getByRole("radio").count(), AGENTS.length);
  assert.equal(await group.locator(".name:has(:checked) .name-more:visible").count(), 1);
  if (selected) assert.equal(await chosen(page), selected);
  // The names move along to let a mark in.
  await settled(page);
  assert.deepEqual(
    await group.locator(".name-tag").evaluateAll((names) => {
      const boxes = names.map((name) => name.getBoundingClientRect());
      return boxes.flatMap((b, i) => {
        const wrong = [
          (b.left < 0 || b.right > window.innerWidth + 0.5) && "is off the page",
          b.height < 44 && `is ${b.height}px high`,
          boxes.some(
            (a, j) =>
              i !== j &&
              a.right > b.left + 1 &&
              a.left < b.right - 1 &&
              a.bottom > b.top + 1 &&
              a.top < b.bottom - 1,
          ) && "stands over another",
        ].filter(Boolean);
        return wrong.map((what) => `${names[i].textContent} ${what}`);
      });
    }),
    [],
    "every agent can be reached",
  );
}

/** Every agent has its three pictures of the app and a line about it, and only the one in turn. */
async function agentsShown(page) {
  for (const id of AGENTS) {
    await nameOf(page, id).click();
    await settled(page);
    const more = page.locator(`.name:has([value="${id}"]) .name-more`);
    assert.equal(await page.locator(".name-more:visible").count(), 1, id);
    assert.ok((await more.locator("p").textContent()).length > 60, id);
    const photos = more.locator("img");
    assert.equal(await photos.count(), 3);
    for (const photo of await photos.all()) await whole(photo);
  }
  await nameOf(page, "claude-code").click();
}

/** A picture of the app is there, sharp on a fine screen, and says what it shows (or its neighbor does). */
async function whole(photo) {
  const source = await photo.getAttribute("src");
  await photo.scrollIntoViewIfNeeded();
  await decoded(photo);
  assert.deepEqual(
    await photo.evaluate((img) => ({
      sharp: img.naturalWidth >= img.width * 1.7,
      shape: img.naturalWidth === Number(img.getAttribute("width")),
      told: img.alt.length > 30 || (img.alt === "" && !!img.closest(".fan")),
    })),
    { sharp: true, shape: true, told: true },
    source,
  );
}

/* ------------------------------------------------------------------------------ the gallery */

const VIEWS = [
  "window",
  "browser",
  "terminal",
  "changes",
  "project",
  "environment",
  "dashboard",
  "appearance",
];
const nameIn = (page, view) => page.locator(`.views-names label:has([value="${view}"])`);

/** To the gallery, once the window has drawn back to its place in it. */
const toGallery = (page, share = 0.8) =>
  page.evaluate((share) => {
    const track = document.querySelector(".views-track");
    const run = Math.max(0, track.offsetHeight - window.innerHeight);
    const top = track.getBoundingClientRect().top + window.scrollY - 64;
    window.scrollTo({ top: top + (run && 64) + run * share, behavior: "instant" });
  }, share);

/** One picture stands in front, whole, with its words under it and nothing over either. */
async function inFront(page, id) {
  await settled(page);
  const view = page.locator(`.view[data-view="${id}"]`);
  await decoded(view.locator("img"));
  assert.deepEqual(
    await view.evaluate((node) => {
      const stage = node.closest(".views").getBoundingClientRect();
      const photo = node.querySelector("img").getBoundingClientRect();
      const words = node.querySelector(".view-note");
      const note = words.getBoundingClientRect();
      const names = document.querySelector(".views-names").getBoundingClientRect();
      const places = [0.04, 0.5, 0.96].flatMap((x) => [0.04, 0.5, 0.96].map((y) => [x, y]));
      return {
        whole:
          photo.left >= stage.left - 1 &&
          photo.right <= stage.right + 1 &&
          photo.top >= stage.top - 1 &&
          photo.bottom <= stage.bottom + 1,
        covered: places.filter(
          ([x, y]) =>
            !node.contains(
              document.elementFromPoint(photo.left + photo.width * x, photo.top + photo.height * y),
            ),
        ),
        words: getComputedStyle(words).opacity === "1" && note.top >= photo.bottom,
        clear: note.bottom <= names.top,
        others: [...document.querySelectorAll(".view-note")].filter(
          (each) => each !== words && getComputedStyle(each).visibility === "visible",
        ).length,
      };
    }),
    { whole: true, covered: [], words: true, clear: true, others: 0 },
    `${id} stands in front`,
  );
}

/** Eight pictures of the app: each can be brought forward by its name, by itself or by keyboard. */
async function gallery(page) {
  const group = page.getByRole("radiogroup", { name: "Explore the workspace" });
  const radio = (view) => group.locator(`input[value="${view}"]`);
  assert.equal(await group.getByRole("radio").count(), VIEWS.length + 1);
  await toGallery(page);
  for (const view of VIEWS) {
    await nameIn(page, view).click();
    assert.ok(await radio(view).isChecked(), view);
    await inFront(page, view);
  }
  await radio("appearance").press("ArrowUp");
  assert.ok(await radio("dashboard").isChecked());
  await inFront(page, "dashboard");
  await nameIn(page, "all").click();
  assert.ok(await radio("all").isChecked());
  await settled(page);
  assert.equal(await page.locator(".view-note:visible").count(), 0, "all are back in their places");
}

/** With scripts a press on a picture brings it forward, one more puts it back, and so does Escape. */
async function galleryPressed(page) {
  const group = page.getByRole("radiogroup", { name: "Explore the workspace" });
  const radio = (view) => group.locator(`input[value="${view}"]`);
  await toGallery(page);
  // It never stands quite still, so it is pressed where it is.
  const press = async () => {
    const box = await page.locator('.view[data-view="browser"] img').boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  await press();
  assert.ok(await radio("browser").isChecked(), "a picture that is pressed comes forward");
  await inFront(page, "browser");
  await press();
  assert.ok(await radio("all").isChecked(), "and goes back");
  await settled(page);
  await nameIn(page, "project").click();
  await radio("project").press("Escape");
  assert.ok(await radio("all").isChecked(), "Escape puts it back");
  await settled(page);
}

/** On a phone the pictures stand in a row that is pushed along, each with its words. */
async function galleryInRow(page) {
  await bring(page, ".views");
  assert.equal(await page.locator(".views-names").isVisible(), false);
  assert.equal(await page.locator(".view-note:visible").count(), VIEWS.length);
  const row = await page.locator(".views").evaluate((views) => {
    const boxes = [...views.querySelectorAll(".view")].map((view) => view.getBoundingClientRect());
    return {
      longer: views.scrollWidth > views.clientWidth * 3,
      apart: boxes.every((box, i) => i === 0 || box.left >= boxes[i - 1].right),
      level: boxes.every((box) => Math.abs(box.top - boxes[0].top) < 1),
      own: document.documentElement.scrollWidth <= window.innerWidth,
    };
  });
  assert.deepEqual(row, { longer: true, apart: true, level: true, own: true });
  // The keyboard can push it along too.
  if (await page.evaluate(() => document.documentElement.hasAttribute("data-ready")))
    assert.equal(await page.locator(".views").getAttribute("tabindex"), "0");
  for (const photo of await page.locator(".view img").all()) {
    await photo.scrollIntoViewIfNeeded();
    await decoded(photo);
  }
}

/* -------------------------------------------------------------------------------- the games */

/** Any frame of the jump can be picked, by pointer and by keyboard. */
async function inspectFrame(page) {
  const frames = page.locator(".reel input");
  assert.equal(await frames.count(), 4);
  await bring(page, ".reel");
  await frames.first().focus();
  if (!(await frames.first().isChecked())) await page.keyboard.press("Space");
  await page.keyboard.press("ArrowRight");
  assert.ok(await frames.nth(1).isChecked());
  await page.locator(".reel label").last().click();
  assert.ok(await frames.last().isChecked());
  assert.ok(
    await page
      .locator(".reel label")
      .evaluateAll((labels) => labels.every((label) => label.getBoundingClientRect().height >= 44)),
  );
}

/** Rooftop is started, paused, taken up again and closed, and the keyboard is where it was. */
async function playRooftop(page) {
  const demo = page.locator(".rooftop");
  await bring(page, ".rooftop");
  await demo.getByRole("button", { name: "Play Rooftop" }).press("Enter");
  const run = demo.getByRole("button", { name: "Start run" });
  await run.waitFor();
  await audit(page, "Rooftop waiting for input", ".rooftop");
  await run.press("Space");
  await demo.getByRole("button", { name: "Pause" }).click();
  await demo.getByRole("button", { name: "Resume" }).waitFor();
  await demo.getByText(/^Paused\./).waitFor();
  await demo.getByRole("button", { name: "Close game" }).click();
  await demo.locator(".rooftop-play:focus").waitFor();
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
 * (a box of its own over or under it); a link in running text keeps to its line, and the link that
 * skips to the content is the keyboard's.
 */
const tooSmall = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("button, a[href], label, summary")]
      .filter(
        (one) =>
          one.checkVisibility({ visibilityProperty: true }) &&
          !one.closest("[aria-hidden=true], .skip") &&
          !(one.matches("a") && getComputedStyle(one).display === "inline"),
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
 * What would still wait for a script or a scroll to be seen. The request that waits for an answer
 * (.answer) has not had it, and where the ghost was in the jump (.level-was) is faint for good.
 */
const waiting = (page, kinds = "[data-reveal], .word-in, .ink, [data-part]") =>
  page.evaluate(
    (kinds) =>
      [...document.querySelectorAll(kinds)]
        .filter((element) => !element.closest(".answer"))
        .filter((element) => {
          const opacity = Number.parseFloat(getComputedStyle(element).opacity);
          return opacity < (element.matches(".level-was") ? 0.1 : 1);
        })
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
const artifacts = fileURLToPath(new URL("../../../target/web-checks/", import.meta.url));

/* -------------------------------------------------------------------------------- the passes */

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
  // The site is always white: pinned on the root, with no switch and nothing read from storage.
  await page.addInitScript(() => localStorage.setItem("auracode-appearance", "dark"));
  await page.goto(base);
  await ready(page);
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  assert.equal(await page.getByLabel("Appearance").count(), 0);
  assert.equal(await pageColour(page), PAGE);
  await checkOpening(page);
  await checkBar(page);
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
  // One statement opens the page, its words in the markup, with one thing to do and one line.
  await page.getByRole("heading", { level: 1, name: "Many agents. One window." }).waitFor();
  await toTop(page);
  assert.equal(await page.locator(".hero-actions a:visible").count(), 1);
  assert.equal(await page.locator(".hero-actions .btn-primary").getAttribute("href"), "/download");
  assert.match(
    await page.locator(".byo .sr-only").textContent(),
    /^Bring your own subscription: (?:[\w ]+, )+[\w ]+\.$/,
  );
  assert.equal(await page.locator(".plan[data-now]").count(), 0, "the sentence stands by itself");
  assert.equal(await page.locator(".announcement").getAttribute("href"), "/#shipped");
  // Three releases at least: the newest two wait for their signed installers (Shipped.tsx).
  const releases = await page.locator(".release").count();
  assert.ok(releases >= 3);
  const changes = await page
    .locator(".release a")
    .evaluateAll((links) => links.map((link) => link.getAttribute("href")));
  assert.equal(changes.length, releases);
  for (const href of changes) assert.match(href, /^\/changelog#change-\d+$/);
  assert.equal(await page.locator("#faq summary:visible").count(), 10);
  assert.deepEqual(await page.locator("#faq h3").allTextContents(), [
    "Getting started",
    "Working with agents",
    "Privacy and security",
  ]);
  assert.equal(await page.locator("#faq .text-link").getAttribute("href"), "/privacy");
  assert.equal(await page.locator(".close .btn-primary").count(), 1);
  assert.equal(await page.locator(".library li").count(), 11);
  assert.equal(await page.locator(".night-card").count(), 3);
  assert.equal(
    await page.locator(".night-in").evaluate((part) => getComputedStyle(part).backgroundColor),
    NIGHT,
  );
  await travel(page);
  await toTop(page);
  await settled(page);
  await audit(page, "the home page");
  // This Windows WebKit harness does not expose OS full-keyboard-access settings.
  // Chromium verifies Tab order; WebKit verifies the same link's explicit focus and activation.
  if (name === "webkit") await page.getByRole("link", { name: "Skip to content" }).focus();
  else await page.keyboard.press("Tab");
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), "Skip to content");
  await page.keyboard.press("Enter");
  assert.equal(new URL(page.url()).hash, "#main");
  await page.evaluate(() => document.activeElement?.blur());

  // The names, by pointer and by keyboard: a hand on one gives it its turn, and a press keeps it.
  await bring(page, "#agents");
  await roster(page, "claude-code");
  await nameOf(page, "hermes").hover();
  await roster(page, "hermes");
  await agent(page, "hermes").press("ArrowRight");
  await roster(page, "generic");
  await nameOf(page, "codex").click();
  await roster(page, "codex");
  await page.mouse.move(0, 0);
  await agentsShown(page);

  // Every picture: thirty of the agents' themes, eight of the workspace and the game's still.
  assert.equal(await page.locator("main img").count(), 30 + VIEWS.length + 1);
  const annotation = page.locator('.view[data-view="browser"]');
  assert.match(
    await annotation.locator("img").getAttribute("alt"),
    /Annotate.*Cadence.*hover.*Download/,
  );
  assert.match(await annotation.locator(".view-note").textContent(), /Click Annotate/);
  for (const photo of await page.locator(".view img").all()) await whole(photo);
  assert.deepEqual(
    await page.locator("main img:not(.shot img)").evaluateAll((all) => all.map((img) => img.alt)),
    [""],
    "the game's still is for the eye",
  );
  assert.equal(await page.locator("canvas").count(), 0);
  assert.deepEqual(await page.getByRole("button", { name: /pause|play/i }).allTextContents(), [
    "Play Rooftop",
  ]);

  // Nothing waits unseen, and nothing moves: every part has its ghost, and every scene its end.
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
  await scenesRest(page);
  await answerWaits(page);
  await handoffTurns(page);
  await themesTurn(page);
  await inspectFrame(page);
  await playRooftop(page);
  assert.equal(await page.locator("canvas").count(), 0);
  await gallery(page);
  await galleryPressed(page);
  await nameIn(page, "changes").click();
  await inFront(page, "changes");
  await audit(page, "a picture in front", ".features");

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
  await page.locator(".close summary").click();
  await page.locator(".systems").waitFor();
  await installersLinked(page);
  await settled(page);
  await audit(page, "every installer", ".close");
  // The stored value is left as it was: the site keeps no appearance of its own.
  assert.equal(await page.evaluate(() => localStorage.getItem("auracode-appearance")), "dark");
  assert.deepEqual(failures, []);
}

/** The home page on phones: the same, one thing under another, with its menu. */
async function phone({ open, base, name }) {
  const { page, failures } = await open({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
    reducedMotion: "reduce",
    colorScheme: "dark",
  });
  await page.goto(base);
  await ready(page);
  await checkOpening(page);
  assert.ok(await sideways(page), "the home page scrolls sideways at 390px");
  // Before any picture of the whole page: Playwright's takes the finger away from a phone.
  assert.deepEqual(await tooSmall(page), [], "small for a finger");
  // A measure in ch used to change by a line when the page's face arrived on a slow phone.
  const moved = await page.locator(".byo").evaluate((lead) => {
    const app = document.querySelector(".hero-window");
    const top = () => app.getBoundingClientRect().top + window.scrollY;
    const loaded = top();
    lead.style.fontFamily = "system-ui";
    const fallback = top();
    lead.style.removeProperty("font-family");
    return Math.abs(loaded - fallback);
  });
  assert.ok(moved < 1, "the app stays in place when the line over it changes font");
  await roster(page, "claude-code");
  await nameOf(page, "cursor").click();
  await roster(page, "cursor");
  await galleryInRow(page);
  await themesTurn(page);
  await handoffTurns(page);
  await ghostsRest(page, await (await page.request.get(base)).text());
  await travel(page);
  await toTop(page);
  await page.screenshot({ path: join(artifacts, `${name}-phone.png`), fullPage: true });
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
  assert.deepEqual(await menu.locator(":scope > a").allTextContents(), [
    "Changelog",
    "FAQ",
    "GitHub",
  ]);
  await menu.locator("summary").first().click();
  assert.equal(await menu.getByRole("link", { name: "Features" }).count(), 1);
  await menu.locator("summary").first().click();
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
  assert.deepEqual(cover, { colour: PAGE, foot: true, covers: true }, "the menu covers the page");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "hidden" });
  assert.equal(await page.locator(".nav-menu-button:focus").count(), 1);
  // Focus beyond the sheet must reveal the page underneath. WebKit here skips links on Tab.
  await button.click();
  await page.locator(".nav-sheet > .btn").focus();
  if (name === "webkit") await page.locator(".hero-actions .btn-primary").focus();
  else await page.keyboard.press("Tab");
  assert.equal(await page.locator(".nav-menu[open]").count(), 0);
  assert.equal(await page.locator("main :focus").count(), 1);
  // A link to a part of this page closes the menu and goes there.
  await button.click();
  await menu.getByRole("link", { name: "FAQ" }).click();
  await menu.waitFor({ state: "hidden" });
  assert.equal(new URL(page.url()).hash, "#faq");
  await toTop(page);

  // The narrowest phones still in use: nothing may scroll sideways at 320px either.
  await resize(page, 320, 640);
  assert.ok(await sideways(page), "the home page scrolls sideways at 320px");
  assert.ok(
    await page
      .locator(".hero-title")
      .evaluate(
        (el) => el.offsetHeight <= 2 * Number.parseFloat(getComputedStyle(el).lineHeight) + 2,
      ),
    "the statement keeps to two lines",
  );
  await roster(page);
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
      const column = element.closest(".wrap, .close-ring");
      return element.scrollWidth <= column.clientWidth;
    });
    assert.ok(fits, `fits with enlarged text: ${await title.textContent()}`);
  }
  assert.deepEqual(failures, []);
}

/** The pages beside the home page, at the narrowest width. */
async function pages({ open, base, name }) {
  const { page, failures } = await open({
    viewport: { width: 320, height: 640 },
    reducedMotion: "reduce",
    colorScheme: "dark",
  });
  const holds = async (what) => {
    assert.equal(await pageColour(page), PAGE, what);
    assert.ok(await sideways(page), `${what} scrolls sideways at 320px`);
    await settled(page);
    await audit(page, what);
  };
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
  await page.locator(".month-menu summary").click();
  const monthLink = page.locator(".month-menu a").nth(1);
  // The URL changes first. Wait for the router to finish positioning its destination.
  const belowBar = () =>
    until(
      page,
      () => {
        const top = document.getElementById(location.hash.slice(1))?.getBoundingClientRect().top;
        return top >= 56 && top < 260;
      },
      null,
      "the month comes in under the bar",
    );
  await monthLink.press("Enter");
  await page.waitForURL(/#month-\d{4}-\d{2}$/);
  await belowBar();
  const month = page.locator(".release-month h2").nth(1);
  assert.ok(await month.evaluate((heading) => document.activeElement === heading), "month focus");
  await page.locator(".month-return").nth(1).click();
  await page.waitForURL(/#months$/);
  await belowBar();
  await monthLink.click();
  await page.waitForURL(/#month-\d{4}-\d{2}$/);
  await belowBar();
  // The Ghost Plus pages, which the Worker serves only where accounts are on: the two plans,
  // and where Stripe's Checkout comes back to. Both hold at the narrowest width.
  await page.goto(`${base}/plus`);
  await page.getByRole("heading", { name: "Ghost Plus.", exact: true }).waitFor();
  assert.equal(await page.locator(".plans thead th").count(), 2);
  assert.equal(await page.locator(".plans tbody tr:last-child td").count(), 2);
  await holds("the Ghost Plus page");
  await page.setViewportSize({ width: 768, height: 900 });
  const prices = await page
    .locator(".plans tbody tr:last-child td")
    .evaluateAll((prices) => prices.map((price) => price.getBoundingClientRect().top));
  assert.equal(prices[0], prices[1], "plan prices line up");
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

/** Nothing that goes on for ever runs where nobody can see it. */
async function loopsHeld(page, where) {
  const running = () =>
    page.evaluate(() =>
      document
        .getAnimations()
        .filter(
          ({ playState, timeline, effect }) =>
            playState === "running" &&
            timeline === document.timeline &&
            effect?.getComputedTiming().iterations === Number.POSITIVE_INFINITY,
        )
        .filter(({ effect: { target } }) => {
          if (document.documentElement.hasAttribute("data-hidden")) return true;
          const { top, bottom } = (target.closest("[data-zone]") ?? target).getBoundingClientRect();
          return bottom < 0 || top > window.innerHeight;
        })
        .map(({ animationName, effect }) => `${animationName} on ${effect.target.className}`),
    );
  const patience = Date.now() + 5000;
  let left = await running();
  while (left.length && Date.now() < patience) {
    await page.waitForTimeout(100);
    left = await running();
  }
  assert.deepEqual(left, [], where);
}

/**
 * Opens the home page in motion. A page whose scripts have not come alive four seconds after its
 * first one ran gives up its motion (the root loses "js") and shows everything whole. A starved
 * machine can do that to one load, and these passes are about the motion: it loads again until the
 * page has kept it. A page that is late three times running is late for its readers too, and fails.
 */
async function comeAlive(page, base) {
  await page.goto(base);
  let kept = false;
  for (let load = 0; load < 3 && !kept; load += 1) {
    if (load > 0) await page.reload();
    await ready(page);
    kept = await page.evaluate(() => document.documentElement.classList.contains("js"));
  }
  assert.ok(kept, "the page's scripts come alive in time for it to keep its motion");
  await page.locator("main[data-thread]").waitFor();
}

/**
 * The home page in motion, under a system that asks for dark: it is white all the same, one ghost
 * goes along with the reader, and every part plays by itself and does what it is told.
 */
async function moving({ open, base, name }) {
  const { page, failures } = await open({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "no-preference",
    colorScheme: "dark",
  });
  const asked = [];
  page.on("request", (request) => asked.push(request.url()));
  await comeAlive(page, base);
  assert.equal(await pageColour(page), PAGE);
  assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  await page.screenshot({ path: join(artifacts, `${name}-moving-top.png`) });
  await checkButtonMotion(page, false);
  assert.ok(!asked.some((url) => /rooftop-game/.test(url)), "the game waits until it is near");
  // The plans roll through the sentence by themselves and hold under the pointer.
  await page.locator(".plan[data-now]").waitFor();
  await page.locator(".byo").hover();
  const plan = await page.locator(".plan[data-now]").textContent();
  await page.waitForTimeout(3000);
  assert.equal(await page.locator(".plan[data-now]").textContent(), plan, "a plan holds");
  await page.mouse.move(0, 0);
  // No word touches the ghost, whatever the width, before and after a scroll.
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
  const last = page.locator(".release").last();
  assert.equal(await last.getAttribute("data-revealed"), null, "it waits below the window");
  await last.locator("a").evaluate((link) => link.focus({ preventScroll: true }));
  assert.equal(await last.getAttribute("data-revealed"), "", "a block that takes focus arrives");
  await page.evaluate(() => document.activeElement.blur());

  // The names take turns by themselves; a hand holds one, and a press keeps it.
  await bring(page, "#all-agents");
  await until(
    page,
    () => document.querySelector(".name input:checked").value !== "claude-code",
    null,
    "the next name takes its turn",
  );
  await nameOf(page, "opencode").hover();
  await page.waitForTimeout(3200);
  assert.equal(await chosen(page), "opencode", "a name holds under the pointer");
  await page.mouse.move(0, 0);
  await until(
    page,
    () => document.querySelector(".name input:checked").value !== "opencode",
    null,
    "the turn goes on",
  );
  await nameOf(page, "pi").click();
  await page.mouse.move(0, 0);
  await page.waitForTimeout(3200);
  assert.equal(await chosen(page), "pi", "a name that was pressed stays");

  await ghostFollows(page);
  await scenesPlay(page);
  await answerCarried(page);
  await handoffTurns(page);
  await themesTurn(page);
  await inspectFrame(page);

  // Rooftop plays a run by itself while it is on the screen, and is played.
  await bring(page, ".rooftop");
  await page.locator(".rooftop canvas[data-on]").waitFor();
  const at = await page
    .locator(".rooftop-head")
    .evaluate((head) => head.style.getPropertyValue("--at"));
  await until(
    page,
    (at) => document.querySelector(".rooftop-head").style.getPropertyValue("--at") !== at,
    at,
    "the run goes on by itself",
  );
  await playRooftop(page);
  await page.locator(".rooftop canvas[data-on]").waitFor();

  // A name that is picked while the window still fills the stage takes the page on to where the
  // pictures stand; the keyboard sees the names it is on.
  await toGallery(page, 0.1);
  const before = await page.evaluate(() => window.scrollY);
  const names = page.locator(".views-names");
  await names.locator("input").first().focus();
  await page.keyboard.press("ArrowRight");
  await until(
    page,
    () => Number.parseFloat(getComputedStyle(document.querySelector(".views-names")).opacity) === 1,
    null,
    "the names are there for the keyboard",
  );
  await inFront(page, "window");
  const run = await page
    .locator(".views-track")
    .evaluate((track) => track.offsetHeight - window.innerHeight);
  if (run > 200)
    assert.ok((await page.evaluate(() => window.scrollY)) > before, "the page goes on to them");
  await gallery(page);
  await galleryPressed(page);

  await travel(page);
  assert.ok(await sideways(page), "the moving home page scrolls sideways at its foot");
  await arrived(page);
  await settled(page);
  // A scene that was left while it played waits for the reader to come back.
  assert.deepEqual(
    await waiting(page, "[data-reveal], .word-in, .ink"),
    [],
    "nothing is left unseen",
  );

  assert.deepEqual(failures, []);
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
  for (const width of [2560, 1440, 1024, 768, 390, 320]) {
    await resize(page, width);
    await toTop(page);
    await ghostComes(page, ".hero-ghost");
    await roster(page);
    assert.ok(await sideways(page), `the moving home page scrolls sideways at ${width}px`);
    for (const heading of ["#handoff-title", "#games-title", "#shipped-title", "#close-title"])
      await headingClear(page, heading);
    if (width < 768) await galleryInRow(page);
  }
  await resize(page, 390, 844);
  await toTop(page);
  await ghostComes(page, ".hero-ghost");
  await page.screenshot({ path: join(artifacts, `${name}-moving-phone.png`) });
  await chooseSecond(page, ".faq-item", 105);

  await resize(page, 1440);
  await travel(page);
  await arrived(page);
  await page.mouse.move(0, 0);
  // What is out of sight holds its endless loops, and so does the whole page in a hidden tab.
  await loopsHeld(page, "loops out of the window, at the page's foot");
  const hide = (hidden) =>
    page.evaluate((hidden) => {
      if (hidden)
        Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      else delete document.hidden;
      document.dispatchEvent(new Event("visibilitychange"));
      return document.documentElement.hasAttribute("data-hidden");
    }, hidden);
  await bring(page, ".close-actions");
  assert.equal(await hide(true), true);
  await loopsHeld(page, "loops in a hidden tab");
  assert.equal(await hide(false), false);
  await until(
    page,
    () =>
      document
        .querySelector(".ring-wheel")
        .getAnimations({ subtree: true })
        .some((animation) => animation.playState === "running"),
    null,
    "the agents go round again",
  );
  await toTop(page);
  await loopsHeld(page, "loops out of the window, at the page's top");
  await settled(page);
  await audit(page, "the home page with motion");
  await bring(page, ".close-actions");
  await page.screenshot({ path: join(artifacts, `${name}-moving-end.png`) });

  // Somebody asks for less motion while all of it moves: it stops, whole.
  await toTop(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForFunction(
    () => !document.getAnimations().some((animation) => animation.playState === "running"),
    null,
    { timeout: 1500 },
  );
  await ghostsRest(page, await (await page.request.get(base)).text());
  assert.deepEqual(await waiting(page), [], "nothing waits unseen once it is still");
  assert.equal(await page.locator("canvas").count(), 0);
  assert.deepEqual(failures, []);
}

/**
 * A glide reaches the part it set out for, and the page then stands. On a page just opened the
 * blocks on the way arrive as the glide passes them, rising into place by transform. WebKit's
 * scroll anchoring followed such a block as if the layout had moved: it crept the page after it
 * stopped and ended a glide part of the way, until the page opted out of anchoring (base.css). On
 * macOS that needed a pointer in the page, so there is one. Then the other pages, in motion.
 */
async function glide({ open, base }) {
  const { page, failures } = await open({
    viewport: { width: 1440, height: 900 },
    reducedMotion: "no-preference",
  });
  await comeAlive(page, base);
  await page.mouse.move(40, 450);
  await page.mouse.move(0, 0);
  const rested = await glideTo(page, ".shipped-list");
  await toTop(page);
  await bring(page, ".shipped-list");
  const listAt = await page.evaluate(() => Math.round(window.scrollY));
  assert.ok(Math.abs(listAt - rested) <= 2, `the glide lands on the list: ${rested}, ${listAt}`);
  await ghostElsewhere(page, base);
  // On the page of the plans, a hand on the free one leaves as many ghosts as it has places for.
  await page.goto(`${base}/plus`);
  await ready(page);
  const lit = () =>
    page
      .locator(".place")
      .evaluateAll((all) => all.filter((one) => getComputedStyle(one).opacity === "1").length);
  await until(
    page,
    () =>
      [...document.querySelectorAll(".place")].every(
        (one) => getComputedStyle(one).opacity === "1",
      ),
    null,
    "every place has its ghost",
  );
  assert.equal(await lit(), 25);
  await page.locator('.plans td[data-plan="free"]').first().hover();
  await settled(page);
  assert.equal(await lit(), 2);
  assert.deepEqual(failures, []);
}

/** The page as it was printed: without scripts everything is there, and most of it still works. */
async function scriptless({ open, base }) {
  const { page, failures } = await open({
    viewport: { width: 1440, height: 1000 },
    javaScriptEnabled: false,
    colorScheme: "dark",
  });
  await page.goto(base);
  assert.equal(await pageColour(page), PAGE, "white needs no script, under a dark system");
  assert.equal(await page.locator(".footer-top").getAttribute("href"), "#main");
  assert.equal(await page.locator("#faq summary:visible").count(), 10);
  assert.equal(await page.locator("details.faq-item[open]").count(), 1);
  await opened(page);
  await checkOpening(page);
  assert.equal(await page.locator("canvas").count(), 0);
  // Scroll-linked ink follows the reader without a script; a script is waited for nowhere.
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await waiting(page), [], "nothing waits for a script to arrive");
  assert.equal(
    await page.locator(".replay:visible").count(),
    0,
    "nothing offers what it cannot do",
  );
  assert.equal(await page.locator(".rooftop-screen img").isVisible(), true);
  assert.equal(await page.getByRole("button", { name: "Play Rooftop" }).isVisible(), false);
  for (const width of [1440, 390]) {
    await resize(page, width, 1000);
    await roster(page, "claude-code");
    assert.ok(await sideways(page), `without scripts it scrolls sideways at ${width}px`);
  }
  await resize(page, 1440, 1000);
  await nameOf(page, "grok").click();
  await roster(page, "grok");
  await handoffTurns(page);
  await themesTurn(page, false);
  await inspectFrame(page);
  await gallery(page);
  await page.locator(".close summary").click();
  await page.locator(".systems").waitFor();
  await installersLinked(page);
  await resize(page, 390, 844);
  await galleryInRow(page);
  await toTop(page);
  await page.locator(".nav-menu-button").click();
  assert.equal(
    await page.locator(".nav-sheet").evaluate((sheet) => sheet.offsetWidth),
    await page.evaluate(() => window.innerWidth),
  );
  await page.locator(".nav-sheet summary").first().click();
  await page.locator('.nav-sheet a[href="/#features"]').click();
  await page.waitForURL("**/#features");
  const title = await page.locator("#features-title").boundingBox();
  assert.ok(title.y >= 0 && title.y + title.height <= 844, "Features is in view");
  const sheet = await page.locator(".nav-sheet").boundingBox();
  assert.ok(sheet.y + sheet.height < 0, "the open menu has scrolled away");
  // Two pages cannot do anything without scripts, and say so.
  for (const path of ["admin", "remote"]) {
    await page.goto(`${base}/${path}`);
    await page.getByText(/This page needs JavaScript/).waitFor();
    assert.equal(await page.locator(".script-loading").isVisible(), false, path);
  }
  for (const [scheme, colour] of [
    ["dark", NIGHT],
    ["light", PAGE],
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

const ENGINES = { chromium, webkit };
const PASSES = { still, phone, pages, moving, sizes, glide, scriptless };
const [engineAsked, passAsked] = process.argv.slice(2);
assert.ok(!engineAsked || ENGINES[engineAsked], `no such engine: ${engineAsked}`);
assert.ok(!passAsked || PASSES[passAsked], `no such pass: ${passAsked}`);

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const base = `http://127.0.0.1:${server.address().port}`;
await mkdir(artifacts, { recursive: true });
try {
  for (const [name, engine] of Object.entries(ENGINES)) {
    if (engineAsked && engineAsked !== name) continue;
    for (const [pass, run] of Object.entries(PASSES)) {
      if (passAsked && passAsked !== pass) continue;
      const browser = await engine.launch({ headless: true });
      const began = Date.now();
      let page;
      /** A page of its own, which may ask no other server for anything and must report no error. */
      const open = async (options) => {
        const context = await browser.newContext({
          viewport: { width: 1440, height: 1000 },
          ...options,
        });
        page = await context.newPage();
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
        await page
          ?.screenshot({ path: join(artifacts, `${name}-${pass}-failed.png`) })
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
