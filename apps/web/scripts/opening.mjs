/**
 * The home page's opening in miniature (app/styles/home.css), for the pictures the product is shown
 * with elsewhere: the band of the ghost's blue, the ghost half out of it, and the app's own window
 * rising from it; on a link's card the statement over them as well. The colors are the site's own
 * tokens and the letters its own face.
 */
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  LOGO_COLOR,
  LOGO_PATH,
  LOGO_VIEWBOX,
  WORDMARK_PATH,
  WORDMARK_WIDTH,
} from "../../../packages/ui/src/graphite/logoPaths.ts";
import { DENSITY, open, photographer, rest, root, sitting, web } from "./studio.mjs";

/** The window that is photographed: as narrow as it can be with every name in it whole. */
const WINDOW = { width: 1280, height: 800 };

const [vw, vh] = LOGO_VIEWBOX;
const ghost = (name) =>
  `<svg class="${name}" viewBox="0 0 ${vw} ${vh}"><path fill="${LOGO_COLOR}" fill-rule="evenodd" d="${LOGO_PATH}"/></svg>`;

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

/**
 * One such picture, `width` points wide and `height` high, or as high as it needs to be. With
 * `statement` it is a card on white, cut off at its foot; without, only the band and the window,
 * the band a block of its own and nothing behind them.
 */
export async function opening(browser, { app, appearance, wide, width, height, statement }) {
  const font = await readFile(
    resolve(root, "packages/ui/src/fonts/timeless-sans/timeless-sans-latin.woff2"),
  );
  const [tokens] = (await readFile(resolve(web, "app/styles/base.css"), "utf8")).match(
    /:root \{[^}]*\}/,
  );
  const lockup = `<header>${ghost("mark")}<svg class="word" viewBox="0 -855 ${WORDMARK_WIDTH} 1000"><path fill="currentColor" d="${WORDMARK_PATH}"/></svg></header>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    ${tokens}
    @font-face { font-family: "Timeless Sans"; font-weight: 100 900; src: url(data:font/woff2;base64,${font.toString("base64")}) format("woff2"); font-feature-settings: "ss01", "ss05", "ss06", "ss07"; }
    html, body { margin: 0; background: none; }
    body { position: relative; box-sizing: border-box; overflow: hidden; color: var(--s-ink); font-family: "Timeless Sans", sans-serif; text-align: center; }
    svg, img { display: block; overflow: visible; }
    header { position: absolute; left: ${(width - wide) / 2}px; top: 30px; display: flex; align-items: center; gap: 9px; }
    .mark { width: 42px; }
    .word { height: 23px; }
    h1 { margin: 0; font-weight: var(--s-heavy); font-size: 116px; line-height: 0.98; font-variation-settings: var(--s-cut); letter-spacing: var(--s-tracking-9); white-space: nowrap; }
    .stage { position: relative; }
    .stage::before { content: ""; position: absolute; inset: 0 0 auto; background: var(--s-block); }
    .out { position: absolute; bottom: 100%; width: 190px; translate: -50% 33%; }
    figure { position: relative; width: ${wide}px; margin: 0 auto; padding-top: 40px; }
    img { width: 100%; }
    .card { height: ${height}px; background: var(--s-bg); padding-top: 70px; }
    .card .stage { margin-top: 54px; }
    .card .stage::before { height: 400px; }
    .card .out { left: 87%; }
    .card img { border-radius: 18px; box-shadow: var(--m-float); }
    .block { padding-top: 120px; }
    .block .stage::before { height: 440px; border-radius: 28px; }
    .block .out { left: 83%; }
    .block img { border-radius: 15px; outline: 1px solid ${appearance === "dark" ? "rgb(255 255 255 / 0.14)" : "rgb(0 0 0 / 0.12)"}; outline-offset: -1px; }
  </style></head><body class="${statement ? "card" : "block"}">
    ${statement ? `${lockup}<h1>${statement.join("<br>")}</h1>` : ""}
    <div class="stage">${ghost("out")}<figure><img src="data:image/png;base64,${app.toString("base64")}" alt=""></figure></div>
  </body></html>`;
  const page = await sitting(browser, { width, height: height ?? 1200 }, appearance);
  await page.setContent(html);
  await page.evaluate(async () => {
    await document.fonts.ready;
    await Promise.all([...document.images].map((image) => image.decode()));
  });
  const picture = await page
    .locator("body")
    .screenshot({ omitBackground: !statement, animations: "disabled" });
  await page.context().close();
  return picture;
}
