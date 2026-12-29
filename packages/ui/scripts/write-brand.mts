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
  LOGO_CAP,
  LOGO_COLOR,
  LOGO_EYES,
  LOGO_INK_PATH,
  LOGO_TILE,
  LOGO_UNDER,
  LOGO_VIEWBOX,
  logoParts,
  WORDMARK_PATH,
  WORDMARK_WIDTH,
} from "../src/graphite/logoPaths.ts";
import { icon, plate, png, RIM } from "./icon.mts";

/** What a file stands on. The name and the cap have a colour for each; the ghost is the same. */
type Ground = "light" | "dark";
/** What the name is lettered in on each of the sheet's two grounds. */
const LETTERS = { dark: "#f2f4f8", light: "#0b0d12" } as const;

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

const drawn = (fill: string, d: string, transform = "") =>
  `<path ${transform && `transform="${transform}" `}fill="${fill}" d="${d}"/>`;

/** The ghost's flat parts, one on the other. */
const ghost = (ground: Ground, small = false) =>
  logoParts(small)
    .map(([part, d]) =>
      drawn(
        {
          under: LOGO_UNDER[ground],
          body: LOGO_COLOR,
          eyes: LOGO_EYES,
          cap: LOGO_CAP[ground],
        }[part],
        d,
      ),
    )
    .join("");

/** The ghost alone. */
const alone = (ground: Ground, small = false) => document(ACROSS, DOWN, ghost(ground, small));

const ghostAt = (ground: Ground, x: number, y: number, width: number) =>
  `<g transform="translate(${n(x)} ${n(y)}) scale(${n(width / ACROSS, 4)})">${ghost(ground)}</g>`;

/** The ghost before its name (01 and 02 on the sheet). */
function beside(ground: Ground): string {
  const { ghost: wide, gap } = LOCKUP.before;
  const [width, height] = [wide * EM, (wide * EM * DOWN) / ACROSS];
  const [x, line] = [width + gap * EM, height / 2 + CAPITALS / 2];
  return document(
    x + LAST,
    height,
    ghostAt(ground, 0, 0, width) +
      drawn(LETTERS[ground], WORDMARK_PATH, `translate(${n(x)} ${n(line)})`),
  );
}

/** The ghost over its name (04 and 05). */
function stacked(ground: Ground): string {
  const { ghost: wide, gap } = LOCKUP.over;
  const [width, height] = [wide * EM, (wide * EM * DOWN) / ACROSS];
  const [across, line] = [LAST - FIRST, height + gap * EM + CAPITALS];
  return document(
    across,
    line + UNDER,
    ghostAt(ground, (across - width) / 2, 0, width) +
      drawn(LETTERS[ground], WORDMARK_PATH, `translate(${-FIRST} ${n(line)})`),
  );
}

/** The app's icon (06, the white one). */
function tile(): string {
  const size = 1024;
  const [width, line] = [size * APP_ICON.ghost, size * 0.004];
  const [radius, inner] = [size * APP_ICON.corner, size - line];
  const y = (size - (width * DOWN) / ACROSS) / 2 + size * APP_ICON.low;
  return document(
    size,
    size,
    `<rect x="${n(line / 2)}" y="${n(line / 2)}" width="${n(inner)}" height="${n(inner)}" rx="${n(radius)}" ` +
      `fill="${LOGO_TILE}" stroke="${RIM}" stroke-width="${n(line)}"/>` +
      ghostAt("light", (size - width) / 2, y, width),
  );
}

/** Every file by its name in docs/design/brand. */
export const brandFiles = (): ReadonlyMap<string, string | Buffer> =>
  new Map<string, string | Buffer>([
    ["ghost.svg", alone("light")],
    ["ghost-on-dark.svg", alone("dark")],
    ["ghost-small.svg", alone("light", true)],
    ["ghost-ink.svg", document(ACROSS, DOWN, drawn("currentColor", LOGO_INK_PATH))],
    ["lockup-on-dark.svg", beside("dark")],
    ["lockup-on-light.svg", beside("light")],
    ["stacked-on-dark.svg", stacked("dark")],
    ["stacked-on-light.svg", stacked("light")],
    ["icon.svg", tile()],
    ["icon.png", png(icon(1024))],
    // A whole square: whoever shows an account's picture cuts a circle from it.
    ["github-avatar.png", png(plate(1024, 0.66), true)],
  ]);

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  for (const [name, file] of brandFiles()) {
    writeFileSync(new URL(`../../../docs/design/brand/${name}`, import.meta.url), file);
    console.log(`Wrote docs/design/brand/${name} (${file.length} bytes)`);
  }
}
