// What the owner has ruled about how the site looks (docs/design/visual-language.md), asked of the
// page itself: checked in a page that browser.mjs has opened, where nothing moves.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { PARTS } from "./ghost.mjs";
import { eventually } from "./page.mjs";

/**
 * Every part is told in one window, or in a low one nearly ("this section is too long", 24 December
 * 2026): none is higher than `windows` of them.
 */
export async function partsFit(page, windows = 1) {
  const { width, height } = page.viewportSize();
  const high = await page.evaluate(
    (parts) =>
      parts.map((part) => [
        part,
        Math.round(document.querySelector(part).getBoundingClientRect().height),
      ]),
    PARTS,
  );
  assert.deepEqual(
    high.filter(([, part]) => part > height * windows),
    [],
    `every part fits ${windows} windows of ${width} by ${height}`,
  );
}

/**
 * A big field of blue is the phone's and the close's, which runs on to the page's end, and nothing
 * else ever has one ("a few is fine, not a lot", 24 December 2026). The opening least of all ("that
 * blue background, like that rectangle in the hero, looks weird", 27 December).
 */
export async function fieldsBlue(page) {
  const fields = await page.evaluate(() => {
    const found = new Set();
    for (const node of document.querySelectorAll("body, body *"))
      for (const part of [null, "::before", "::after"]) {
        const style = getComputedStyle(node, part);
        if (part && style.content === "none") continue;
        const [red, green, blue, alpha = 1] = (style.backgroundColor.match(/[\d.]+/g) ?? []).map(
          Number,
        );
        const colour = Math.max(red, green, blue) - Math.min(red, green, blue);
        const box = node.getBoundingClientRect();
        const [width, height] = part
          ? [style.width, style.height].map(Number.parseFloat)
          : [box.width, box.height];
        if (alpha > 0.05 && colour > 30 && width > window.innerWidth / 2 && height > 100) {
          const home = node.closest("main > section, footer, header") ?? node;
          found.add(home.id || home.className || home.tagName);
        }
      }
    return [...found];
  });
  assert.deepEqual(fields, ["remote", "download", "site-footer"], "the big fields of blue");
}

/**
 * Nothing is big ("i hate hwo eveything is so big. zoom out damn", 24 December 2026): the opening
 * alone has a large line, no larger than Grok's; everything else stays within Aside's part titles.
 */
export async function nothingBig(page) {
  const { width } = page.viewportSize();
  const [opening, title] = width < 600 ? [44, 32] : [64, 44];
  const large = await page.evaluate(
    ([opening, title]) =>
      [...document.querySelectorAll("body *")]
        .filter(
          (node) =>
            node instanceof HTMLElement &&
            // The clock of the phone that is drawn is part of a picture.
            !node.closest("[aria-hidden='true']") &&
            [...node.childNodes].some(({ nodeType, data }) => nodeType === 3 && data.trim()),
        )
        .map((node) => [
          Number.parseFloat(getComputedStyle(node).fontSize),
          node.closest("h1") ? opening : title,
          node.textContent.trim().slice(0, 30),
        ])
        .filter(([size, most]) => size > most)
        .map(([size, , words]) => `${words} at ${size}px`),
    [opening, title],
  );
  assert.deepEqual(
    large,
    [],
    `nothing is set larger than ${title}px at ${width}px but the opening`,
  );
}

/**
 * Every heading is medium and solid, as Aside sets its own, in ink, or in white on the phone's field;
 * what is read under one is of an ordinary weight; and all of it is the page's one face.
 */
export async function typeHolds(page) {
  const wrong = await page.evaluate(() => {
    const probe = document.createElement("i");
    probe.style.color = "var(--s-ink)";
    document.body.append(probe);
    const ink = getComputedStyle(probe).color;
    probe.remove();
    const wrong = [];
    const ask = (what, holds) => {
      const all = document.querySelectorAll(what);
      if (!all.length) wrong.push(`${what} is nowhere`);
      for (const one of all) {
        const style = getComputedStyle(one);
        if (!holds(style, one) || !/^"?Timeless Sans/.test(style.fontFamily))
          wrong.push(
            `${what} "${one.textContent.slice(0, 30)}": ${style.fontWeight} ${style.color} ${style.opacity} ${style.fontFamily.slice(0, 20)}`,
          );
      }
    };
    // The questions' groups are named beside their rows, as quietly as an index names its pages.
    ask(
      "main :is(h1, h2, h3, h4):not(.faq-group > h3), .statement p",
      ({ fontWeight, color, opacity }, one) =>
        fontWeight === "500" &&
        opacity === "1" &&
        color === (one.closest("#remote") ? "rgb(255, 255, 255)" : ink),
    );
    ask(
      ":is(.lead, .about p, .chapter p, .library p, .night-card > p, .faq-answer p)",
      ({ fontWeight }) => Number(fontWeight) >= 400 && Number(fontWeight) <= 500,
    );
    return wrong;
  });
  assert.deepEqual(wrong, [], "the page's type");
}

/** Letters come from the page's own face, and the code of the drawn scenes from the app's. */
export async function facesFetched(page, where) {
  const files = await page.evaluate(() =>
    performance
      .getEntriesByType("resource")
      .map(({ name }) => /([^/]+)\.woff2?$/.exec(name)?.[1])
      .filter(Boolean),
  );
  assert.ok(files.length > 0, `${where} has fetched its letters`);
  assert.deepEqual(
    files.filter((file) => !/^(?:timeless-sans|geist-mono)-/.test(file)),
    [],
    `${where} fetches no other face`,
  );
}

/**
 * Cards in a row are one set ("looks disorganized, especially the cards", 24 December 2026): the
 * same ground, size and margins, and their words begin on one line. So do the library's entries.
 */
export async function cardsLevel(page) {
  const [first, ...others] = await page.locator(".night-card").evaluateAll((cards) =>
    cards.map((card) => {
      const box = (what) => card.querySelector(what).getBoundingClientRect();
      const [art, sheet, title, text] = [".night-art", ".night-sheet", "h3", ":scope > p"].map(box);
      const { backgroundColor, borderRadius } = getComputedStyle(card.querySelector(".night-art"));
      return {
        ground: `${backgroundColor} ${borderRadius}`,
        art: [art.top, art.width, art.height].map(Math.round),
        margins: [sheet.top - art.top, art.bottom - sheet.bottom, sheet.left - art.left]
          .concat(art.right - sheet.right)
          .map(Math.round),
        words: [title.top, text.top, text.height].map(Math.round),
      };
    }),
  );
  assert.equal(others.length, 2);
  for (const card of others) assert.deepEqual(card, first, "privacy's three cards are one set");
  assert.equal(new Set(first.margins).size, 1, `one margin all round: ${first.margins}`);
  const rows = await page.locator(".library li").evaluateAll((entries) =>
    Object.values(
      Object.groupBy(
        entries.map((entry) => {
          const top = (what) => Math.round(entry.querySelector(what).getBoundingClientRect().top);
          return { row: Math.round(entry.getBoundingClientRect().top), id: entry.id, top };
        }),
        ({ row }) => row,
      ),
    ).map((row) =>
      ["svg", "h4", "p"].map((what) => new Set(row.map((entry) => entry.top(what))).size),
    ),
  );
  assert.ok(rows.length > 1, "the library has rows");
  for (const row of rows) assert.deepEqual(row, [1, 1, 1], "an entry's parts stand on its row's");
}

/** How many lines each of these takes. */
const lines = (page, what) =>
  page
    .locator(what)
    .evaluateAll((all) =>
      all.map((one) =>
        Math.round(one.offsetHeight / Number.parseFloat(getComputedStyle(one).lineHeight)),
      ),
    );

/**
 * Lines that are written to stand alone do: the sentence's five clauses, from the width of a tablet,
 * and at any width the command that waits for a yes, with what came of it.
 */
export async function linesHold(page) {
  if (page.viewportSize().width >= 744)
    assert.deepEqual(await lines(page, ".statement .clause"), [1, 1, 1, 1, 1], "a clause a line");
  const said = await page.evaluate(
    (kept) =>
      kept.map((words) => {
        const walk = document.createTreeWalker(
          document.querySelector("#trust .gate .night-sheet"),
          NodeFilter.SHOW_TEXT,
        );
        while (walk.nextNode()) {
          const at = walk.currentNode.data.indexOf(words);
          if (at < 0) continue;
          const range = document.createRange();
          range.setStart(walk.currentNode, at);
          range.setEnd(walk.currentNode, at + words.length);
          return new Set(Array.from(range.getClientRects(), ({ top }) => Math.round(top))).size;
        }
        return 0;
      }),
    ["git push --force", "Denied. Nothing ran."],
  );
  assert.deepEqual(said, [1, 1], "the command and its answer keep to one line each");
}

/**
 * The page ends in one field of blue: the close runs on into the foot without a line between them,
 * and at the very end all of it is in the window, the crowd under the bar. Past the end the same
 * field goes on, under Safari's bar on an iPhone and in a bounce; where the window's scroll bar takes
 * room of its own that ground stays white, for its track shows it. Until that field is about to come
 * in the ground is the page's own: Safari's bar has its tint. A page whose window has just got another
 * size is as high as it stays a frame or two later.
 */
export async function closeWhole(page) {
  const end = () =>
    page.evaluate(async () => {
      const box = (what) => document.querySelector(what).getBoundingClientRect();
      const ground = (what) => getComputedStyle(document.querySelector(what)).backgroundColor;
      const go = async (top) => {
        window.scrollTo({ top, behavior: "instant" });
        // The page hears of its place in the next frame (WebKit in the one after it).
        for (let frame = 0; frame < 3; frame++) await new Promise(requestAnimationFrame);
      };
      // The field's upper edge a third of a window under the window, and then just under it.
      const under = async (by) => {
        await go(box(".close-field").top + window.scrollY - window.innerHeight - by);
        return ground("html") === ground("main");
      };
      const before = await under(Math.max(200, window.innerHeight / 3));
      const nears = await under(20);
      await go(document.documentElement.scrollHeight);
      const bar = box(".site-nav").bottom;
      const barred = window.innerWidth > document.documentElement.clientWidth;
      return {
        before,
        nears: nears === barred,
        one: ground(".close-field") === ground(".site-footer"),
        past: ground("html") === ground(barred ? "main" : ".site-footer"),
        gap: box(".site-footer").top > box(".close-field").bottom,
        whole: Math.abs(box(".site-footer").bottom - window.innerHeight) < 1,
        over: [...document.querySelectorAll(".crowd-spot")]
          .filter((spot) => spot.offsetWidth)
          .filter((spot) => spot.querySelector(".g-ghost").getBoundingClientRect().top < bar)
          .length,
      };
    });
  const { width, height } = page.viewportSize();
  const where = `the end of the page in a window of ${width} by ${height}`;
  const wanted = {
    before: true,
    nears: true,
    one: true,
    past: true,
    gap: false,
    whole: true,
    over: 0,
  };
  let seen;
  await eventually(
    page,
    async () => {
      seen = await end();
      return isDeepStrictEqual(seen, wanted);
    },
    where,
  ).catch(() => assert.deepEqual(seen, wanted, where));
}

/**
 * A control that is there for the keyboard and a screen reader alone draws nothing: an older WebKit
 * lost the rest of the window at the native face of one (base.css).
 */
export async function hiddenUndrawn(page) {
  const faces = await page
    .locator("input.sr-only")
    .evaluateAll((controls) =>
      controls.map((control) => [getComputedStyle(control).appearance, control.name]),
    );
  assert.ok(faces.length > 10, `hidden controls: ${faces.length}`);
  assert.deepEqual(
    faces.filter(([face]) => face !== "none"),
    [],
    "a hidden control has no face of its own",
  );
}

/**
 * A ghost that lives is redrawn at every frame, and as a child of a flex or a grid box each of its
 * frames lays out the whole page. So whatever it stands in is a plain box.
 */
export async function ghostsBoxed(page) {
  const living = ":is(.thread-ghost, [data-own], .footer-tile) .g-ghost";
  const boxes = await page
    .locator(living)
    .evaluateAll((ghosts) =>
      ghosts.map(({ parentElement: box }) => [getComputedStyle(box).display, box.className]),
    );
  assert.ok(boxes.length > 8, `living ghosts: ${boxes.length}`);
  assert.deepEqual(
    boxes.filter(([display]) => /flex|grid/.test(display)),
    [],
    "a living ghost stands in a plain box",
  );
}

/**
 * No picture of the app is ever enlarged (owner, 23 December 2026: "ALL IMAGES FROM THE APP ITSELF R
 * THE HIGHEST QUALITY"): each has a dot of its own for every dot of the screen it is shown on.
 */
export async function neverEnlarged(page, where) {
  const shown = await page.evaluate(async () => {
    const pictures = [...document.images].filter(
      (one) =>
        /\/product\//.test(one.currentSrc || one.src) &&
        one.checkVisibility({ visibilityProperty: true }),
    );
    const loaded = (one) =>
      new Promise((done, broken) => {
        const tell = () =>
          one.naturalWidth > 0 ? done() : broken(new Error(`no picture: ${one.src}`));
        if (one.complete) tell();
        else for (const end of ["load", "error"]) one.addEventListener(end, tell, { once: true });
      });
    return Promise.all(
      pictures.map(async (one) => {
        one.loading = "eager";
        await loaded(one);
        // The file itself: one chosen by its width tells the page another size.
        const file = Object.assign(new Image(), { src: one.currentSrc });
        await loaded(file);
        const dots = one.getBoundingClientRect().width * devicePixelRatio;
        return { name: one.currentSrc.split("/").at(-1), has: file.naturalWidth, dots };
      }),
    );
  });
  assert.ok(shown.length > 8, `pictures of the app ${where}: ${shown.length}`);
  assert.deepEqual(
    shown.filter(({ has, dots }) => has < Math.floor(dots)),
    [],
    `every picture is as fine as the screen ${where}`,
  );
}
