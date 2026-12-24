/**
 * Regenerates the website's pictures of the app (apps/web/public/product) from the desktop app
 * itself: its development previews (fixtures only, no agent, no prompt, nothing fetched), encoded
 * through Chromium's canvas into WebP. Nothing is drawn by hand: every picture is the app as it
 * renders. The previews' fixture project is called "auracode", the app's first name; the pictures
 * show it as "ghost", the repository's name.
 *
 * - agents/<agent>-chat, -terminal and -changes: a finished chat, the chat over its terminal, and
 *   the chat beside its changes, in that agent's own theme (home/Agents.tsx). For any agent that
 *   speaks ACP they are Ghost's own theme, with Settings' list of agents first.
 * - window: the whole window, a chat with its terminal, for the gallery's opening.
 * - browser: the browser beside a chat, a part of the page picked to send to the agent.
 * - terminal: the chat with its terminal.
 * - changes: the full diff card, with a comment on one line.
 * - project: a project's page, its overview.
 * - environment: the same page's variables, a secret among them.
 * - dashboard: the board over every chat.
 * - appearance: Ghost’s six colorways.
 *
 * The gallery's are in Ghost light, as the page is. Each picture's size goes into
 * app/product-images.json, which the site reads for width and height; the agents' are all of one
 * size and share one entry. Then the link-preview card (public/og.jpg, 1200x630): the home page's
 * opening in miniature, the sky, the statement with its ghost, and the window under it. GitHub's
 * own card (1280x640) is the same picture, docs/design/brand/github-social.jpg, for the owner to
 * upload.
 *
 * Usage: node apps/web/scripts/product-images.mjs [--server http://127.0.0.1:1427] [--only name]
 *   [--png folder]   (--only agents for the agents' alone, --only og for the card alone)
 * Without --server it starts the desktop's Vite on 127.0.0.1:1427 (strictPort) and stops it after.
 * --evidence puts the product shots under target/product-browser for inspection.
 * --png also writes each capture as PNG into a folder of your choice, to look at.
 */
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import {
  LOGO_COLOR,
  LOGO_PATH,
  LOGO_VIEWBOX,
} from "../../../packages/ui/src/graphite/logoPaths.ts";
import { cadence } from "./cadence.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    evidence: { type: "boolean" },
    only: { type: "string", multiple: true },
    png: { type: "string" },
  },
});
const web = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const root = resolve(web, "../..");
const desktop = resolve(root, "apps/desktop");
const out = values.evidence
  ? resolve(root, "target/product-browser")
  : resolve(web, "public/product");
const sizesFile = values.evidence
  ? resolve(out, "product-images.json")
  : resolve(web, "app/product-images.json");
const url = values.server ?? "http://127.0.0.1:1427";

/** The cards made, each as its own size in points and the pixels to a point. */
const CARDS = [
  { path: "apps/web/public/og.jpg", width: 1200, height: 630, scale: 1 },
  { path: "docs/design/brand/github-social.jpg", width: 1200, height: 600, scale: 1280 / 1200 },
];

const wanted = (shot) =>
  !values.only || values.only.includes(shot.name) || values.only.includes(shot.group);
/** Whether any picture of the app is wanted, rather than only the card made from one. */
const shooting = !values.only || values.only.some((name) => name !== "og");

/** The theme and appearance each page is photographed in, as its preview's address says them. */
const looks = new WeakMap();

let server = null;
let output = "";
if (shooting && !values.server) {
  const require = createRequire(resolve(desktop, "package.json"));
  const vite = resolve(dirname(require.resolve("vite/package.json")), "bin/vite.js");
  server = spawn(
    process.execPath,
    [vite, "--host", "127.0.0.1", "--port", "1427", "--strictPort"],
    { cwd: desktop, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] },
  );
  for (const stream of [server.stdout, server.stderr])
    stream.on("data", (data) => {
      output = (output + data).slice(-8192);
    });
}

const windowSize = { width: 1020, height: 630 };

/** An agent, the preview that connects the chat to it (home/Sprite.tsx names the ids) and its theme. */
const AGENTS = [
  ["codex", "codex", "codex"],
  ["claude-code", "claude", "claude"],
  ["pi", "pi", "pi"],
  ["antigravity", "agy-stream", "antigravity"],
  ["cursor", "cursor", "cursor"],
  ["grok", "grok-stream", "grok"],
  ["opencode", "opencode", "opencode"],
  ["oh-my-pi", "omp", "oh_my_pi"],
  ["hermes", "hermes", "hermes"],
  ["generic", "", "aura"],
];

async function openChanges(page) {
  await page.getByRole("button", { name: "Changes", exact: true }).click();
  await page.getByRole("table", { name: "File line changes" }).waitFor();
}

/** Three views of the app for each agent: light, dark over its terminal, and light with a diff. */
const agentPictures = AGENTS.flatMap(([agent, connection, palette]) => {
  const chat = connection ? `&connection=${connection}` : "";
  const shot = (view, appearance, stage) => ({
    name: `agents/${agent}-${view}`,
    group: "agents",
    viewport: windowSize,
    scale: 2,
    width: 1000,
    quality: 0.86,
    look: { palette, appearance },
    stage,
  });
  return [
    shot("chat", "light", (page) =>
      agent === "generic"
        ? open(page, "preview=settings&page=agents", { composer: false })
        : open(page, `preview=settled${chat}`),
    ),
    shot("terminal", "dark", (page) =>
      terminal(page, `preview=terminal-panel&agent=1&tabs=0&height=260${chat}`),
    ),
    shot("changes", "light", async (page) => {
      await open(page, `preview=settled${chat}`);
      await openChanges(page);
    }),
  ];
});

async function terminal(page, query) {
  await open(page, query);
  await page.locator(".terminal-panel-tab", { hasText: "pnpm dev" }).first().click();
  await page.waitForTimeout(600);
}

/** The browser on the Cadence example, its Download button picked and a note written. */
async function annotate(page) {
  await open(page, "preview=browser");
  const address = page.getByRole("combobox", { name: "Address and search" });
  await address.click();
  await address.fill("localhost:3104/cadence");
  await address.press("Enter");
  await page.getByRole("button", { name: "Reload", exact: true }).waitFor();
  if ((await address.inputValue()) !== "localhost:3104/cadence")
    throw new Error("The browser did not open the Cadence example.");
  await page.getByTestId("browser-annotate").click();
  await page.getByTestId("browser-annotate-hint").waitFor();
  const frame = page.locator("iframe[data-fixture-page]");
  await frame.waitFor();
  await page.waitForTimeout(250);
  // Load the example inside the preview's page, before Ghost freezes the selection.
  await frame.evaluate((el, html) => {
    el.srcdoc = html;
  }, cadence);
  await page.waitForFunction(() => window.browserFixture?.page()?.querySelector("button.download"));
  await page.evaluate(() => window.browserFixture.pick("button.download"));
  await page.getByTestId("browser-note").getByRole("textbox").fill("Show the file size on hover.");
  await page.waitForTimeout(800);
  // Ghost freezes the page at the screen's own density. The fixture redraws it by hand at one
  // pixel per point, so photograph the same page at the same size instead.
  const frozen = page.locator(".browser-picture-frame img");
  const size = await frozen.evaluate((el) => ({ width: el.offsetWidth, height: el.offsetHeight }));
  const still = await page.context().newPage();
  await still.setViewportSize(size);
  await still.setContent(cadence);
  const photograph = (await still.screenshot()).toString("base64");
  await still.close();
  await frozen.evaluate((el, src) => {
    el.src = src;
    return el.decode();
  }, `data:image/png;base64,${photograph}`);
}

/** A whole page of the app over its window: a project's, or the dashboard. */
const panel = (query) => async (page) => {
  await open(page, query, { composer: false });
  await page.locator(".overlay-panel").waitFor();
  await page.waitForTimeout(600);
};

/**
 * Each picture: the window's size, how to bring the app to the state, and what to keep. `target`
 * is the element kept (the whole window without one). `width` is the WebP's width in pixels.
 */
const SHOTS = [
  ...agentPictures,
  {
    name: "window",
    scale: 2,
    viewport: { width: 1440, height: 900 },
    width: 2400,
    stage: (page) =>
      terminal(page, "preview=terminal-panel&agent=1&tabs=0&height=260&agents=lineup&roles=1"),
  },
  {
    name: "browser",
    scale: 3,
    width: 1800,
    viewport: { width: 1480, height: 900 },
    stage: annotate,
    async clip(page) {
      const box = await page.locator(".browser-picture-frame img").boundingBox();
      const width = Math.floor(box.width),
        height = Math.round(width / 1.56);
      const toolbar = await page.locator(".browser-toolbar").boundingBox();
      const clip = { x: Math.round(box.x), y: Math.round(toolbar.y), width, height };
      for (const el of [
        page.locator(".browser-annotate-label"),
        page.locator(".browser-mark"),
        page.getByTestId("browser-note"),
      ]) {
        const bounds = await el.boundingBox();
        if (
          !bounds ||
          bounds.width <= 1 ||
          bounds.y < clip.y - 1 ||
          bounds.y + bounds.height > clip.y + height + 1 ||
          bounds.x < clip.x - 1 ||
          bounds.x + bounds.width > clip.x + width + 1
        )
          throw new Error(
            `Annotation falls outside the browser picture: ${JSON.stringify({ bounds, clip })}`,
          );
      }
      return clip;
    },
  },
  {
    name: "terminal",
    viewport: { width: 1152, height: 584 },
    width: 1800,
    target: ".chat-main",
    stage: (page) =>
      terminal(page, "preview=terminal-panel&agent=1&tabs=0&height=260&agents=lineup&roles=1"),
  },
  {
    name: "changes",
    viewport: { width: 1280, height: 800 },
    target: ".chat-diff",
    scale: 4,
    width: 1600,
    async stage(page) {
      await open(page, "preview=settled");
      await openChanges(page);
      await page.getByRole("button", { name: "Comment on line 4" }).click();
      await page.keyboard.type("Keep the active chat in view when the list scrolls.");
      await page.keyboard.press("Enter");
      await page.getByTestId("diff-comment").first().waitFor();
      // Widen the actual pane until the changed line fits, then take the card on its own.
      const grip = await page
        .getByRole("separator", { name: "Resize Changes panel" })
        .boundingBox();
      if (!grip) throw new Error("Changes panel resize handle is missing");
      const x = grip.x + grip.width / 2;
      const y = grip.y + grip.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x - 72, y, { steps: 8 });
      await page.mouse.up();
      await page.waitForTimeout(400);
      if (
        await page
          .locator(".chat-diff-scroll")
          .first()
          .evaluate((el) => el.scrollWidth > el.clientWidth)
      )
        throw new Error("The changed line would be clipped in the photograph");
    },
  },
  {
    name: "project",
    viewport: { width: 1152, height: 652 },
    width: 1800,
    target: ".overlay-panel",
    stage: panel("preview=project"),
  },
  {
    name: "environment",
    viewport: { width: 1280, height: 800 },
    width: 1800,
    target: ".overlay-panel",
    stage: panel("preview=project&tab=variables"),
  },
  {
    name: "dashboard",
    // Tall enough that the board and its year of line edits fit whole.
    viewport: { width: 1440, height: 1120 },
    width: 1800,
    target: ".overlay-panel",
    stage: panel("preview=dashboard"),
  },
  {
    name: "appearance",
    width: 1600,
    viewport: { width: 1440, height: 1200 },
    async stage(page) {
      await open(page, "preview=settings&page=appearance", { composer: false });
      await page.getByText("Obsidian", { exact: true }).first().waitFor();
    },
    async clip(page) {
      const { y } = await page.getByText("Obsidian", { exact: true }).first().boundingBox();
      return { x: 484, y: Math.round(y) - 425, width: 720, height: 475 };
    },
  },
];

await mkdir(resolve(out, "agents"), { recursive: true });
if (values.png) await mkdir(resolve(values.png, "agents"), { recursive: true });
// Under 2x emulation, headless Chromium's software WebGL draws xterm's glyphs at several times
// their size; without WebGL the terminal keeps its DOM renderer, which draws them as the app does.
const browser = await chromium.launch({
  headless: true,
  args: ["--disable-webgl", "--disable-webgl2"],
});
try {
  for (let attempt = 0; shooting; attempt++) {
    if (server && server.exitCode !== null) throw new Error(output);
    if (attempt > 150) throw new Error(`The desktop preview did not start at ${url}.\n${output}`);
    const ok = await fetch(`${url}/?preview=settled`).then(
      (response) => response.ok && (!server || /ready in/i.test(output)),
      () => false,
    );
    if (ok) break;
    await new Promise((done) => setTimeout(done, 100));
  }
  const sizes = {};
  const queue = SHOTS.filter(wanted);
  const take = async () => {
    for (let shot = queue.shift(); shot; shot = queue.shift())
      sizes[shot.group ?? shot.name] = await photograph(shot);
  };
  await Promise.all([take(), take(), take(), take()]);
  if (Object.keys(sizes).length > 0) await record(sizes);
  if (!values.evidence && wanted({ name: "og" })) await socialCard();
} finally {
  await browser.close();
  server?.kill();
}

/** Takes one picture and writes it. Answers with its size. */
async function photograph(shot) {
  const { palette, appearance } = shot.look ?? { palette: "aura", appearance: "light" };
  const context = await browser.newContext({
    viewport: shot.viewport,
    deviceScaleFactor: shot.scale ?? 3,
    reducedMotion: "reduce",
    colorScheme: appearance,
  });
  const page = await context.newPage();
  looks.set(page, `&theme=${appearance}&palette=${palette}`);
  await shot.stage(page);
  await rename(page);
  await rest(page);
  // Ghost's own theme is the base palette, which the root leaves unnamed.
  const worn = palette === "aura" ? ":not([data-palette])" : `[data-palette="${palette}"]`;
  await page.locator(`html${worn}[data-theme="${appearance}"]`).waitFor({ state: "attached" });
  const target = shot.target ? page.locator(shot.target).first() : null;
  const clip = shot.clip ? await shot.clip(page) : null;
  const capture = target ? await target.screenshot() : await page.screenshot(clip ? { clip } : {});
  // A kept element keeps its own corners; the whole window gets the site's one radius.
  const cssWidth = target
    ? await target.evaluate((node) => node.getBoundingClientRect().width)
    : (clip?.width ?? shot.viewport.width);
  const radius = target
    ? await target.evaluate((node) => Number.parseFloat(getComputedStyle(node).borderTopLeftRadius))
    : 12;
  const width = shot.width ?? capture.readUInt32BE(16);
  if (values.png) await writeFile(resolve(values.png, `${shot.name}.png`), capture);
  const size = await encode(
    context,
    capture,
    `${shot.name}.webp`,
    width,
    (radius * width) / cssWidth,
    shot.quality,
  );
  await context.close();
  return size;
}

/** Opens a preview in the look its picture asks for, and waits until it has joined. */
async function open(page, query, { composer = true } = {}) {
  await page.goto(`${url}/?${query}${looks.get(page)}`);
  if (composer) await page.getByTestId("composer-input").waitFor({ state: "attached" });
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(2, 2);
  await page.waitForTimeout(1200);
}

/** Nothing under the hand or focused: no hover fill, no focus ring, no tooltip. */
async function rest(page) {
  const { width, height } = page.viewportSize();
  await page.mouse.move(width - 1, height - 1);
  await page.evaluate(() =>
    document.activeElement instanceof HTMLElement ? document.activeElement.blur() : null,
  );
  await page.waitForTimeout(400);
}

/** The fixture project's old name, as the app is called now, and the examples' own names. */
async function rename(page) {
  await page.evaluate(() => {
    const names = {
      auracode: "ghost",
      "Acme · Pricing": "Cadence",
      "First model": "Default",
      "Synthetic fixture: no vendor command can run here.": "Up to date",
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      for (const [from, to] of Object.entries(names))
        if (node.nodeValue?.includes(from)) node.nodeValue = node.nodeValue.replaceAll(from, to);
  });
}

/**
 * Writes `capture` (a PNG) as WebP `width` px wide, its corners rounded to `radius` output px on a
 * transparent ground, so the page behind shows round them.
 */
async function encode(context, capture, name, width, radius, quality = 0.92) {
  const encoder = await context.newPage();
  const dataUrl = await encoder.evaluate(
    async ({ source, width, radius, quality }) => {
      const image = new Image();
      image.src = source;
      await image.decode();
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = Math.round((width * image.height) / image.width);
      const context = canvas.getContext("2d");
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
      context.beginPath();
      context.roundRect(0, 0, canvas.width, canvas.height, radius);
      context.clip();
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL("image/webp", quality);
    },
    { source: `data:image/png;base64,${capture.toString("base64")}`, width, radius, quality },
  );
  const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(",") + 1), "base64");
  await writeFile(resolve(out, name), bytes);
  const [w, h] = [width, Math.round((width * capture.readUInt32BE(20)) / capture.readUInt32BE(16))];
  console.log(`${name}: ${w}x${h}, ${bytes.length} bytes`);
  await encoder.close();
  return { width: w, height: h };
}

/** Writes the pictures' sizes into app/product-images.json, keeping those not taken this time. */
async function record(sizes) {
  const before = JSON.parse(await readFile(sizesFile, "utf8").catch(() => "{}"));
  const all = { ...before, ...sizes };
  const names = [...new Set(SHOTS.map((shot) => shot.group ?? shot.name))];
  const ordered = Object.fromEntries(
    names.filter((name) => all[name]).map((name) => [name, all[name]]),
  );
  await writeFile(sizesFile, `${JSON.stringify(ordered, null, 2)}\n`);
}

/**
 * The link-preview card, 1200x630, and GitHub's, 1280x640: the home page's opening in miniature.
 * The painted sky, the lockup, the statement with the ghost between its words, and under them the
 * window, cut off by the card's foot. The colours are the site's own tokens and the faces come from
 * the fonts packages; nothing is fetched.
 */
async function socialCard() {
  const face = async (from, name, file) => {
    const fonts = createRequire(resolve(from, "package.json"));
    const bytes = await readFile(
      resolve(dirname(fonts.resolve(`${name}/package.json`)), "files", file),
    );
    return bytes.toString("base64");
  };
  const geist = await face(
    resolve(root, "packages/ui"),
    "@fontsource-variable/geist",
    "geist-latin-wght-normal.woff2",
  );
  const serif = await face(
    web,
    "@fontsource-variable/source-serif-4",
    "source-serif-4-latin-opsz-normal.woff2",
  );
  const data = async (path) =>
    `data:image/webp;base64,${(await readFile(path)).toString("base64")}`;
  const [picture, sky] = [
    await data(resolve(out, "window.webp")),
    await data(resolve(web, "public/art/sky.webp")),
  ];
  const [vw, vh] = LOGO_VIEWBOX;
  const ghost = (className) =>
    `<svg class="${className}" viewBox="0 0 ${vw} ${vh}"><path fill="${LOGO_COLOR}" fill-rule="evenodd" d="${LOGO_PATH}"/></svg>`;
  const [tokens] = (await readFile(resolve(web, "app/styles/base.css"), "utf8")).match(
    /:root \{[^}]*\}/,
  );
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    ${tokens}
    @font-face { font-family: Geist; font-weight: 100 900; src: url(data:font/woff2;base64,${geist}) format("woff2"); }
    @font-face { font-family: Serif; font-weight: 200 900; src: url(data:font/woff2;base64,${serif}) format("woff2"); }
    html, body { margin: 0; }
    body { box-sizing: border-box; width: 100vw; height: 100vh; overflow: hidden; background: url(${sky}) 50% 0 / cover; color: var(--s-ink); font-family: Geist, sans-serif; text-align: center; -webkit-font-smoothing: antialiased; }
    header { display: flex; align-items: center; justify-content: center; gap: 10px; padding-top: 40px; font-size: 26px; line-height: 28px; font-weight: 600; letter-spacing: -0.03em; }
    .mark { flex: none; width: 48px; height: ${Math.round((48 * vh) / vw)}px; }
    h1 { margin: 26px 0 0; font: 400 104px/104px Serif, serif; font-variation-settings: "opsz" 60; letter-spacing: -0.04em; }
    .set { display: inline-block; width: 0.94em; height: ${((0.94 * vh) / vw).toFixed(3)}em; margin: 0 0.1em 0 0.24em; vertical-align: -0.19em; }
    figure { width: 1000px; margin: 40px auto 0; }
    figure img { display: block; width: 100%; height: auto; border-radius: 16px; box-shadow: var(--m-float); }
  </style></head><body>
    <header>${ghost("mark")}<span>Ghost ADE</span></header>
    <h1>Many agents.<br>One${ghost("set")}window.</h1>
    <figure><img src="${picture}" alt=""></figure>
  </body></html>`;
  for (const { path, width, height, scale } of CARDS) {
    const context = await browser.newContext({
      viewport: { width, height },
      deviceScaleFactor: scale,
    });
    const page = await context.newPage();
    await page.setContent(html);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((image) => image.decode()));
    });
    const card = await page.screenshot({ type: "jpeg", quality: 90 });
    await writeFile(resolve(root, path), card);
    if (values.png) await writeFile(resolve(values.png, basename(path)), card);
    console.log(`${path}: ${width * scale}x${height * scale}, ${card.length} bytes`);
    await context.close();
  }
}
