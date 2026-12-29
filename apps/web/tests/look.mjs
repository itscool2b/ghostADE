// What the owner has ruled about how the site looks (docs/design/visual-language.md), asked of the
// page itself: checked in a page that browser.mjs has opened, where nothing moves.
import assert from "node:assert/strict";
import { eventually } from "./page.mjs";

/** Every story fits a viewport, with separate screens for the feature art and directory. */
export async function partsFit(page, windows = 1) {
  const { width, height } = page.viewportSize();
  const high = await page.evaluate(() => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    const parts = Array.from(
      document.querySelectorAll("main > section:not(#features)"),
      (section) => [section.id, Math.round(section.getBoundingClientRect().height)],
    );
    parts.push(["features", Math.round(box(".feature-panels").bottom - box("#features").top)]);
    parts.push(["feature directory", Math.round(box(".feature-directory").height)]);
    return parts;
  });
  assert.deepEqual(
    high.filter(([, part]) => part > height * windows),
    [],
    `every part fits ${windows} windows of ${width} by ${height}`,
  );
}

/** Only the phone uses a large field of colour. The opening, download and footer stay white. */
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
  assert.deepEqual(fields, ["remote"], "the big fields of blue");
  const ink = await page
    .locator("#subscriptions")
    .evaluate((section) => getComputedStyle(section).backgroundColor);
  assert.equal(ink, "rgb(7, 7, 7)", "the subscription stage uses the near-black surface");
}

/**
 * Nothing is big ("i hate hwo eveything is so big. zoom out damn", 24 December 2026): the opening
 * alone has a large line, no larger than Grok's; everything else stays within Aside's part titles.
 */
export async function nothingBig(page) {
  const { width } = page.viewportSize();
  const [opening, title] = width < 600 ? [52, 32] : [64, 44];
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
    // Factory selections use stronger type. The phone switches between equal-weight tabs.
    ask(
      "main :is(h1, h2, h3, h4):not(.chapter > h3, .faq-subhead > h3)",
      ({ fontWeight, color, opacity }, one) =>
        fontWeight === "500" &&
        opacity === "1" &&
        color === (one.closest("#subscriptions, #remote") ? "rgb(255, 255, 255)" : ink),
    );
    ask(".faq-subhead > h3", ({ fontWeight }) => fontWeight === "500");
    ask(
      ".chapter > h3",
      ({ fontWeight }, heading) =>
        fontWeight ===
        (heading.closest("#remote") || heading.parentElement.querySelector("input").checked
          ? "500"
          : "400"),
    );
    ask(
      ":is(.lead, .hero-lines, .hero-mobile, .plans-copy > p, .chapter p, .feature-purpose, .feature-caption p, .faq-answer)",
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

/** The left panel spans both rows. Its edges align with the two panels beside it. */
export async function cardsLevel(page) {
  const panels = await page.locator(".feature-panel").evaluateAll((items) =>
    items.map((panel) => {
      const { top, bottom, left, right, width, height } = panel.getBoundingClientRect();
      const caption = panel.querySelector(".feature-caption").getBoundingClientRect();
      const { borderColor, borderRadius, backgroundColor } = getComputedStyle(panel);
      return {
        top,
        bottom,
        left,
        right,
        width,
        height,
        frame: [borderColor, borderRadius, backgroundColor],
        inset: [caption.left - left, bottom - caption.bottom].map(Math.round),
      };
    }),
  );
  assert.equal(panels.length, 3);
  const [large, upper, lower] = panels;
  const aligned = (a, b, where) => assert.ok(Math.abs(a - b) < 1, `${where}: ${a} and ${b}`);
  aligned(large.top, upper.top, "top edge");
  aligned(large.bottom, lower.bottom, "bottom edge");
  aligned(upper.left, lower.left, "second column");
  aligned(upper.height, lower.height, "row heights");
  aligned(upper.left - large.right, lower.top - upper.bottom, "panel gaps");
  for (const panel of [upper, lower]) {
    aligned(panel.width, large.width, "column widths");
    assert.deepEqual(panel.frame, large.frame, "matching frames");
    assert.deepEqual(panel.inset, large.inset, "matching caption margins");
  }
  const columns = await page
    .locator(".feature-directory .feature-group summary")
    .evaluateAll((items) =>
      items.map((item) =>
        [".heading", ".feature-purpose", ".feature-diagram", ".disclosure-icon"].map((selector) =>
          Math.round(item.querySelector(selector).getBoundingClientRect().left),
        ),
      ),
    );
  assert.equal(columns.length, 7, "all seven feature groups appear");
  for (const row of columns)
    assert.deepEqual(row, columns[0], "the tool names, summaries and diagrams line up");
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

/** The two-line title, individual agent names and one line per desktop statement. */
export async function linesHold(page) {
  assert.deepEqual(await lines(page, ".hero-title"), [2], "the two lines of the opening");
  if (page.viewportSize().width >= 860) {
    assert.deepEqual(
      await lines(page, ".hero-lines span"),
      [1, 1, 1],
      "three lines beside the ghost",
    );
  }
  if (page.viewportSize().width < 600)
    assert.deepEqual(
      await lines(page, ".hero-mobile"),
      [2],
      "the mobile introduction spans two lines",
    );
  const labels = await page
    .locator(".hero-agent")
    .evaluateAll((items) => items.map((item) => item.scrollWidth <= item.clientWidth + 1));
  assert.deepEqual(labels, Array(6).fill(true), "the six agent names fit");
}

/** The download fits below the bar and the foot goes all the way to the page's end on white. */
export async function closeWhole(page) {
  const { width, height } = page.viewportSize();
  const where = `the end of the page in a window of ${width} by ${height}`;
  await page
    .locator(".close")
    .evaluate((node) => node.scrollIntoView({ block: "center", behavior: "instant" }));
  await eventually(
    page,
    () =>
      page.evaluate(() => {
        const box = (selector) => document.querySelector(selector).getBoundingClientRect();
        return (
          box(".close .title").top >= box(".site-nav").bottom - 1 &&
          box(".close-files > summary").bottom <= innerHeight + 1
        );
      }),
    `the download call fits under the bar at ${width}px`,
  );
  await eventually(
    page,
    () =>
      page.evaluate(async () => {
        window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "instant" });
        await new Promise(requestAnimationFrame);
        const footer = document.querySelector(".site-footer").getBoundingClientRect();
        return (
          Math.abs(footer.bottom - innerHeight) < 1 &&
          Math.abs(footer.top - document.querySelector(".close").getBoundingClientRect().bottom) < 1
        );
      }),
    where,
  );
  const colours = await page.evaluate(() =>
    ["html", "main", ".site-footer"].map(
      (s) => getComputedStyle(document.querySelector(s)).backgroundColor,
    ),
  );
  assert.deepEqual(colours, Array(3).fill("rgb(255, 255, 255)"), where);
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
  const living = ":is(.hero-ghost, .footer-tile) .g-ghost";
  const boxes = await page
    .locator(living)
    .evaluateAll((ghosts) =>
      ghosts.map(({ parentElement: box }) => [getComputedStyle(box).display, box.className]),
    );
  assert.equal(boxes.length, 2, `living ghosts: ${boxes.length}`);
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
    // Check the nine overlapping agent captures and the active still in the inline tour.
    const pictures = [...document.querySelectorAll(".agent-preview img, #tour .film-still")].filter(
      (picture) => picture.getBoundingClientRect().width > 0,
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
  assert.ok(
    shown.length === 10 && new Set(shown.map(({ name }) => name)).size === 10,
    `pictures of the app ${where}: ${shown.length}`,
  );
  assert.deepEqual(
    shown.filter(({ has, dots }) => has < Math.floor(dots)),
    [],
    `every picture is as fine as the screen ${where}`,
  );
}
