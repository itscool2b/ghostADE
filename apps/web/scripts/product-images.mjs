/**
 * Captures the desktop tour and the two social cards.
 *
 * - film: the tour at /#tour, public/product/film and app/film.json (film.mjs).
 * - og: the card a link to the site is shown with, public/og.jpg, and GitHub's own card for the
 *   repository, docs/design/brand/github-social.jpg. Both use the homepage headline, ghost,
 *   three lines of copy and agent marks. They render locally without the desktop fixture.
 *
 * Usage: node apps/web/scripts/product-images.mjs [--server http://127.0.0.1:1427]
 *   [--only film|og] [--out folder]
 * Without --server the film capture starts Vite on 127.0.0.1:1427 and stops it afterward.
 * --out writes everything into another folder instead, to look at.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";
import { film } from "./film.mjs";
import { socialCard } from "./opening.mjs";
import { DENSITY, launch, preview, root, web } from "./studio.mjs";

const { values } = parseArgs({
  options: {
    server: { type: "string" },
    only: { type: "string", multiple: true },
    out: { type: "string" },
  },
});
if (values.only?.some((name) => name !== "film" && name !== "og")) {
  throw new Error("Choose --only film or --only og.");
}
const wanted = (name) => !values.only || values.only.includes(name);
const product = values.out ? resolve(values.out) : resolve(web, "public/product");

const { url, stop } = wanted("film") ? await preview(values.server) : {};
const browser = await launch();
try {
  if (wanted("film"))
    await film({
      browser,
      url,
      out: resolve(product, "film"),
      data: values.out ? resolve(product, "film.json") : resolve(web, "app/film.json"),
    });
  if (wanted("og")) await cards();
} finally {
  await browser.close();
  stop?.();
}

/** The cards a link is shown with. */
async function cards() {
  const width = 1200;
  for (const [path, height] of [
    [values.out ? resolve(product, "og.jpg") : resolve(web, "public/og.jpg"), 630],
    [
      values.out
        ? resolve(product, "github-social.jpg")
        : resolve(root, "docs/design/brand/github-social.jpg"),
      600,
    ],
  ]) {
    const picture = await socialCard(browser, { width, height });
    // What reads these takes JPEG. Its color is kept at every dot, so small letters stay clean.
    const card = await sharp(picture)
      .jpeg({ quality: 92, chromaSubsampling: "4:4:4", mozjpeg: true })
      .toBuffer();
    await mkdir(resolve(path, ".."), { recursive: true });
    await writeFile(path, card);
    console.log(`${basename(path)}: ${width * DENSITY}x${height * DENSITY}, ${card.length} bytes`);
  }
}
