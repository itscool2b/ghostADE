// Every window a visitor may have, from the smallest phone to a 4K screen: nothing is cut, covered,
// laid over something else or pushed out of the window (owner, 24 December 2026: "make sure every
// platform and resolution is perfect").

/** Phones and tablets, upright and lying down: worked with a finger. */
export const TOUCHED = [
  [320, 568],
  [360, 740],
  [390, 844],
  [430, 932],
  [440, 956],
  [667, 375],
  [844, 390],
  [600, 960],
  // An iPad mini, the narrowest window that is laid out as a tablet's.
  [744, 1133],
  [768, 1024],
  [820, 1180],
  [1024, 768],
  [1133, 744],
];
/** A small window, low laptops, the usual desks, half a screen, and screens as wide as they come. */
export const POINTED = [
  [585, 810],
  [1024, 640],
  [1142, 1272],
  [1280, 720],
  [1366, 768],
  [1440, 900],
  [1536, 864],
  [1728, 1117],
  [1920, 1080],
  [2560, 1300],
  [3440, 1300],
  [3840, 2000],
];

/**
 * Runs in the page: what is wrong with what its window shows now.
 *
 *     wide     the page goes sideways, or words stand outside the window
 *     cut      words are cut by the box they are in, and no ellipsis or fading edge says so
 *     over     two texts lie over each other
 *     covered  something lies on the middle of a control
 *     small    a control is less than 44px tall on a screen for fingers
 *     alone    a heading ends in one short word on a line of its own
 */
function faults() {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const found = new Set();
  const classOf = (el) =>
    String(el.className?.baseVal ?? el.className ?? "")
      .trim()
      .split(/\s+/)[0] || el.tagName.toLowerCase();
  const words = (el, most = 40) =>
    (el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, most);
  const say = (kind, el, more) => found.add(`${kind}: .${classOf(el)} "${words(el)}" ${more}`);

  const sheet = document.scrollingElement;
  if (sheet.scrollWidth > sheet.clientWidth + 1)
    found.add(`wide: the page is ${sheet.scrollWidth}px in ${sheet.clientWidth}px`);

  /** Drawn, and not on its way in or out: what a closed fold holds is laid out and never drawn. */
  const seen = (el) => {
    if (!el.checkVisibility({ visibilityProperty: true })) return false;
    for (let box = el; box; box = box.parentElement) {
      const { opacity, clipPath } = getComputedStyle(box);
      if (Number(opacity) < 0.35 || clipPath === "inset(50%)") return false;
    }
    return true;
  };
  const solid = (el) =>
    el.tagName === "IMG" ||
    !/^(?:transparent|rgba\(.*, 0\))$/.test(getComputedStyle(el).backgroundColor);

  /**
   * What every box around an element leaves to be seen of these places in it. `cut` is the first box
   * that takes a part of one away without an ellipsis, a fading edge or a way to scroll to the rest.
   */
  const clipped = (el, places) => {
    let cut = null;
    let fades = false;
    const left = places.map(({ left, top, right, bottom }) => ({ left, top, right, bottom }));
    for (let box = el; box && box !== document.body; box = box.parentElement) {
      const style = getComputedStyle(box);
      const across = style.overflowX !== "visible";
      const down = style.overflowY !== "visible";
      if (!across && !down) continue;
      if (style.maskImage !== "none") fades = true;
      const scrolls = /auto|scroll/.test(style.overflowX + style.overflowY);
      const edge = box.getBoundingClientRect();
      for (const place of left) {
        const was = { ...place };
        if (across) {
          place.left = Math.max(place.left, edge.left);
          place.right = Math.min(place.right, edge.right);
        }
        if (down) {
          place.top = Math.max(place.top, edge.top);
          place.bottom = Math.min(place.bottom, edge.bottom);
        }
        // What is wholly out of sight is not cut: it has been scrolled away.
        if (place.right - place.left < 1 || place.bottom - place.top < 1) continue;
        const tall = was.bottom - was.top;
        const lost =
          was.right - was.left - (place.right - place.left) > 2.5 ||
          tall - (place.bottom - place.top) > Math.max(3, tall * 0.22);
        if (lost && !scrolls && style.textOverflow !== "ellipsis") cut ??= box;
      }
    }
    return {
      shown: left.filter((place) => place.right - place.left >= 1 && place.bottom - place.top >= 1),
      cut: fades ? null : cut,
    };
  };

  // The words on screen, line by line.
  const texts = [];
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const el = walk.currentNode.parentElement;
    if (!/\S/.test(walk.currentNode.data) || el.closest("script, style, noscript")) continue;
    const range = document.createRange();
    range.selectNodeContents(walk.currentNode);
    const lines = [...range.getClientRects()].filter(
      (line) => line.width > 1.5 && line.height > 1.5 && line.bottom > 0 && line.top < height,
    );
    if (!lines.length || !seen(el)) continue;
    const { shown, cut } = clipped(el, lines);
    if (!shown.length) continue;
    texts.push({ el, lines: shown });
    if (cut) say("cut", el, `by .${classOf(cut)}`);
    const out = shown.find((line) => line.left < -1.5 || line.right > width + 1.5);
    if (out) say("wide", el, `from ${Math.round(out.left)} to ${Math.round(out.right)}`);
  }

  const bar = document.querySelector(".site-nav");
  const shared = (a, b) =>
    Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) *
    Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
  const area = (box) => (box.right - box.left) * (box.bottom - box.top);
  /** One of the two lies on something solid of its own: a window over a page is no fault. */
  const apart = (a, b, p, q) => {
    const x = (Math.max(p.left, q.left) + Math.min(p.right, q.right)) / 2;
    const y = (Math.max(p.top, q.top) + Math.min(p.bottom, q.bottom)) / 2;
    const pile = document.elementsFromPoint(x, y);
    const at = [a, b].map((el) => pile.findIndex((one) => el === one || el.contains(one)));
    if (at.includes(-1)) return false;
    return pile.slice(Math.min(...at), Math.max(...at)).some(solid);
  };
  for (const [index, a] of texts.entries())
    for (const b of texts.slice(index + 1)) {
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      // The page goes by under its header.
      if (bar && bar.contains(a.el) !== bar.contains(b.el)) continue;
      const meet = a.lines.some((p) =>
        b.lines.some(
          (q) => shared(p, q) > 0.18 * Math.min(area(p), area(q)) && !apart(a.el, b.el, p, q),
        ),
      );
      if (meet) say("over", a.el, `and .${classOf(b.el)} "${words(b.el, 24)}"`);
    }

  for (const title of document.querySelectorAll("main :is(h1, h2, h3)")) {
    if (!seen(title)) continue;
    const lines = [];
    const range = document.createRange();
    const walk = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
    while (walk.nextNode())
      for (const { 0: word, index } of walk.currentNode.data.matchAll(/\S+/g)) {
        range.setStart(walk.currentNode, index);
        range.setEnd(walk.currentNode, index + word.length);
        const { left, right, top, bottom, width } = range.getBoundingClientRect();
        if (!width) continue;
        const line = lines.at(-1);
        if (line && Math.abs(line.middle - (top + bottom) / 2) < (bottom - top) / 2) {
          line.words += 1;
          line.right = right;
        } else lines.push({ words: 1, left, right, middle: (top + bottom) / 2 });
      }
    const [last, widest] = [lines.at(-1), Math.max(...lines.map((one) => one.right - one.left))];
    if (lines.length > 1 && last.words === 1 && last.right - last.left < widest * 0.3)
      say(
        "alone",
        title,
        `its last word, ${Math.round(last.right - last.left)}px of ${Math.round(widest)}px`,
      );
  }

  const fingers = matchMedia("(pointer: coarse)").matches;
  const controls = "a[href], button, summary, input, select, textarea, [role=button], [role=tab]";
  for (const el of document.querySelectorAll(controls)) {
    if (el.disabled || el.type === "hidden" || el.closest("[inert]") || !seen(el)) continue;
    // A choice is pressed on its label.
    const box = (/^(?:radio|checkbox)$/.test(el.type) && el.labels?.[0]) || el;
    const { left, top, right, bottom } = box.getBoundingClientRect();
    const x = (left + right) / 2;
    const y = (top + bottom) / 2;
    if (right - left < 6 || bottom - top < 6 || x < 0 || y < 0 || x > width || y > height) continue;
    // Its middle may be scrolled out of the box it is in.
    const [here] = clipped(box, [{ left, top, right, bottom }]).shown;
    if (!here || x < here.left || x > here.right || y < here.top || y > here.bottom) continue;
    // A link in a sentence is as tall as its line.
    if (getComputedStyle(box).display === "inline") continue;
    const upon = document.elementFromPoint(x, y);
    if (upon && !box.contains(upon) && !upon.contains(box) && !bar?.contains(upon))
      say("covered", box, `by .${classOf(upon)}`);
    // A small control may reach further than it is drawn.
    const reaches = getComputedStyle(box, "::after").position === "absolute";
    if (fingers && !reaches && bottom - top < 43.5)
      say("small", box, `${Math.round(right - left)} by ${Math.round(bottom - top)}`);
  }
  return [...found];
}

/** Runs in the page: the words its window shows now in the strips a phone lying down keeps clear. */
function inStrips(strip) {
  const found = new Set();
  const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walk.nextNode()) {
    const el = walk.currentNode.parentElement;
    if (!/\S/.test(walk.currentNode.data) || el.closest("script, style, noscript")) continue;
    if (!el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
    if (el.closest(".sr-only")) continue;
    // Where spaces are kept, the one a line breaks at hangs over the end of its box.
    const end = el.getBoundingClientRect().right;
    const range = document.createRange();
    range.selectNodeContents(walk.currentNode);
    for (const { left, right, top, bottom, width } of range.getClientRects())
      if (width > 1.5 && bottom > 0 && top < window.innerHeight)
        if (left < strip - 1 || Math.min(right, end) > window.innerWidth - strip + 1)
          found.add(
            `"${walk.currentNode.data.trim().slice(0, 40)}" from ${Math.round(left)} to ${Math.round(right)}`,
          );
  }
  return [...found];
}

/** Walks an open page through its window, and says what in it is out of place. */
export const misfits = (page) => walked(page, faults);

/**
 * The same for the camera of a phone lying down: the page runs on beside it to the screen's edge,
 * and no word of it stands within `strip` px of one.
 */
export const besideCamera = (page, strip) => walked(page, inStrips, strip);

async function walked(page, look, argument) {
  const found = new Set();
  const { high, step } = await page.evaluate(() => ({
    high: document.documentElement.scrollHeight,
    step: Math.round(window.innerHeight * 0.7),
  }));
  for (let top = 0; top < high; top += step) {
    await page.evaluate(
      (top) =>
        new Promise((done) => {
          window.scrollTo({ top, behavior: "instant" });
          requestAnimationFrame(() => requestAnimationFrame(done));
        }),
      top,
    );
    for (const fault of await page.evaluate(look, argument)) found.add(fault);
  }
  return [...found];
}
