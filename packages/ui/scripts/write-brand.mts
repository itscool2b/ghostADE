/**
 * Writes the logo as files for whoever does not read this code, from src/graphite/logoPaths.ts:
 * `node packages/ui/scripts/write-brand.mts`. docs/design/brand/README.md says which file is for
 * what, and brand.test.ts fails when one is no longer what this draws.
 */
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  APP_ICON,
  LOCKUP,
  LOGO_COLOR,
  LOGO_PATH,
  LOGO_SMALL_PATH,
  LOGO_TILE,
  LOGO_VIEWBOX,
  WORDMARK_PATH,
  WORDMARK_WIDTH,
} from "../src/graphite/logoPaths.ts";
import { icon, plate, png } from "./icon.mts";

/** The sheet's two grounds: what the name is lettered in on each, and the icon's tile and hairline. */
const GROUNDS = {
  dark: { letters: "#f2f4f8", tile: LOGO_TILE, rim: "#25272d" },
  light: { letters: "#0b0d12", tile: "#ffffff", rim: "#e3e5eb" },
} as const;

const [ACROSS, DOWN] = LOGO_VIEWBOX;
/** One em of the lettering, how high its capitals are, and where its first letter begins. */
const [EM, CAPITALS, FIRST] = [1000, 710, 43];
/** Where the last letter ends. */
const LAST = WORDMARK_WIDTH - FIRST;
/** How far the round letters reach under the line. */
const UNDER = 16;

const n = (value: number, places = 1) => String(Number(value.toFixed(places)));

const document = (width: number, height: number, body: string) =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${n(width)} ${n(height)}"><title>Ghost ADE</title>${body}</svg>\n`;

/** The ghost's eyes are holes in it, so it is filled by the even-odd rule; letters are not. */
const drawn = (fill: string, d: string, rule = "", transform = "") =>
  `<path ${transform && `transform="${transform}" `}fill="${fill}" ${rule}d="${d}"/>`;
const EVEN = 'fill-rule="evenodd" ';

/** The ghost alone. Its eyes show whatever it stands on. */
const alone = (d: string) => document(ACROSS, DOWN, drawn(LOGO_COLOR, d, EVEN));

const ghostAt = (x: number, y: number, width: number) =>
  drawn(LOGO_COLOR, LOGO_PATH, EVEN, `translate(${n(x)} ${n(y)}) scale(${n(width / ACROSS, 4)})`);

/** The ghost before its name (01 and 02 on the sheet). */
function beside(letters: string): string {
  const { ghost, gap } = LOCKUP.before;
  const [width, height] = [ghost * EM, (ghost * EM * DOWN) / ACROSS];
  const [x, line] = [width + gap * EM, height / 2 + CAPITALS / 2];
  return document(
    x + LAST,
    height,
    ghostAt(0, 0, width) + drawn(letters, WORDMARK_PATH, "", `translate(${n(x)} ${n(line)})`),
  );
}

/** The ghost over its name (04 and 05). */
function stacked(letters: string): string {
  const { ghost, gap } = LOCKUP.over;
  const [width, height] = [ghost * EM, (ghost * EM * DOWN) / ACROSS];
  const [across, line] = [LAST - FIRST, height + gap * EM + CAPITALS];
  return document(
    across,
    line + UNDER,
    ghostAt((across - width) / 2, 0, width) +
      drawn(letters, WORDMARK_PATH, "", `translate(${-FIRST} ${n(line)})`),
  );
}

/** The app's icon (06). */
function tile({ tile: ground, rim }: { readonly tile: string; readonly rim: string }): string {
  const size = 1024;
  const [width, line] = [size * APP_ICON.ghost, size * 0.004];
  const [radius, inner] = [size * APP_ICON.corner, size - line];
  const y = (size - (width * DOWN) / ACROSS) / 2 + size * APP_ICON.low;
  return document(
    size,
    size,
    `<rect x="${n(line / 2)}" y="${n(line / 2)}" width="${n(inner)}" height="${n(inner)}" rx="${n(radius)}" ` +
      `fill="${ground}" stroke="${rim}" stroke-width="${n(line)}"/>` +
      ghostAt((size - width) / 2, y, width),
  );
}

/** Every file by its name in docs/design/brand. */
export const brandFiles = (): ReadonlyMap<string, string | Buffer> =>
  new Map<string, string | Buffer>([
    ["ghost.svg", alone(LOGO_PATH)],
    ["ghost-small.svg", alone(LOGO_SMALL_PATH)],
    ["lockup-on-dark.svg", beside(GROUNDS.dark.letters)],
    ["lockup-on-light.svg", beside(GROUNDS.light.letters)],
    ["stacked-on-dark.svg", stacked(GROUNDS.dark.letters)],
    ["stacked-on-light.svg", stacked(GROUNDS.light.letters)],
    ["icon-dark.svg", tile(GROUNDS.dark)],
    ["icon-light.svg", tile(GROUNDS.light)],
    ["icon-dark.png", png(icon(1024))],
    // A whole square: whoever shows an account's picture cuts a circle from it.
    ["github-avatar.png", png(plate(1024, 0.66), true)],
  ]);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, file] of brandFiles()) {
    writeFileSync(new URL(`../../../docs/design/brand/${name}`, import.meta.url), file);
    console.log(`Wrote docs/design/brand/${name} (${file.length} bytes)`);
  }
}
