/**
 * Takes the repository README's pictures again (.github/assets/readme) from the app itself, as
 * product-images.mjs does for the website (studio.mjs), in Ghost's own theme, light and dark. GitHub
 * shows the one that matches the reader's appearance (<picture> in README.md).
 *
 * - hero: the home page's opening in miniature (opening.mjs): the window at work, with its chats, one
 *   of them, and the page that chat is about, rising from the ghost's blue, the ghost half out of it.
 * - menu: the model menu with Plan and build open.
 * - plan: a plan waiting for review, offering Accept and build with.
 *
 * The logo over them is a file of the brand's (docs/design/brand).
 *
 * Usage: node apps/web/scripts/readme-images.mjs [--server http://127.0.0.1:1427] [--out folder]
 * Without --server it starts the desktop's Vite on 127.0.0.1:1427 (strictPort) and stops it after.
 * --out writes everything into another folder instead, to look at.
 */
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { appWindow, opening } from "./opening.mjs";
import { keep, launch, open, preview, rename, rest, root, sitting } from "./studio.mjs";

const { values } = parseArgs({ options: { server: { type: "string" }, out: { type: "string" } } });
const out = resolve(values.out ?? resolve(root, ".github/assets/readme"));
await mkdir(out, { recursive: true });

const { url, stop } = await preview(values.server);
const browser = await launch();
try {
  await Promise.all(
    ["light", "dark"].flatMap((appearance) => [
      hero(appearance),
      menu(appearance),
      plan(appearance),
    ]),
  );
} finally {
  await browser.close();
  stop();
}

async function write(name, photograph, options) {
  console.log(`${name}: ${await keep(resolve(out, name), photograph, options)} bytes`);
}

/** GitHub shows it some 840 points wide, whatever color its page has. */
async function hero(appearance) {
  const wide = 1200;
  const app = await appWindow(browser, url, { appearance, wide });
  await write(
    `hero-${appearance}.webp`,
    await opening(browser, { app, appearance, wide, width: 1280 }),
  );
}

async function menu(appearance) {
  const page = await sitting(browser, { width: 1440, height: 900 }, appearance);
  await open(
    page,
    `${url}/?preview=settled&theme=${appearance}&palette=aura&agents=lineup&roles=1`,
  );
  await page.locator(".chat-model-popover > summary").first().click();
  await page.locator(".chat-picker-roles > summary").click();
  const panel = page.locator(".chat-model-popover > .chat-popover-panel").first();
  await panel.evaluate((node) => {
    node.scrollTop = node.scrollHeight;
  });
  await rest(page);
  await write(`menu-${appearance}.webp`, await panel.screenshot(), {
    radius: await rounded(panel),
    appearance,
  });
  await page.context().close();
}

/** The docked card, in a window tall enough to hold it whole. */
async function plan(appearance) {
  const page = await sitting(browser, { width: 1440, height: 1300 }, appearance);
  await open(page, `${url}/?preview=plan&theme=${appearance}&palette=aura&roles=1`);
  const card = page.locator(".chat-permission-dock", {
    has: page.locator('[data-kind="plan-approval"]'),
  });
  await card.waitFor();
  await rename(page);
  await rest(page);
  await write(`plan-${appearance}.webp`, await card.screenshot(), {
    radius: await rounded(card),
    appearance,
  });
  await page.context().close();
}

/** An element's own corners, in points. */
function rounded(element) {
  return element.evaluate((node) => Number.parseFloat(getComputedStyle(node).borderTopLeftRadius));
}
