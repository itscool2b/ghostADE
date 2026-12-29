/** The README's desktop preview and the two social cards share Ghost's original mark. */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { AGENT_BRANDS } from "../../../packages/ui/src/brand.ts";
import { DENSITY, open, photographer, rest, root, sitting, web } from "./studio.mjs";

/** The window that is photographed: as narrow as it can be with every name in it whole. */
const WINDOW = { width: 1280, height: 800 };

const brand = (name) => readFile(resolve(root, "docs/design/brand", `${name}.svg`), "utf8");
/** The ghost with the cap it has on that ground. */
const ghost = async (ground) =>
  (await brand(ground === "dark" ? "ghost-on-dark" : "ghost")).replace("<svg", '$& class="out"');

/**
 * The app at work, for a picture that shows it this many points wide: the film's day, its page open
 * beside the chat, which takes a little of the page's room. It is drawn at just the dots it will
 * have there, so nothing makes it smaller or larger afterward.
 */
export async function appWindow(browser, url, { appearance, wide }) {
  const page = await sitting(browser, WINDOW, appearance);
  await open(page, `${url}/?preview=film&theme=${appearance}&palette=aura`);
  await page.getByTestId("chat-browser").click();
  await page.locator("iframe[data-fixture-page]").waitFor();
  const divider = await page.locator("hr.browser-resizer").boundingBox();
  const [x, y] = [divider.x + divider.width / 2, WINDOW.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y, { steps: 4 });
  await page.mouse.up();
  await page.waitForTimeout(800);
  await rest(page);
  const at = await photographer(page);
  const picture = await at((DENSITY * wide) / WINDOW.width);
  await page.context().close();
  return picture;
}

/** The desktop and ghost on a transparent background for the repository README. */
export async function opening(browser, { app, appearance, wide, width }) {
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    html, body { margin: 0; background: none; }
    body { position: relative; box-sizing: border-box; overflow: hidden; padding-top: 120px; }
    svg, img { display: block; }
    svg { overflow: visible; }
    .stage { position: relative; }
    .out { position: absolute; bottom: 100%; width: 144px; left: 83%; translate: -50% 33%; }
    figure { position: relative; width: ${wide}px; margin: 0 auto; }
    img { width: 100%; border-radius: 15px; outline: 1px solid ${appearance === "dark" ? "rgb(255 255 255 / 0.14)" : "rgb(0 0 0 / 0.12)"}; outline-offset: -1px; }
  </style></head><body>
    <div class="stage">${await ghost(appearance)}<figure><img src="data:image/png;base64,${app.toString("base64")}" alt=""></figure></div>
  </body></html>`;
  const page = await sitting(browser, { width, height: 1200 }, appearance);
  try {
    await page.setContent(html);
    await page.locator("img").evaluate((image) => image.decode());
    return await page.locator("body").screenshot({ omitBackground: true, animations: "disabled" });
  } finally {
    await page.context().close();
  }
}

/**
 * The homepage in the proportions of a link preview. Keep the headline, ghost and three lines
 * on the same axis as Hero.tsx. The product lockup replaces the navigation and page controls.
 */
export async function socialCard(browser, size) {
  const ui = resolve(root, "packages/ui/src");
  const [font, graphite, base, home, lockup, mark] = await Promise.all([
    readFile(resolve(ui, "fonts/timeless-sans/timeless-sans-latin.woff2")),
    readFile(resolve(ui, "graphite/tokens.css"), "utf8"),
    readFile(resolve(web, "app/styles/base.css"), "utf8"),
    readFile(resolve(web, "app/styles/home.css"), "utf8"),
    brand("lockup-on-light"),
    ghost("light"),
  ]);
  const agents = ["claude-code", "codex", "cursor", "grok", "opencode", "antigravity"];
  const marks = await Promise.all(
    agents.map(async (id) => {
      const icon = await readFile(resolve(ui, `graphite/agent-logos/${id}.svg`), "utf8");
      // In the ink that the page gives a maker's mark (Sprite.tsx).
      const mark = icon.replace("<svg", `$& class="agent-symbol" data-brand="${id}"`);
      return `<span class="hero-agent" data-brand="${id}">${mark}${AGENT_BRANDS[id].name}</span>`;
    }),
  );
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
    @font-face { font-family: "Timeless Sans"; font-weight: 300 800; src: url(data:font/woff2;base64,${font.toString("base64")}) format("woff2"); font-feature-settings: "ss01", "ss05", "ss06", "ss07"; }
    ${graphite}
    ${base}
    ${home}
    body { display: grid; grid-template-rows: auto 1fr auto; padding: var(--sp-12) var(--sp-14); box-sizing: border-box; height: 100vh; }
    header { display: flex; align-items: center; justify-content: space-between; font-size: var(--t-5); color: var(--s-soft); }
    header svg { height: var(--sp-10); }
    .hero-title { font-size: var(--sp-16); }
    .hero-center { padding: 0; }
    .out { justify-self: center; width: 100%; }
    .hero-lines { font-size: var(--t-5); line-height: var(--sp-8); width: 72%; }
    .hero-brands { padding: 0; }
  </style></head><body>
    <header>${lockup}<span>onghost.dev</span></header>
    <main class="hero-center">
      <h1 class="hero-title">Ecosystem for<br>all your agents</h1>
      ${mark}
      <p class="hero-lines"><span>Bring your own subscriptions</span><span>Switch agents mid-chat</span><span>Free and open source</span></p>
    </main>
    <footer class="hero-brands">${marks.join("")}</footer>
  </body></html>`;
  const page = await sitting(browser, size, "light");
  try {
    await page.setContent(html);
    await page.evaluate(async () => {
      await document.fonts.ready;
      if (document.body.scrollWidth > innerWidth || document.body.scrollHeight > innerHeight)
        throw new Error("The social card no longer fits the preview.");
    });
    return await page.screenshot({ animations: "disabled" });
  } finally {
    await page.context().close();
  }
}
