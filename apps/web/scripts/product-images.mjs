/**
 * Takes the website's pictures of the app again, from the app itself (studio.mjs):
 *
 * - film: the film on the home page, public/product/film and app/film.json (film.mjs).
 * - agents: the app at work with each agent, in that agent's own theme and always in light
 *   (home/Agents.tsx), public/product/agents. Each shows something else: a finished chat, a plan,
 *   a question, the terminal. For any agent that speaks ACP it is Ghost's own theme and Settings'
 *   list of agents. Each is taken at the two widths the page picks from.
 * - og: the card a link to the site is shown with, public/og.jpg, and GitHub's own card for the
 *   repository, docs/design/brand/github-social.jpg, for the owner to upload. Both are the home
 *   page's opening in miniature: the lockup, the statement with its ghost, and under them the
 *   window, cut off by the card's foot.
 *
 * Usage: node apps/web/scripts/product-images.mjs [--server http://127.0.0.1:1427]
 *   [--only film|agents|og] [--out folder]
 * Without --server it starts the desktop's Vite on 127.0.0.1:1427 (strictPort) and stops it after.
 * --out writes everything into another folder instead, to look at.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";
import {
  LOGO_COLOR,
  LOGO_PATH,
  LOGO_VIEWBOX,
  WORDMARK_PATH,
  WORDMARK_WIDTH,
} from "../../../packages/ui/src/graphite/logoPaths.ts";
import { film } from "./film.mjs";
import {
  DENSITY,
  keep,
  launch,
  open,
  photographer,
  preview,
  rename,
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

/** The window the agents are photographed in: its letters are large on the page, its sidebar is there. */
const WINDOW = { width: 900, height: 640 };

/** Pixels to a point they are taken at: a screen at 150%, and at 200% and more. */
const SHARP = [1.5, 2];

/**
 * An agent (home/Sprite.tsx names the ids), its theme, the preview that connects a chat to it, and
 * what is done there before the picture.
 */
const AGENTS = [
  ["claude-code", "claude", "settled&connection=claude"],
  ["codex", "codex", "plan&connection=codex"],
  ["cursor", "cursor", "rich-answer&connection=cursor", diagram],
  ["grok", "grok", "permission&connection=grok-stream"],
  ["opencode", "opencode", "terminal-panel&agent=1&tabs=0&height=220&connection=opencode", dev],
  ["antigravity", "antigravity", "tasks&connection=agy-stream"],
  ["pi", "pi", "tool-details&connection=pi", compacted],
  ["oh-my-pi", "oh_my_pi", "queue-working&connection=omp"],
  ["hermes", "hermes", "settled&connection=hermes"],
  ["generic", "aura", "settings&page=agents"],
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
  const todo = [...AGENTS];
  const take = async () => {
    for (let next = todo.shift(); next; next = todo.shift()) {
      const [agent, palette, query, stage] = next;
      const page = await sitting(browser, WINDOW, "light");
      await open(page, `${url}/?preview=${query}&theme=light&palette=${palette}`, {
        composer: agent !== "generic",
      });
      await stage?.(page);
      await rename(page);
      await rest(page);
      // Ghost's own theme is the base palette, which the root leaves unnamed.
      const worn = palette === "aura" ? ":not([data-palette])" : `[data-palette="${palette}"]`;
      await page.locator(`html${worn}[data-theme="light"]`).waitFor({ state: "attached" });
      const at = await photographer(page);
      for (const density of SHARP) {
        const name = `${agent}-${WINDOW.width * density}.webp`;
        const bytes = await keep(resolve(product, "agents", name), await at(density));
        console.log(`agents/${name}: ${bytes} bytes`);
      }
      await page.context().close();
    }
  };
  await Promise.all([take(), take(), take(), take()]);
}

/** The terminal under the chat, on the development server the agent started. */
async function dev(page) {
  await page.locator(".terminal-panel-tab", { hasText: "pnpm dev" }).first().click();
  // Up a little from the end, where the code's own heading comes out whole from under the question.
  await scrollTo(page, 28);
}
/** The answer's code and its sum, with the diagram under them. */
async function diagram(page) {
  await scrollTo(page, 262);
}
/** The fixture's line about the context names Claude Code, whichever agent it stands for. */
async function compacted(page) {
  await page.getByText("compacted the conversation").evaluate((line) => {
    line.textContent = line.textContent?.replace("Claude Code", "Pi") ?? "";
  });
}
/** The transcript, this far up from its end. */
async function scrollTo(page, up) {
  await page.getByTestId("transcript").evaluate((transcript, left) => {
    transcript.scrollTop = transcript.scrollHeight - transcript.clientHeight - left;
  }, up);
  await page.waitForTimeout(600);
}

/**
 * The cards a link is shown with: the home page's opening in miniature, white, with the app's own
 * window under the statement: the film's day, its page open beside the chat, in light. The colors
 * are the site's own tokens, the letters its own face.
 */
async function cards() {
  const window = await sitting(browser, { width: 1440, height: 900 }, "light");
  await open(window, `${url}/?preview=film&theme=light&palette=aura`);
  await window.getByTestId("chat-browser").click();
  await window.locator("iframe[data-fixture-page]").waitFor();
  await window.waitForTimeout(800);
  await rest(window);
  const app = (await window.screenshot()).toString("base64");
  await window.context().close();

  const font = await readFile(
    resolve(root, "packages/ui/src/fonts/timeless-sans/timeless-sans-latin.woff2"),
  );
  const [tokens] = (await readFile(resolve(web, "app/styles/base.css"), "utf8")).match(
    /:root \{[^}]*\}/,
  );
  const [vw, vh] = LOGO_VIEWBOX;
  const ghost = (className) =>
    `<svg class="${className}" viewBox="0 0 ${vw} ${vh}"><path fill="${LOGO_COLOR}" fill-rule="evenodd" d="${LOGO_PATH}"/></svg>`;
  const html = `<!doctype html><html><head><meta charset="utf-8"><style>
    ${tokens}
    @font-face { font-family: "Timeless Sans"; font-weight: 100 900; src: url(data:font/woff2;base64,${font.toString("base64")}) format("woff2"); font-feature-settings: "ss01", "ss05", "ss06", "ss07"; }
    html, body { margin: 0; }
    body { box-sizing: border-box; width: 100vw; height: 100vh; overflow: hidden; background: var(--s-bg); color: var(--s-ink); font-family: "Timeless Sans", sans-serif; text-align: center; }
    svg { display: inline-block; }
    header { display: flex; align-items: center; justify-content: center; gap: 12px; padding-top: 44px; }
    .mark { width: 50px; height: ${((50 * vh) / vw).toFixed(2)}px; }
    .word { height: 27px; }
    h1 { display: flex; align-items: center; justify-content: center; gap: 18px; margin: 34px 0 0; font-weight: 500; font-size: 76px; line-height: 84px; font-variation-settings: "STYL" 100; letter-spacing: -0.034em; white-space: nowrap; }
    .set { flex: none; width: 104px; height: ${((104 * vh) / vw).toFixed(2)}px; }
    figure { width: 1040px; margin: 46px auto 0; }
    figure img { display: block; width: 100%; height: auto; border-radius: 16px; box-shadow: var(--m-float); }
  </style></head><body>
    <header>${ghost("mark")}<svg class="word" viewBox="0 -855 ${WORDMARK_WIDTH} 1000"><path fill="currentColor" d="${WORDMARK_PATH}"/></svg></header>
    <h1>Many agents.${ghost("set")}One window.</h1>
    <figure><img src="data:image/png;base64,${app}" alt=""></figure>
  </body></html>`;
  for (const [path, height] of [
    [values.out ? resolve(product, "og.jpg") : resolve(web, "public/og.jpg"), 630],
    [
      values.out
        ? resolve(product, "github-social.jpg")
        : resolve(root, "docs/design/brand/github-social.jpg"),
      600,
    ],
  ]) {
    const page = await sitting(browser, { width: 1200, height }, "light");
    await page.setContent(html);
    await page.evaluate(async () => {
      await document.fonts.ready;
      await Promise.all([...document.images].map((image) => image.decode()));
    });
    // What reads these takes JPEG. Its color is kept at every dot, so small letters stay clean.
    const card = await sharp(await page.screenshot())
      .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
      .toBuffer();
    await mkdir(resolve(path, ".."), { recursive: true });
    await writeFile(path, card);
    console.log(`${basename(path)}: ${1200 * DENSITY}x${height * DENSITY}, ${card.length} bytes`);
    await page.context().close();
  }
}
