/**
 * Takes the website's pictures of the app again, from the app itself (studio.mjs):
 *
 * - film: the film on the home page, public/product/film and app/film.json (film.mjs).
 * - agents: the app at work with each agent, in that agent's own theme and always in light
 *   (home/Agents.tsx), public/product/agents. All are chats of one workspace
 *   (apps/desktop/src/dev/agentWindowsPreview.tsx) and each shows something else: a finished answer,
 *   a plan, an edit, a permission, the terminal, a diagram, waiting messages, a question, a table.
 *   Each is taken in a wide window and in an upright one, dot for dot for every screen (WINDOWS).
 * - og: the card a link to the site is shown with, public/og.jpg, and GitHub's own card for the
 *   repository, docs/design/brand/github-social.jpg, for the owner to upload. Both are the home
 *   page's opening in miniature (opening.mjs): the statement, and the app's window under it, cut off
 *   by the card's foot, with the ghost looking over its edge.
 *
 * Usage: node apps/web/scripts/product-images.mjs [--server http://127.0.0.1:1427]
 *   [--only film|agents|og] [--out folder]
 * Without --server it starts the desktop's Vite on 127.0.0.1:1427 (strictPort) and stops it after.
 * --out writes everything into another folder instead, to look at.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { film } from "./film.mjs";
import { appWindow, opening } from "./opening.mjs";
import {
  DENSITY,
  keep,
  launch,
  open,
  photographer,
  preview,
  rest,
  root,
  sitting,
  web,
} from "./studio.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    only: { type: "string", multiple: true },
    out: { type: "string" },
  },
});
const wanted = (name) => !values.only || values.only.includes(name);
const product = values.out ? resolve(values.out) : resolve(web, "public/product");

/**
 * The windows the agents are photographed in, and how many pixels wide each picture is. The wide one,
 * the smallest the app has, stands 600 points wide on the page: its pictures have the pixels of that
 * at 100, 150, 200 and 300 percent, so on each such screen a pixel of theirs is one of its own. A
 * phone shows the upright one, its sidebar closed to the agents' marks, so its letters can be read;
 * its finest picture is for the densest screens, 344 points wide with three and a half dots to one.
 */
const WINDOWS = [
  { name: "", width: 960, height: 640, pixels: [600, 900, 1200, 1800] },
  { name: "tall-", width: 576, height: 720, pixels: [720, 1080, 1224] },
];

/**
 * An agent (home/Sprite.tsx names the ids), its theme, whose chat it is in the workspace they share
 * (apps/desktop/src/dev/agentWindowsPreview.tsx), and what is done there before the picture.
 */
const AGENTS = [
  ["claude-code", "claude", "claude"],
  ["codex", "codex", "codex"],
  ["cursor", "cursor", "cursor", edited],
  ["grok", "grok", "grok"],
  ["opencode", "opencode", "opencode", serving],
  ["antigravity", "antigravity", "antigravity"],
  ["pi", "pi", "pi"],
  ["oh-my-pi", "oh_my_pi", "omp"],
  ["hermes", "hermes", "hermes"],
];

const { url, stop } =
  wanted("film") || wanted("agents") || wanted("og") ? await preview(values.server) : {};
const browser = await launch();
try {
  if (wanted("film"))
    await film({
      browser,
      url,
      out: resolve(product, "film"),
      data: values.out ? resolve(product, "film.json") : resolve(web, "app/film.json"),
    });
  if (wanted("agents")) await agents();
  if (wanted("og")) await cards();
} finally {
  await browser.close();
  stop();
}

/** The app at work with each agent. */
async function agents() {
  const todo = AGENTS.flatMap((agent) => WINDOWS.map((window) => [window, ...agent]));
  const take = async () => {
    for (let next = todo.shift(); next; next = todo.shift()) {
      const [window, agent, palette, chat, stage] = next;
      const page = await sitting(browser, window, "light");
      await open(
        page,
        `${url}/?preview=agent-windows&agent=${chat}&theme=light&palette=${palette}`,
      );
      await stage?.(page);
      if (window.name) {
        await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
        await page.waitForTimeout(600);
      }
      await rest(page);
      const worn = `html[data-palette="${palette}"][data-theme="light"]`;
      await page.locator(worn).waitFor({ state: "attached" });
      const at = await photographer(page);
      for (const wide of window.pixels) {
        const name = `${agent}-${window.name}${wide}.webp`;
        const bytes = await keep(resolve(product, "agents", name), await at(wide / window.width));
        console.log(`agents/${name}: ${bytes} bytes`);
      }
      await page.context().close();
    }
  };
  await Promise.all([take(), take(), take(), take()]);
}

/** The edit opened, so its lines are seen. */
async function edited(page) {
  await page.getByTestId("tool-group").filter({ hasText: "src/export.ts" }).click();
  await page.locator(".chat-diff").waitFor();
  await page.waitForTimeout(700);
}
/** The server's terminal under the chat, low enough for all that was said above it. */
async function serving(page) {
  await page.locator(".terminal-panel-tab", { hasText: "pnpm dev" }).first().click();
  const edge = page.locator(".terminal-panel-resizer");
  for (let step = 0; step < 3; step++) await edge.press("ArrowDown");
  await page.waitForTimeout(700);
}
/** The cards a link is shown with. */
async function cards() {
  const [width, wide] = [1200, 1120];
  const app = await appWindow(browser, url, { appearance: "light", wide });
  for (const [path, height] of [
    [values.out ? resolve(product, "og.jpg") : resolve(web, "public/og.jpg"), 630],
    [
      values.out
        ? resolve(product, "github-social.jpg")
        : resolve(root, "docs/design/brand/github-social.jpg"),
      600,
    ],
  ]) {
    const picture = await opening(browser, {
      app,
      appearance: "light",
      wide,
      width,
      height,
      statement: ["Your coding agents,", "in one window."],
    });
    // What reads these takes JPEG. Its color is kept at every dot, so small letters stay clean.
    const card = await sharp(picture)
      .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
      .toBuffer();
    await mkdir(resolve(path, ".."), { recursive: true });
    await writeFile(path, card);
    console.log(`${basename(path)}: ${width * DENSITY}x${height * DENSITY}, ${card.length} bytes`);
  }
}
