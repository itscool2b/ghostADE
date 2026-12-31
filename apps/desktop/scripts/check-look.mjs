/**
 * What is really painted, on every surface a preview shows (surfaces.mjs), in Ghost Light and Ghost
 * Dark. A stylesheet can keep every rule and still set a tint on a tint or a frame in a frame, so
 * this reads each element as the browser computed it (docs/design/visual-language.md, "The Ghost
 * standard"):
 *
 * 1. Colour: whatever is painted is a plain grey or one of the look's own colours at full strength.
 *    What marks a changed line or a day in a chart is a colour thinned on purpose. None of them is
 *    a field: what a colour fills is a button, a mark or a line.
 * 2. Corners: 6, 10, 14, 20, or round.
 * 3. Shadows: the message box's and the one of what floats. A ring or an edge has no blur.
 * 4. Heights: a control of one line stands on the scale.
 * 5. One edge: what has a fill of its own has no hairline round it. A pane, a field and what floats
 *    are layers, white or near black, and those have an edge.
 * 6. One frame: a card holds rows, never another card.
 * 7. Middles: a round button's glyph stands in the middle of it, within 0.75px both ways.
 *
 * Outside of it: logos, pictures, code and terminals in their own colours, and charts. The drawn
 * windows of the tour, What's new and Appearance are pictures of the app, at a size of their own:
 * only their colours are read, and what those fill.
 *
 * The engines paint by the same sheet, so Chromium alone reads that. Where a glyph stands is each
 * engine's own work, so both read the middles, WebKit in Light alone.
 *
 * Usage: node scripts/check-look.mjs [--server URL] [--part 1|2|3] [--only settings,chat]
 *   [--list]   prints everything found by kind, with one surface each, and asserts nothing
 */
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { checkEngines } from "./engines.mjs";
import { fewAtOnce } from "./lanes.mjs";
import { patience } from "./patience.mjs";
import { previewServer } from "./preview-server.mjs";
import { address, SURFACES, settle, shown } from "./surfaces.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    part: { type: "string" },
    only: { type: "string", default: "" },
    list: { type: "boolean", default: false },
  },
});
if (values.part !== undefined && !["1", "2", "3"].includes(values.part))
  throw new Error(`--part is 1, 2 or 3, not ${values.part}`);
const app = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const out = resolve(app, "../../target/look-browser");
const only = values.only.split(",").filter(Boolean);
const surfaces = SURFACES.filter(
  ({ name }, at) =>
    (values.part === undefined || at % 3 === values.part - 1) &&
    (only.length === 0 || only.some((part) => name.startsWith(part))),
);
assert.ok(surfaces.length > 0, `no surface matches --only ${values.only}`);

/** Reads the page as it stands. Runs in the page. */
function read({ LAYERS, CORNERS, HEIGHTS, FIELD, PICTURES, DRAWN, CHARTS }) {
  const root = document.documentElement;
  const found = [];
  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });

  /** A computed colour as red, green, blue (0 to 255) and how much of it there is (0 to 1). */
  const known = new Map();
  const colour = (value) => {
    if (known.has(value)) return known.get(value);
    let parts = /^rgba?\(([\d.]+), ([\d.]+), ([\d.]+)(?:, ([\d.]+))?\)$/.exec(value)?.slice(1);
    if (parts) parts = [+parts[0], +parts[1], +parts[2], parts[3] === undefined ? 1 : +parts[3]];
    else {
      const srgb = /^color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.e-]+))?\)$/.exec(
        value,
      );
      if (srgb)
        parts = [
          ...srgb.slice(1, 4).map((part) => Math.round(+part * 255)),
          srgb[4] === undefined ? 1 : +srgb[4],
        ];
      else {
        canvas.clearRect(0, 0, 1, 1);
        canvas.fillStyle = "#000";
        canvas.fillStyle = value;
        canvas.fillRect(0, 0, 1, 1);
        const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data;
        parts = [r, g, b, a / 255];
      }
    }
    known.set(value, parts);
    return parts;
  };
  const plain = ([r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b) <= 1;
  const hex = ([r, g, b, a]) =>
    `#${[r, g, b].map((part) => Math.round(part).toString(16).padStart(2, "0")).join("")}${
      a < 0.995 ? ` at ${Math.round(a * 100)}%` : ""
    }`;

  // The look's own colours: every token that is one and has a hue, in Light and in Dark, for a drawn
  // window shows either.
  const own = [];
  const names = new Set();
  const collect = (rules) => {
    for (const rule of rules) {
      if (rule.cssRules?.length && !rule.style) collect(rule.cssRules);
      for (const name of rule.style ?? []) if (name.startsWith("--g-")) names.add(name);
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      collect(sheet.cssRules);
    } catch {}
  }
  const probe = document.createElement("i");
  document.body.append(probe);
  const given = root.dataset.theme;
  const layer = new Set();
  for (const look of ["light", "dark"]) {
    root.dataset.theme = look;
    const styles = getComputedStyle(root);
    for (const name of names) {
      const value = styles.getPropertyValue(name).trim();
      if (!value || !CSS.supports("color", value) || /^(inherit|initial|unset)$/.test(value))
        continue;
      probe.style.color = value;
      const parts = colour(getComputedStyle(probe).color);
      if (parts[3] > 0 && !plain(parts)) own.push([name, parts]);
      if (look === given && LAYERS.includes(name)) layer.add(parts.join());
    }
  }
  root.dataset.theme = given;
  const same = (a, b) => a.slice(0, 3).every((part, at) => Math.abs(part - b[at]) <= 1.5);
  /** The token a colour is, "" for a plain grey, or null for one the look does not have. */
  const token = (parts) => {
    if (plain(parts)) return "";
    const exact = own.find(([, of]) => same(parts, of) && Math.abs(parts[3] - of[3]) < 0.01);
    return exact?.[0] ?? null;
  };

  /** What an element is called in the list: its tag and classes, or its nearest parent's with it. */
  const called = (node, pseudo = "") => {
    const label = (one) =>
      `${one.tagName.toLowerCase()}${[...(one.classList ?? [])]
        .slice(0, 4)
        .map((part) => `.${part}`)
        .join("")}`;
    let name = label(node);
    if (!node.classList?.length) {
      const up = node.parentElement?.closest("[class]");
      if (up) name = `${label(up)} ${name}`;
    }
    return `${name}${pseudo}`;
  };
  const note = (rule, node, value, pseudo) =>
    found.push({ rule, who: called(node, pseudo), value });

  const layers = (value) =>
    value === "none" ? [] : value.split(/,(?![^(]*\))/).map((part) => part.trim());
  const soft = new Set();
  for (const name of ["--g-shadow-pop", "--g-shadow-inline"]) {
    probe.style.boxShadow = `var(${name})`;
    for (const layer of layers(getComputedStyle(probe).boxShadow)) soft.add(layer);
  }
  probe.remove();

  /** Whether two opaque colours are one to the eye. */
  const alike = (a, b) => a.every((part, at) => Math.abs(part - b[at]) < 0.5);

  /** What lies under an element: every ground behind it, from the last one nothing shows through. */
  const grounds = new Map();
  const over = ([r, g, b, a], [x, y, z]) => [
    r * a + x * (1 - a),
    g * a + y * (1 - a),
    b * a + z * (1 - a),
  ];
  const groundOf = (node) => {
    if (!node) return colour(getComputedStyle(root).getPropertyValue("--g-window").trim());
    let known = grounds.get(node);
    if (!known) {
      const own = colour(getComputedStyle(node).backgroundColor);
      known = own[3] === 1 ? own : over(own, groundOf(node.parentElement));
      grounds.set(node, known);
    }
    return known;
  };

  const CONTROL =
    'button, select, summary, a, textarea, input:not([type="checkbox"], [type="radio"], [type="range"], [type="file"], [type="hidden"])';
  const BUILT = ".g-button, .g-input, .g-select, .g-segment, .g-menu-item";
  const shape = /^(path|circle|rect|line|polyline|polygon|ellipse|text|tspan)$/;
  const framed = new Set();
  const all = [...document.body.querySelectorAll("*")];
  for (const node of all) {
    if (node.closest(PICTURES)) continue;
    const inDrawing = node.ownerSVGElement;
    const box = node.getBoundingClientRect();
    if (box.width < 0.5 || box.height < 0.5) {
      // A line of a drawing has no width or no height.
      if (!inDrawing) continue;
    }
    if (!node.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
    const drawn = node.closest(DRAWN);
    const chart = node.closest(CHARTS);
    for (const pseudo of inDrawing ? [""] : ["", "::before", "::after"]) {
      const style = getComputedStyle(node, pseudo || null);
      if (pseudo && (style.content === "none" || style.content === "normal")) continue;
      if (pseudo && (style.display === "none" || +style.opacity === 0)) continue;
      if (inDrawing) {
        if (!shape.test(node.tagName.toLowerCase())) continue;
        for (const [kind, value] of [
          ["fill", style.fill],
          ["stroke", +style.strokeWidth.replace("px", "") > 0 ? style.stroke : "none"],
        ]) {
          if (value === "none" || value.startsWith("url(")) continue;
          const parts = colour(value);
          if (parts[3] === 0) continue;
          if (token(parts) === null) note("colour", node, `${kind} ${hex(parts)}`, pseudo);
        }
        continue;
      }
      const width = pseudo ? Number.parseFloat(style.width) || 0 : box.width;
      const height = pseudo ? Number.parseFloat(style.height) || 0 : box.height;

      // What it paints: its ground, its sides, its shadows and its words.
      const ground = colour(style.backgroundColor);
      const masked = style.maskImage && style.maskImage !== "none";
      const under = pseudo ? groundOf(node) : groundOf(node.parentElement);
      const lies = over(ground, under);
      // A ground of the colour it lies on is none.
      const filled = ground[3] > 0 && !masked && !alike(lies, under);
      // Nor is a ring in its own ground's colour, or in one that lies behind it (a mark cut out of it).
      const seen = (parts) => {
        if (parts[3] === 0 || alike(over(parts, lies), lies)) return false;
        for (let up = pseudo ? node : node.parentElement; ; up = up.parentElement) {
          const behind = groundOf(up);
          if (alike(over(parts, behind), behind)) return false;
          if (!up) return true;
        }
      };
      if (ground[3] > 0 && token(ground) === null && !chart)
        note("colour", node, `${masked ? "mark" : "ground"} ${hex(ground)}`, pseudo);
      else if (
        filled &&
        !plain(ground) &&
        ground[3] < 1 &&
        !chart &&
        !token(ground).startsWith("--g-diff-")
      )
        note("tint", node, `ground ${token(ground)} ${hex(ground)}`, pseudo);
      if (filled && !plain(ground) && Math.min(width, height) > FIELD)
        note("field", node, `${Math.round(width)}x${Math.round(height)} of ${hex(ground)}`, pseudo);
      if (style.backgroundImage.includes("gradient("))
        for (const stop of style.backgroundImage.match(/(?:rgba?|color|oklab|oklch)\([^()]*\)/g) ??
          []) {
          const parts = colour(stop);
          if (parts[3] > 0 && token(parts) === null)
            note("colour", node, `gradient ${hex(parts)}`, pseudo);
        }
      const sides = ["Top", "Right", "Bottom", "Left"].filter(
        (side) =>
          style[`border${side}Style`] !== "none" &&
          Number.parseFloat(style[`border${side}Width`]) > 0 &&
          colour(style[`border${side}Color`])[3] > 0,
      );
      for (const side of sides) {
        const parts = colour(style[`border${side}Color`]);
        if (token(parts) === null) note("colour", node, `border ${hex(parts)}`, pseudo);
      }
      const outlined =
        style.outlineStyle !== "none" &&
        Number.parseFloat(style.outlineWidth) > 0 &&
        colour(style.outlineColor)[3] > 0;
      if (outlined && token(colour(style.outlineColor)) === null)
        note("colour", node, `outline ${hex(colour(style.outlineColor))}`, pseudo);
      let ring =
        (sides.length === 4 && seen(colour(style.borderTopColor))) ||
        (outlined && seen(colour(style.outlineColor)));
      for (const layer of layers(style.boxShadow)) {
        const paint = /^(?:rgba?|color|oklab|oklch)\([^()]*\)/.exec(layer)?.[0] ?? "rgb(0, 0, 0)";
        const parts = colour(paint);
        if (parts[3] === 0) continue;
        const [x, y, blur, spread] = (layer.slice(paint.length).match(/-?[\d.]+px/g) ?? []).map(
          Number.parseFloat,
        );
        if (token(parts) === null) note("colour", node, `shadow ${hex(parts)}`, pseudo);
        if (soft.has(layer)) {
          if (blur === 0 && spread > 0 && seen(parts)) ring = true;
          continue;
        }
        if (blur > 0) note("shadow", node, layer, pseudo);
        else if (x === 0 && y === 0 && spread !== 0 && seen(parts)) ring = true;
      }
      const words = pseudo
        ? /[^"\s]/.test(style.content)
        : [...node.childNodes].some((part) => part.nodeType === 3 && part.data.trim());
      if (words) {
        const parts = colour(style.color);
        if (parts[3] > 0 && token(parts) === null)
          note("colour", node, `words ${hex(parts)}`, pseudo);
      }

      if (drawn) continue;
      // Its corners: five of them, and round.
      if (filled || ring || sides.length > 0 || layers(style.boxShadow).length > 0) {
        for (const corner of [
          style.borderTopLeftRadius,
          style.borderTopRightRadius,
          style.borderBottomRightRadius,
          style.borderBottomLeftRadius,
        ]) {
          const first = corner.split(" ")[0];
          if (first.endsWith("%")) {
            if (first !== "50%" && first !== "22%") note("corner", node, first, pseudo);
            continue;
          }
          const radius = Number.parseFloat(first);
          if (CORNERS.some((of) => Math.abs(of - radius) < 0.05)) continue;
          if (radius >= Math.min(width, height) / 2 - 0.5) continue;
          note("corner", node, first, pseudo);
        }
      }
      if (filled && ring && !layer.has(ground.join()))
        note("edge", node, `ground ${hex(ground)} and a ring`, pseudo);
      // A frame is what holds other things: a card or a ring round more than a line of them.
      if (
        !pseudo &&
        (filled || ring) &&
        !layer.has(ground.join()) &&
        Number.parseFloat(style.borderTopLeftRadius) >= 10 &&
        box.width >= 120 &&
        box.height > 44 &&
        !node.matches(CONTROL)
      )
        framed.add(node);
      if (!pseudo && node.matches(CONTROL) && (filled || ring || node.matches(BUILT))) {
        const height = Math.round(box.height * 2) / 2;
        const line = Number.parseFloat(style.lineHeight) || 20;
        const inner =
          height - Number.parseFloat(style.paddingTop) - Number.parseFloat(style.paddingBottom);
        if (inner < line * 2 && !HEIGHTS.includes(height)) note("height", node, `${height}`);
      }
    }
  }
  let nested = 0;
  for (const node of framed) {
    let holder = node.parentElement;
    while (holder && !framed.has(holder))
      holder = holder.matches("dialog, [popover]") ? null : holder.parentElement;
    if (holder) {
      nested += 1;
      note("nested", node, `in ${called(holder)}`);
    }
  }
  return { found, seen: all.length, framed: framed.size, nested };
}

/**
 * Every button with one glyph and no words, and those whose glyph is off its middle. Runs in the page.
 *
 * Such a button is as wide as it is high. A count or a dot is laid over its glyph and is not looked
 * at. Nor does it matter whether the button is seen yet: a row's buttons stand where they stand
 * before the hand is on the row.
 */
function middles({ BUTTON, MIDDLE }) {
  const off = [];
  let buttons = 0;
  /** Whether `part` shows whenever `button` does: a glyph that waits to take another's place does not. */
  const shows = (part, button) => {
    const seen = getComputedStyle(button).visibility;
    if (getComputedStyle(part).visibility !== seen) return false;
    for (let at = part; at !== button; at = at.parentElement)
      if (+getComputedStyle(at).opacity === 0) return false;
    return true;
  };
  /** Whether a text stands beside the glyph, and is not laid over the button or for a reader alone. */
  const beside = (text, button) => {
    for (let at = text.parentElement; at !== button; at = at.parentElement)
      if (/absolute|fixed/.test(getComputedStyle(at).position)) return false;
    const range = document.createRange();
    range.selectNodeContents(text);
    return range.getBoundingClientRect().width > 0;
  };
  for (const button of document.querySelectorAll(BUTTON)) {
    const box = button.getBoundingClientRect();
    if (box.width < 12 || Math.abs(box.width - box.height) > 1) continue;
    const glyphs = [...button.querySelectorAll("svg, img")].filter(
      (glyph) =>
        !glyph.parentElement.closest("svg") &&
        glyph.getBoundingClientRect().width > 0 &&
        shows(glyph, button),
    );
    if (glyphs.length !== 1) continue;
    const texts = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    let words = false;
    while (!words && texts.nextNode())
      words =
        /\S/.test(texts.currentNode.data) &&
        !texts.currentNode.parentElement.closest("svg") &&
        beside(texts.currentNode, button);
    if (words) continue;
    buttons += 1;
    const glyph = glyphs[0].getBoundingClientRect();
    const right = glyph.left + glyph.width / 2 - (box.left + box.width / 2);
    const down = glyph.top + glyph.height / 2 - (box.top + box.height / 2);
    if (Math.abs(right) <= MIDDLE && Math.abs(down) <= MIDDLE) continue;
    const named = (one) => [one.tagName.toLowerCase(), ...one.classList].slice(0, 5).join(".");
    const up = button.classList.length ? null : button.parentElement?.closest("[class]");
    off.push({
      rule: "middle",
      who: `${up ? `${named(up)} ` : ""}${named(button)}`,
      value: `${right.toFixed(1)} right and ${down.toFixed(1)} down`,
    });
  }
  return { off, buttons };
}

/** What the check goes by, handed to the page with it. */
const LOOK = {
  // Panes, menus and dialogs, and the terminal's own ground.
  LAYERS: ["--g-window", "--g-glass-layer", "--g-glass-pop", "--g-overlay", "--g-terminal-bg"],
  CORNERS: [0, 6, 10, 14, 20],
  HEIGHTS: [20, 24, 28, 30, 32, 36, 40, 44, 52, 60, 68],
  // The side of the largest thing a colour may fill: the tallest button.
  FIELD: 44,
  PICTURES:
    "img, canvas, video, iframe, [data-logo], .g-agent-logo, [data-agent-logo], .remote-qr, .xterm, .shiki, .mermaid-diagram, .katex",
  DRAWN: ".scene, .theme-window, .new-look",
  CHARTS: ".dashboard-activity, .project-panel-activity",
  BUTTON: "button, summary, a, [role=button], .g-button-icon",
  // How far off its button's middle a glyph may stand: half a pixel is a glyph of an odd size.
  MIDDLE: 0.75,
};

await mkdir(out, { recursive: true });
const server = await previewServer(values.server);
/** Rule, who and value, with the surfaces it is on. */
const kinds = new Map();
const unread = [];
const counted = {};
const engines = checkEngines();
try {
  for (const [engine, launcher] of engines) {
    const browser = await launcher.launch();
    const paints = engine === "chromium";
    const count = { boxes: 0, buttons: 0 };
    counted[engine] = count;
    try {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        reducedMotion: "reduce",
        colorScheme: "light",
      });
      await fewAtOnce(surfaces, async (surface) => {
        const page = await context.newPage();
        patience(page, 10000);
        try {
          await page.goto(address(server.url, surface, "light"), { waitUntil: "load" });
          await shown(page, "light");
          await settle(page);
          if (surface.steps) {
            await surface.steps(page);
            if (!surface.hover) await page.mouse.move(0, 0);
            await settle(page);
          }
          for (const look of paints ? ["light", "dark"] : ["light"]) {
            if (paints) {
              await page.evaluate((theme) => {
                document.documentElement.dataset.theme = theme;
              }, look);
              await settle(page);
            }
            const { off, buttons } = await page.evaluate(middles, LOOK);
            const { found, framed } = paints
              ? await page.evaluate(read, LOOK)
              : { found: [], framed: 0 };
            count.boxes += framed;
            count.buttons += buttons;
            for (const { rule, who, value } of [...found, ...off]) {
              const key = `${rule}\t${who}\t${value}`;
              const kind = kinds.get(key) ?? { rule, who, value, on: new Set(), times: 0 };
              kind.on.add(`${surface.name}-${paints ? look : engine}`);
              kind.times += 1;
              kinds.set(key, kind);
            }
          }
        } catch (error) {
          unread.push(
            `${surface.name} in ${engine}: ${String(error.message ?? error).split("\n")[0]}`,
          );
        } finally {
          await page.close();
        }
      });
    } finally {
      await browser.close();
    }
  }
} finally {
  server.close();
}

const list = [...kinds.values()].map((kind) => ({ ...kind, on: [...kind.on].sort() }));
list.sort((a, b) => a.rule.localeCompare(b.rule) || b.on.length - a.on.length);
await writeFile(
  resolve(
    out,
    `found-${[...engines.map(([engine]) => engine), values.part].filter(Boolean).join("-")}.json`,
  ),
  JSON.stringify(list, null, 1),
);
for (const { rule, who, value, on, times } of list)
  console.log(`${rule}\t${value}\t${who}\t${on.length} on ${on[0]}\t${times}`);
for (const [engine, { boxes, buttons }] of Object.entries(counted))
  console.log(
    engine === "chromium"
      ? `${boxes} framed things and ${buttons} buttons with a glyph on ${surfaces.length} surfaces, in Light and in Dark, in Chromium`
      : `${buttons} buttons with a glyph on ${surfaces.length} surfaces in ${engine}`,
  );
assert.deepEqual(unread, [], "Every surface can be read");
if (!values.list) {
  assert.equal(list.length, 0, `${list.length} kinds of things are not in the look`);
  for (const [engine, { boxes, buttons }] of Object.entries(counted))
    assert.ok(
      values.only ||
        (buttons > surfaces.length && (engine !== "chromium" || boxes > surfaces.length)),
      `There is something to read in ${engine}`,
    );
}
