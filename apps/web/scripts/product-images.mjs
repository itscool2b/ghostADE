/**
 * Regenerates the website's pictures of the app (apps/web/public/product) from the desktop app
 * itself: its development previews (fixtures only, no agent, no prompt, nothing fetched), in the
 * Void dark palette at 3x or higher for published views, encoded through Chromium's canvas into WebP. Nothing is drawn by hand:
 * every picture is the app as it renders. The previews' fixture project is called "auracode", the
 * app's first name; the pictures show it as "ghost", the repository's name.
 *
 * - handoff and picker: a chat and the agent menu; handoff-codex, -cursor, -opencode and -pi: the
 *   same chat handed to each.
 * - factory-goal and factory: one goal typed into Software Factory, and the board it became.
 * - team, routes and report: its two workers, what each kind of work runs on, and one report.
 * - appearance: Ghost’s six colorways.
 * - remote and remote-window: one chat on a phone and on the computer, waiting for an answer, and
 *   the same two once it is answered (-done).
 * - window and terminal: a full desktop reference and the chat with its terminal for the gallery.
 * - sidebar: the Projects list, with one open chat.
 * - models: the current model and thinking level in the open chat picker.
 * - chat: a finished answer with the default Comfortable text size.
 * - changes: the full diff card, with a comment on one line.
 * - browser: the browser beside a chat, a part of the page picked to send to the agent.
 * - project: a project's page, its overview.
 * - environment: the same page's variables, a secret among them.
 * - dashboard: the board over every chat.
 *
 * Each picture's size goes into app/product-images.json, which the site reads for width and height,
 * with the places of its `parts` where the page moves or marks something in it.
 * Then the link-preview card (public/og.jpg, 1200x630): the home page's opening in miniature, the
 * statement over the handoff, with the wing and its wake beside it.
 *
 * Usage: node apps/web/scripts/product-images.mjs [--server http://127.0.0.1:1427] [--only name]
 *   [--png folder]   (--only og makes the card alone, from the existing handoff picture)
 * Without --server it starts the desktop's Vite on 127.0.0.1:1427 (strictPort) and stops it after.
 * Run the web dev server on localhost:1429 for remote and remote-chat, or pass --web-server.
 * --evidence puts the product shots under target/product-browser for inspection.
 * --png also writes each capture as PNG into a folder of your choice, to look at.
 */
import { spawn } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import { LOGO_PATH, LOGO_VIEWBOX } from "../../../packages/ui/src/graphite/logoPaths.ts";
import { BOUNDS, draw, STILL } from "../app/home/flight.ts";
import { cadence } from "./cadence.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    "web-server": { type: "string" },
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
const site = new URL("/remote", values["web-server"] ?? "http://localhost:1429");
const PALETTE = "void";

const wanted = (name) => !values.only || values.only.includes(name);
/** Whether any picture of the app is wanted, rather than only the card made from one. */
const shooting = !values.only || values.only.some((name) => name !== "og");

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

/**
 * Each picture: the window's size, how to bring the app to the state, and what to keep. `target`
 * is the element kept (the whole window without one). `width` is the WebP's width in pixels.
 * `parts` are the elements whose places are recorded with it.
 */
const desktopSize = { width: 1440, height: 1180 };
const windowSize = { width: 1020, height: 630 };

async function handoff(page) {
  await open(page, "preview=settled&agents=lineup&connection=claude-stream");
}

async function chooseAgent(page) {
  await handoff(page);
  await page.locator(".chat-composer .chat-agent-pill summary").click();
  await page.getByTestId("agent-pill-choice").first().waitFor();
}

/**
 * The chat before it is handed on, and handed to each agent in the menu. Everything above the
 * window's foot is the same whoever it goes to, so all but the first keep only the foot.
 */
const handoffPictures = [undefined, "Codex", "Cursor", "OpenCode", "Pi"].flatMap((agent, index) => {
  const stage = async (page) => {
    if (!agent) return handoff(page);
    await chooseAgent(page);
    await page.getByTestId("agent-pill-choice").filter({ hasText: agent }).first().click();
    await page.getByTestId("pending-handoff").waitFor();
  };
  const name = ["handoff", agent?.toLowerCase()].filter(Boolean).join("-");
  /** The foot of a clip, from just over the line that says who takes the next turn. */
  const foot = (clip, top) =>
    index > 1 ? { ...clip, y: top, height: clip.y + clip.height - top } : clip;
  return [
    {
      name,
      viewport: windowSize,
      stage,
      scale: 2,
      clip: async () => foot({ x: 0, y: 0, ...windowSize }, 464),
    },
    // A phone gets the end of the answer and the message box.
    {
      name: `${name}-detail`,
      viewport: { width: 764, height: 580 },
      stage,
      width: 1296,
      clip: async () => foot({ x: 256, y: 218, width: 500, height: 354 }, 414),
    },
  ];
});

async function board(page) {
  await open(page, "preview=factory", { composer: false });
  await page.getByTestId("project-board").waitFor();
}

async function goal(page) {
  await open(page, "preview=factory&case=empty", { composer: false });
  await page.getByTestId("factory-task-text").fill("Move billing to a new queue with no downtime.");
}

/** Software Factory before its one goal is sent, and after. */
const factoryPictures = [
  { name: "factory-goal", stage: goal, parts: '[data-testid="factory-task-send"]' },
  {
    name: "factory",
    stage: board,
    parts: '[data-testid="factory-task"], [data-testid="project-task"]',
  },
].flatMap((shot) => [
  { ...shot, viewport: { width: 1120, height: 740 }, target: ".overlay-panel", scale: 2 },
  // A phone gets the goal and the first two lanes, one under the other.
  {
    ...shot,
    name: `${shot.name}-detail`,
    viewport: { width: 600, height: 900 },
    width: 1296,
    async clip(page) {
      const { x, y } = await page.getByTestId("factory-task").boundingBox();
      return { x: x - 8, y: y - 8, width: 552, height: 622 };
    },
  },
]);

async function terminal(page) {
  await open(page, "preview=terminal-panel&agent=1&tabs=0&height=260&agents=lineup&roles=1");
  await page.locator(".terminal-panel-tab", { hasText: "pnpm dev" }).first().click();
  await page.waitForTimeout(600);
}

async function coordinator(page, report) {
  await board(page);
  await page.getByTestId("project-tab-agents").click();
  await page.getByRole("button", { name: "Open Coordinator's chat" }).click();
  const team = page.getByTestId("coordinator-team");
  await team.getByTestId("team-worker").first().waitFor();
  if (report) {
    await team
      .getByTestId("team-worker")
      .filter({ hasText: "runbook" })
      .locator(".g-card-open")
      .click();
    await team.getByText(/Rewrote docs/).waitFor();
    await team
      .getByText("View transcript")
      .evaluate((link) => link.scrollIntoView({ block: "end" }));
  }
}

/** The kinds of work in the middle of the list, three agents among them, some by rule. */
const routes = {
  async stage(page) {
    await board(page);
    await page.getByTestId("project-tab-agents").click();
    await page.getByTestId("factory-routes").scrollIntoViewIfNeeded();
  },
  async clip(page) {
    const row = (kind) => page.locator(`[data-test-kind="${kind}"]`).boundingBox();
    const { x, y, width } = await row("implementation");
    const last = await row("writing");
    return { x, y: y + 1, width, height: last.y + last.height - y - 1 };
  },
};
// Clip the actual cards. Their intrinsic height keeps the unrelated test transcript out.
const compact = { width: 765, height: 1180 };
const report = {
  stage: (page) => coordinator(page, true),
  target: '[data-testid="team-worker"]:has-text("runbook")',
};
const teamPictures = [
  {
    name: "team",
    viewport: compact,
    stage: (page) => coordinator(page),
    target: '[data-testid="coordinator-team"]',
    scale: 4,
  },
  { ...routes, name: "routes", viewport: { width: 765, height: 1500 } },
  { ...routes, name: "routes-detail", viewport: { width: 520, height: 1500 } },
  { ...report, name: "report", viewport: { width: 860, height: 1180 } },
  { ...report, name: "report-detail", viewport: compact, scale: 4 },
];

async function modelMenu(page) {
  await open(page, "preview=settled&agents=lineup&model=opus");
  await page.locator(".chat-model-popover > summary").first().click();
  await page.locator('[data-picker-value="opus"][aria-pressed="true"]').first().waitFor();
}

async function comfortable(page) {
  await open(page, "preview=settled");
  await page.locator('html[data-text-size="comfortable"]').waitFor({ state: "attached" });
}

async function projectMenu(page) {
  await open(page, "preview=tour&sidebar&open");
  await page.getByTestId("project-menu").first().click();
  await page.getByText("Variables and secrets", { exact: true }).waitFor();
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

/** The paired chat with a photo and a note, on a phone. */
async function pairedChat(page) {
  await page.goto(`${site}?fixture&view=chat-images&theme=${PALETTE}&appearance=dark`);
  await page
    .locator(`html[data-palette="${PALETTE}"][data-theme="dark"]`)
    .waitFor({ state: "attached" });
  await page
    .locator(".remote-user img")
    .first()
    .evaluate((image) => image.decode());
  await page.evaluate(() => document.fonts.ready);
}

async function openNote(page) {
  await page.locator(".remote-document summary").click();
  // The transcript follows its end as the note opens. Let it, then go back to the message.
  await page.waitForTimeout(400);
  const top = await page.locator(".remote-transcript").evaluate(async (node) => {
    node.scrollTo(0, 0);
    await new Promise((done) => setTimeout(done, 200));
    return node.scrollTop;
  });
  if (top !== 0) throw new Error("The paired chat does not stay at its first message.");
}

/** Three screens of the same paired chat, side by side, cut by the foot of a window's plate. */
async function phones(page) {
  const screens = [];
  for (const act of [
    openNote,
    (phone) => phone.getByRole("button", { name: "Open Frames.png" }).click(),
    (phone) => phone.getByRole("button", { name: "Model and agent" }).click(),
  ]) {
    const phone = await page.context().newPage();
    await phone.setViewportSize({ width: 390, height: 844 });
    await pairedChat(phone);
    await act(phone);
    await rest(phone);
    screens.push((await phone.screenshot()).toString("base64"));
    await phone.close();
  }
  await page.setContent(`<!doctype html><html data-palette="${PALETTE}" data-theme="dark"><style>
    body { margin: 0; height: 100vh; overflow: hidden; display: flex; align-items: start; justify-content: center; gap: 24px; padding-top: 40px; box-sizing: border-box; background: #0a0a0a; }
    img { width: 296px; border-radius: 24px; box-shadow: 0 0 0 1px #2e2e2e; }
  </style><body>${screens.map((screen) => `<img alt="" src="data:image/png;base64,${screen}">`).join("")}</body></html>`);
  await page.evaluate(() => Promise.all([...document.images].map((image) => image.decode())));
}

/** A phone gets the part of the window that changed: `wide` pixels of it, twelve by eleven. */
const part = (x, y, wide) => ({ x, y, width: wide, height: Math.round((wide * 11) / 12) });

/**
 * Recently shipped stacks these in depth, so each is a whole window of one size. When a release
 * leaves the list, its two pictures go with it.
 */
const shippedPictures = [
  {
    name: "models",
    stage: modelMenu,
    // Narrow enough for the whole message box, and tall enough that the menu opens below the answer.
    detail: { viewport: { width: 764, height: 1080 }, clip: async () => part(256, 598, 508) },
  },
  {
    name: "chat",
    stage: comfortable,
    // Narrower, so the lines wrap for a phone, and tall enough that the answer fits whole.
    detail: { viewport: { width: 740, height: 780 }, clip: async () => part(258, 8, 474) },
  },
  {
    name: "remote-chat",
    stage: phones,
    detail: {
      viewport: { width: 480, height: 844 },
      clip: async () => part(0, 0, 480),
      stage: async (page) => {
        await pairedChat(page);
        await openNote(page);
      },
    },
  },
  { name: "sidebar", stage: projectMenu, detail: { clip: async () => part(0, 252, 408) } },
  { name: "annotations", stage: annotate, detail: { clip: async () => part(0, 82, 498) } },
].flatMap(({ name, stage, detail }) => [
  { name, viewport: windowSize, stage, scale: 2 },
  { name: `${name}-detail`, viewport: windowSize, stage, width: 1296, ...detail },
]);

/** One chat on the computer and on a phone: while it waits for an answer, and once it has one. */
const answerPictures = [false, true].flatMap((answered) => {
  const settle = (page) => {
    const button = page.getByRole("button", { name: "Allow once", exact: true });
    return answered ? page.getByText("The small window holds up.").waitFor() : button.waitFor();
  };
  const name = answered ? "remote-window-done" : "remote-window";
  const stage = async (page) => {
    const preview = answered ? "answered" : "permission";
    await open(page, `preview=${preview}&remote=on&agents=lineup`, { composer: answered });
    await settle(page);
  };
  return [
    { name, viewport: windowSize, stage, scale: 2 },
    // On a phone's screen most of the window is behind the phone: the chat alone, at its left.
    {
      name: `${name}-detail`,
      viewport: { width: 764, height: 580 },
      stage,
      width: 1296,
      clip: async () => ({ x: 256, y: 8, width: 500, height: 564 }),
    },
    {
      name: answered ? "remote-done" : "remote",
      viewport: { width: 390, height: 844 },
      width: 780,
      async stage(page) {
        const view = answered ? "chat-answered" : "chat-asking";
        await page.goto(`${site}?fixture&view=${view}&theme=${PALETTE}&appearance=dark`);
        await settle(page);
        await page.evaluate(() => document.fonts.ready);
      },
    },
  ];
});

const SHOTS = [
  ...handoffPictures,
  {
    name: "picker",
    viewport: windowSize,
    stage: chooseAgent,
    target: ".chat-popover-panel:has(.chat-agent-menu)",
    scale: 4,
  },
  ...factoryPictures,
  ...teamPictures,
  ...shippedPictures,
  {
    name: "plan",
    viewport: desktopSize,
    async stage(page) {
      await open(page, "preview=plan", { composer: false });
      await page.getByRole("button", { name: "Accept plan" }).waitFor();
    },
    target: '[data-kind="plan-approval"][data-resolved="false"]',
  },
  {
    name: "appearance",
    scale: 4,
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
  ...answerPictures,
  {
    name: "window",
    scale: 2,
    viewport: { width: 1440, height: 900 },
    width: 2400,
    stage: terminal,
  },
  {
    name: "terminal",
    viewport: { width: 1152, height: 584 },
    target: ".chat-main",
    stage: terminal,
  },
  {
    name: "changes",
    viewport: { width: 1280, height: 800 },
    target: ".chat-diff",
    scale: 6,
    async stage(page) {
      await open(page, "preview=settled");
      await page.getByRole("button", { name: "Changes", exact: true }).click();
      await page.getByRole("table", { name: "File line changes" }).waitFor();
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
    name: "browser",
    scale: 4,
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
    name: "project",
    viewport: { width: 1152, height: 652 },
    target: ".overlay-panel",
    async stage(page) {
      await open(page, "preview=project", { composer: false });
      await page.locator(".overlay-panel").waitFor();
      await page.waitForTimeout(600);
    },
  },
  {
    name: "environment",
    viewport: { width: 1280, height: 800 },
    target: ".overlay-panel",
    async stage(page) {
      await open(page, "preview=project&tab=variables", { composer: false });
      await page.locator(".overlay-panel").waitFor();
      await page.waitForTimeout(600);
    },
  },
  {
    name: "dashboard",
    // Tall enough that the board and its year of line edits fit whole.
    viewport: { width: 1440, height: 1120 },
    target: ".overlay-panel",
    async stage(page) {
      await open(page, "preview=dashboard", { composer: false });
      await page.locator(".overlay-panel").waitFor();
      await page.waitForTimeout(600);
    },
  },
];

await mkdir(out, { recursive: true });
if (values.png) await mkdir(values.png, { recursive: true });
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
  for (const shot of SHOTS) {
    if (!wanted(shot.name)) continue;
    const scale = shot.scale ?? 3;
    const context = await browser.newContext({
      viewport: shot.viewport,
      deviceScaleFactor: scale,
      reducedMotion: "reduce",
      colorScheme: "dark",
    });
    const page = await context.newPage();
    await shot.stage(page);
    await rename(page);
    await rest(page);
    await page
      .locator(`html[data-palette="${PALETTE}"][data-theme="dark"]`)
      .waitFor({ state: "attached" });
    const target = shot.target ? page.locator(shot.target).first() : null;
    const clip = shot.clip ? await shot.clip(page) : null;
    const capture = target
      ? await target.screenshot()
      : await page.screenshot(clip ? { clip } : {});
    // A kept element keeps its own corners; the whole window gets the site's one radius.
    const cssWidth = target
      ? await target.evaluate((node) => node.getBoundingClientRect().width)
      : (clip?.width ?? shot.viewport.width);
    const radius = target
      ? await target.evaluate((node) =>
          Number.parseFloat(getComputedStyle(node).borderTopLeftRadius),
        )
      : 12;
    const width = shot.width ?? capture.readUInt32BE(16);
    const parts =
      shot.parts && (await places(page, shot.parts, clip ?? (await target.boundingBox())));
    if (values.png) await writeFile(resolve(values.png, `${shot.name}.png`), capture);
    sizes[shot.name] = await encode(
      context,
      capture,
      `${shot.name}.webp`,
      width,
      (radius * width) / cssWidth,
    );
    if (parts) sizes[shot.name].parts = parts;
    await context.close();
  }
  if (Object.keys(sizes).length > 0) await record(sizes);
  if (!values.evidence && wanted("og")) await socialCard();
} finally {
  await browser.close();
  server?.kill();
}

/** Opens a preview in dark mode and waits until it has joined and its fonts are in. */
async function open(page, query, { composer = true } = {}) {
  await page.goto(`${url}/?${query}&theme=dark&palette=${PALETTE}`);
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

/** The fixture project's old name, as the app is called now, and the example page's own title. */
async function rename(page) {
  await page.evaluate(() => {
    const names = { auracode: "ghost", "Acme · Pricing": "Cadence" };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode())
      for (const [from, to] of Object.entries(names))
        if (node.nodeValue?.includes(from)) node.nodeValue = node.nodeValue.replaceAll(from, to);
  });
}

/** Where the elements that lie whole within `kept` are: left, top, width and height, in hundredths of it. */
async function places(page, selector, kept) {
  const boxes = await Promise.all(
    (await page.locator(selector).all()).map((el) => el.boundingBox()),
  );
  const found = boxes
    .map(({ x, y, width, height }) => [
      ((x - kept.x) / kept.width) * 100,
      ((y - kept.y) / kept.height) * 100,
      (width / kept.width) * 100,
      (height / kept.height) * 100,
    ])
    .filter(([x, y, width, height]) => x >= 0 && y >= 0 && x + width <= 100 && y + height <= 100);
  if (found.length === 0) throw new Error(`Nothing in the picture is ${selector}`);
  return found.map((box) => box.map((value) => Number(value.toFixed(2))));
}

/**
 * Writes `capture` (a PNG) as WebP `width` px wide, its corners rounded to `radius` output px on a
 * transparent ground, so the page behind shows round them.
 */
async function encode(context, capture, name, width, radius) {
  const encoder = await context.newPage();
  const dataUrl = await encoder.evaluate(
    async ({ source, width, radius }) => {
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
      return canvas.toDataURL("image/webp", 0.94);
    },
    { source: `data:image/png;base64,${capture.toString("base64")}`, width, radius },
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
  const ordered = Object.fromEntries(
    SHOTS.filter((shot) => all[shot.name]).map((shot) => [shot.name, all[shot.name]]),
  );
  await writeFile(sizesFile, `${JSON.stringify(ordered, null, 2)}\n`);
}

/**
 * The link-preview card, 1200x630: the home page's opening in miniature. The wordmark, the
 * headline in Geist, and under them the window picture standing on the site's black inside its
 * hairline, cut off by the card's foot, with the wing flying beside the headline. The colours are the site's own tokens and the faces come from the fonts
 * packages; nothing is fetched.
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
  const picture = await readFile(resolve(out, "handoff.webp"));
  const [vw, vh] = LOGO_VIEWBOX;
  // The wing's height from its width, set outright: a flex row leaves an SVG sized by its viewBox
  // alone with no height.
  const wing = { width: 46, height: Math.round((46 * vh) / vw) };
  const [tokens] = (await readFile(resolve(web, "app/styles/base.css"), "utf8")).match(
    /:root \{[^}]*\}/,
  );
  // The wing as home/Wing.tsx stands it before it moves (home/flight.ts).
  const { air, body, ink, eyes } = draw(STILL);
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    ${tokens}
    @font-face { font-family: Geist; font-weight: 100 900; src: url(data:font/woff2;base64,${geist}) format("woff2"); }
    html, body { margin: 0; }
    body { box-sizing: border-box; width: 1200px; height: 630px; overflow: hidden; padding: 48px 72px 0; background: var(--s-bg); color: var(--s-ink); font-family: Geist, sans-serif; -webkit-font-smoothing: antialiased; }
    header { display: flex; align-items: center; gap: 12px; font-size: 26px; line-height: 28px; font-weight: 500; letter-spacing: -0.02em; }
    header svg { flex: none; width: ${wing.width}px; height: ${wing.height}px; }
    h1 { margin: 46px 0 0; font-size: 88px; line-height: 87px; font-weight: 400; letter-spacing: -0.06em; }
    figure { position: relative; margin: 42px 0 0; }
    figure img { display: block; width: 100%; height: auto; border-radius: 16px 16px 0 0; box-shadow: 0 0 0 1px rgb(255 255 255 / 0.09); }
    .flight { overflow: visible; position: absolute; top: 26px; right: 72px; width: 440px; fill: var(--s-ink); }
  </style></head><body>
    <header><svg viewBox="0 0 ${vw} ${vh}" aria-hidden="true"><path fill="#fff" fill-rule="evenodd" d="${LOGO_PATH}"/></svg>Ghost</header>
    <h1>Many agents.<br>One window.</h1>
    <svg class="flight" viewBox="${BOUNDS}">
      <path d="${air}" opacity="0.7"/>
      <path d="${body}" style="fill: var(--s-bg)"/>
      <path d="${ink + eyes}"/>
    </svg><figure>
      <img src="data:image/webp;base64,${picture.toString("base64")}" alt="">
    </figure>
  </body></html>`;
  const context = await browser.newContext({
    viewport: { width: 1200, height: 630 },
    deviceScaleFactor: 1,
    colorScheme: "dark",
  });
  try {
    const page = await context.newPage();
    await page.setContent(html);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await document.querySelector("img").decode();
    });
    const bytes = await page.screenshot({ type: "jpeg", quality: 95 });
    await writeFile(resolve(web, "public/og.jpg"), bytes);
    if (values.png) await writeFile(resolve(values.png, "og.png"), await page.screenshot());
    console.log(`og.jpg: 1200x630, ${bytes.length} bytes`);
  } finally {
    await context.close();
  }
}
