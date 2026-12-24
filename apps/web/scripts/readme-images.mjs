/**
 * Takes the repository README's pictures again (.github/assets/readme) from the app itself, as
 * product-images.mjs does for the website (studio.mjs), in Ghost's own theme, light and dark. GitHub
 * shows the one that matches the reader's appearance (<picture> in README.md).
 *
 * - hero: the window at work: its chats, one of them, and the page that chat is about.
 * - menu: the model menu with Plan and build open.
 * - plan: a plan waiting for review, offering Accept and build with.
 * - ghost.svg: the logo, in its own blue on either page.
 * - docs/design/brand/github-avatar.png: the ghost on its dark tile, for the owner to upload as
 *   the account's picture. GitHub cuts it to a circle or a rounded square itself.
 *
 * Usage: node apps/web/scripts/readme-images.mjs [--server http://127.0.0.1:1427] [--out folder]
 * Without --server it starts the desktop's Vite on 127.0.0.1:1427 (strictPort) and stops it after.
 * --out writes everything into another folder instead, to look at.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import {
  LOGO_COLOR,
  LOGO_PATH,
  LOGO_VIEWBOX,
  logoSvg,
} from "../../../packages/ui/src/graphite/logoPaths.ts";
import { keep, launch, open, preview, rename, rest, root, sitting } from "./studio.mjs";

const { values } = parseArgs({ options: { server: { type: "string" }, out: { type: "string" } } });
const out = resolve(values.out ?? resolve(root, ".github/assets/readme"));
const brand = values.out ? out : resolve(root, "docs/design/brand");
await mkdir(out, { recursive: true });

const { url, stop } = await preview(values.server);
const browser = await launch();
try {
  await Promise.all([
    ...["light", "dark"].flatMap((appearance) => [
      hero(appearance),
      menu(appearance),
      plan(appearance),
    ]),
    mark(),
    avatar(),
  ]);
} finally {
  await browser.close();
  stop();
}

async function write(name, photograph, options) {
  console.log(`${name}: ${await keep(resolve(out, name), photograph, options)} bytes`);
}

/**
 * The film's day (film.mjs), its page open beside the chat. GitHub shows it some 840 px wide, so
 * the window is as narrow as it can be with every name whole: for that the chat takes a little
 * of the page's room.
 */
async function hero(appearance) {
  const page = await sitting(browser, { width: 1280, height: 800 }, appearance);
  await open(page, `${url}/?preview=film&theme=${appearance}&palette=aura`);
  await page.getByTestId("chat-browser").click();
  await page.locator("iframe[data-fixture-page]").waitFor();
  const divider = await page.locator("hr.browser-resizer").boundingBox();
  const [x, y] = [divider.x + divider.width / 2, 400];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  await rest(page);
  await write(`hero-${appearance}.webp`, await page.screenshot(), { radius: 14, appearance });
  await page.context().close();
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

async function mark() {
  const [width, height] = LOGO_VIEWBOX;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><title>Ghost ADE</title><path fill="${LOGO_COLOR}" fill-rule="evenodd" d="${LOGO_PATH}"/></svg>\n`;
  await writeFile(resolve(out, "ghost.svg"), svg);
  console.log(`ghost.svg: ${svg.length} bytes`);
}

/** The ghost on the sheet's dark tile, a whole square with room for a circle to be cut from it. */
async function avatar() {
  const size = 1024;
  const page = await browser.newPage({ viewport: { width: size, height: size } });
  await page.setContent(
    `<style>body { margin: 0; } svg { display: block; }</style>${logoSvg({ size, padding: 0.17, radius: 0 })}`,
  );
  const png = await page.screenshot();
  await writeFile(resolve(brand, "github-avatar.png"), png);
  console.log(`github-avatar.png: ${png.length} bytes`);
  await page.close();
}
