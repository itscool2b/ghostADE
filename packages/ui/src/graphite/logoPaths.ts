/**
 * The Ghost logo: a ghost in light blue, leaning into its flight, with three feet and two eyes cut
 * right through it. Traced from the owner's sheet of 23 December 2026
 * (docs/design/brand/logo-sheet.png; the drawing alone is ghost.svg beside it) and no more than half
 * a pixel off any of the seven ghosts on it. This file is the one source of the mark: the app, the
 * website, every icon and the iPhone app are drawn from it.
 *
 * The outline and the eyes are separate paths so the eyes can move on their own; together they are
 * one even-odd shape whose holes are the eyes.
 */

/** Width and height of the logo's coordinate space, which the ghost fills. */
export const LOGO_VIEWBOX = [1092, 1000] as const;

/** The ghost's own blue. In the app and on the website it is the token `--g-ghost`. */
export const LOGO_COLOR = "#8cc3ff";

/** The tile behind the ghost on an app icon, from the sheet. */
export const LOGO_TILE = "#080808";

/** The ghost's outline, without its eyes: nine curves, from the left flank round the feet. */
export const LOGO_OUTLINE_PATH =
  "M192.2 305.7C104.8 474.7 91.4 698.8 19.3 856.3" +
  "C-26.9 957.2 19.8 998.7 61.1 1000" +
  "C166.3 1003.3 228.8 788.1 336.4 794.7" +
  "C436.3 800.9 309.9 982 446.5 971.1" +
  "C549.5 962.9 654.3 773.4 744.9 758.7" +
  "C840.4 743.2 765.7 864.6 822.1 884" +
  "C924.5 919.1 1082 677 1091.2 437.1" +
  "C1101 180.3 916.8 7.9 689.4 0.2" +
  "C490.3 -6.6 310.9 76.2 192.2 305.7Z";

/** The two eyes, left then right: capsules that lean with the ghost. */
export const LOGO_EYE_PATHS = [
  "M627.5 256.2C639.8 229 671.7 216.8 698.9 229.1C726.1 241.3 738.3 273.2 726 300.4" +
    "L652.3 464.6C640 491.8 608.1 504 580.9 491.7C553.7 479.5 541.5 447.6 553.8 420.4Z",
  "M814.5 256.2C826.8 229 858.7 216.8 885.9 229.1C913.1 241.3 925.3 273.2 913 300.4" +
    "L839.3 464.6C827 491.8 795.1 504 767.9 491.7C740.7 479.5 728.5 447.6 740.8 420.4Z",
] as const;

/** The full logo, above `LOGO_SMALL_MAX` px wide. */
export const LOGO_PATH = LOGO_OUTLINE_PATH + LOGO_EYE_PATHS.join("");

/** The eyes of the small variant: a fifth wider, and as much further apart. */
export const LOGO_SMALL_EYE_PATHS = [
  "M594.2 256.7C609.2 223.5 648.2 208.6 681.5 223.6C714.7 238.5 729.6 277.6 714.6 310.8" +
    "L645.8 464.1C630.8 497.3 591.8 512.2 558.5 497.2C525.3 482.3 510.4 443.2 525.4 410Z",
  "M810.2 256.7C825.2 223.5 864.2 208.6 897.5 223.6C930.7 238.5 945.6 277.6 930.6 310.8" +
    "L861.8 464.1C846.8 497.3 807.8 512.2 774.5 497.2C741.3 482.3 726.4 443.2 741.4 410Z",
] as const;

/** The small variant: the same outline with wider eyes, which stay open at icon sizes. */
export const LOGO_SMALL_PATH = LOGO_OUTLINE_PATH + LOGO_SMALL_EYE_PATHS.join("");

/** The widest box, in px, that draws the small variant. */
export const LOGO_SMALL_MAX = 24;

export interface LogoSvgOptions {
  /** Width and height of the icon in px. Default 1024. */
  readonly size?: number;
  /** Space around the logo as a fraction of the size. Default 0.107, the sheet's icon. */
  readonly padding?: number;
  /** Logo colour. Default the ghost's own blue. */
  readonly color?: string;
  /** Tile colour, or null for none. Default the sheet's near black. */
  readonly background?: string | null;
  /** Tile corner radius as a fraction of the size. Default 0.225, the macOS icon shape. */
  readonly radius?: number;
}

/** A standalone SVG document of the logo, for app icons, favicons and social images. */
export function logoSvg(options: LogoSvgOptions = {}): string {
  const size = Math.max(8, Math.round(options.size ?? 1024));
  const padding = Math.min(0.45, Math.max(0, options.padding ?? 0.107));
  const background = options.background === undefined ? LOGO_TILE : options.background;
  const radius = Math.round(size * Math.min(0.5, Math.max(0, options.radius ?? 0.225)));
  const [vw, vh] = LOGO_VIEWBOX;
  const inner = size * (1 - 2 * padding);
  const scale = inner / Math.max(vw, vh);
  const x = (size - vw * scale) / 2;
  const y = (size - vh * scale) / 2;
  const d = Math.round(vw * scale) <= LOGO_SMALL_MAX ? LOGO_SMALL_PATH : LOGO_PATH;
  const tile =
    background === null
      ? ""
      : `<rect width="${size}" height="${size}" rx="${radius}" fill="${background}"/>`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" ` +
    `viewBox="0 0 ${size} ${size}">${tile}` +
    `<path transform="translate(${round(x)} ${round(y)}) scale(${round(scale, 5)})" ` +
    `fill="${options.color ?? LOGO_COLOR}" fill-rule="evenodd" d="${d}"/></svg>`
  );
}

function round(value: number, places = 3): number {
  const f = 10 ** places;
  return Math.round(value * f) / f;
}
