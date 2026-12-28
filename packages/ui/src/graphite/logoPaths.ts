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

/** The tile behind the ghost on every icon: of the sheet's two, the white one (the owner, 27 December 2026). */
export const LOGO_TILE = "#ffffff";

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

/**
 * The eyes of the small variant: a little larger, with twice the room between them. Drawn a few
 * pixels wide, the full logo's two eyes run into one mark.
 */
export const LOGO_SMALL_EYE_PATHS = [
  "M588.6 243.8C602.1 213.6 637.6 200.1 667.9 213.7C698.1 227.2 711.6 262.7 698 293" +
    "L615.4 477C601.9 507.2 566.4 520.7 536.1 507.1C505.9 493.6 492.4 458.1 506 427.8Z",
  "M846.6 243.8C860.1 213.6 895.6 200.1 925.9 213.7C956.1 227.2 969.6 262.7 956 293" +
    "L873.4 477C859.9 507.2 824.4 520.7 794.1 507.1C763.9 493.6 750.4 458.1 764 427.8Z",
] as const;

/** The small variant: the same outline with those eyes, which stay two at icon sizes. */
export const LOGO_SMALL_PATH = LOGO_OUTLINE_PATH + LOGO_SMALL_EYE_PATHS.join("");

/** The widest box, in px, that draws the small variant. */
export const LOGO_SMALL_MAX = 24;

/**
 * The lettering beside the ghost, "Ghost ADE", from the sheet: Geist at 600, each letter where the
 * sheet has it. It is an outline and not type, so the name looks the same everywhere and never waits
 * for a font. One em is 1000 units and the line it stands on is y 0.
 */
export const WORDMARK_PATH =
  "M367 16Q266 16 193 -31Q120 -79 82 -162Q43 -245 43 -354Q43 -461 83 -545Q122 -629 196 -677" +
  "Q270 -726 374 -726Q464 -726 526 -695Q587 -664 624 -609Q661 -554 676 -482L540 -475" +
  "Q529 -538 491 -575Q452 -613 375 -613Q307 -613 264 -578Q220 -543 199 -484" +
  "Q177 -426 177 -354Q177 -280 198 -222Q219 -164 264 -130Q308 -97 376 -97Q429 -97 467 -119" +
  "Q505 -141 527 -179Q549 -218 551 -265L376 -265L376 -366L678 -366L678 0L594 0L586 -156" +
  "L602 -146Q591 -98 558 -61Q524 -25 475 -4Q425 16 367 16ZM775 0L775 -710L903 -710L903 -412" +
  "L887 -412Q895 -458 919 -487Q943 -517 978 -531Q1013 -546 1055 -546Q1114 -546 1155 -520" +
  "Q1195 -495 1216 -449Q1236 -403 1236 -343L1236 0L1108 0L1108 -312Q1108 -377 1086 -409" +
  "Q1064 -442 1017 -442Q965 -442 934 -408Q903 -374 903 -309L903 0ZM1586 12Q1507 12 1448 -22" +
  "Q1388 -57 1356 -120Q1323 -183 1323 -267Q1323 -352 1356 -414Q1388 -477 1448 -511" +
  "Q1507 -546 1586 -546Q1665 -546 1724 -511Q1783 -477 1816 -414Q1848 -352 1848 -267" +
  "Q1848 -183 1816 -120Q1783 -57 1724 -22Q1665 12 1586 12ZM1586 -92Q1648 -92 1682 -138" +
  "Q1715 -184 1715 -267Q1715 -349 1682 -395Q1648 -442 1586 -442Q1524 -442 1490 -395" +
  "Q1456 -349 1456 -267Q1456 -184 1490 -138Q1524 -92 1586 -92ZM2153 12Q2072 12 2019 -11" +
  "Q1965 -34 1937 -75Q1909 -116 1905 -168L2036 -174Q2043 -132 2070 -109Q2097 -86 2154 -86" +
  "Q2199 -86 2223 -100Q2246 -115 2246 -146Q2246 -164 2238 -176Q2229 -188 2205 -197" +
  "Q2180 -206 2133 -215Q2052 -229 2006 -249Q1960 -270 1942 -301Q1923 -332 1923 -378" +
  "Q1923 -453 1981 -499Q2038 -546 2149 -546Q2226 -546 2276 -521Q2325 -497 2351 -456" +
  "Q2376 -416 2380 -366L2250 -360Q2249 -385 2238 -405Q2227 -425 2205 -436" +
  "Q2183 -448 2147 -448Q2102 -448 2079 -430Q2055 -412 2055 -382Q2055 -361 2065 -347" +
  "Q2074 -333 2097 -324Q2120 -316 2160 -309Q2242 -297 2290 -276Q2338 -255 2359 -223" +
  "Q2379 -192 2379 -148Q2379 -71 2318 -29Q2256 12 2153 12ZM2681 0Q2601 0 2564 -37" +
  "Q2526 -74 2526 -153L2526 -659L2654 -659L2654 -165Q2654 -128 2670 -113Q2686 -99 2720 -99" +
  "L2795 -99L2795 0ZM2442 -435L2442 -534L2795 -534L2795 -435ZM3058 0L3314 -710L3473 -710" +
  "L3729 0L3593 0L3534 -168L3253 -168L3194 0ZM3291 -279L3496 -279L3394 -579ZM3806 0" +
  "L3806 -710L4042 -710Q4212 -710 4304 -617Q4395 -525 4395 -354Q4395 -184 4305 -92" +
  "Q4215 0 4048 0ZM3936 -113L4042 -113Q4153 -113 4207 -173Q4261 -233 4261 -354" +
  "Q4261 -477 4207 -537Q4153 -597 4042 -597L3936 -597ZM4493 0L4493 -710L4971 -710L4971 -597" +
  "L4623 -597L4623 -412L4959 -412L4959 -300L4623 -300L4623 -113L4979 -113L4979 0Z";

/** How wide the lettering is, in the same units, with as much room after it as before it. */
export const WORDMARK_WIDTH = 5022;

/**
 * How the sheet sets the ghost and the name together, in em of the lettering. Before the words the
 * ghost is `ghost` wide with `gap` after it, level with the middle of the capitals. Over them it is
 * wider, in the middle, and `gap` is what lies between it and the capitals.
 */
export const LOCKUP = {
  before: { ghost: 1.93, gap: 0.327 },
  over: { ghost: 2.97, gap: 0.45 },
} as const;

/**
 * How the sheet sets the app's icon, in shares of its tile: how wide the ghost is, how far it stands
 * under the middle, and the tile's round corner.
 */
export const APP_ICON = { ghost: 0.785, low: 0.0055, corner: 0.225 } as const;

export interface LogoSvgOptions {
  /** Width and height of the icon in px. Default 1024. */
  readonly size?: number;
  /** Space on either side of the logo as a fraction of the size. Default the sheet's icon. */
  readonly padding?: number;
  /** Logo colour. Default the ghost's own blue. */
  readonly color?: string;
  /** Tile colour, or null for none. Default the sheet's white. */
  readonly background?: string | null;
  /** Tile corner radius as a fraction of the size. Default the sheet's, the macOS icon shape. */
  readonly radius?: number;
}

/** A standalone SVG document of the logo, for app icons, favicons and social images. */
export function logoSvg(options: LogoSvgOptions = {}): string {
  const size = Math.max(8, Math.round(options.size ?? 1024));
  const padding = Math.min(0.45, Math.max(0, options.padding ?? (1 - APP_ICON.ghost) / 2));
  const background = options.background === undefined ? LOGO_TILE : options.background;
  const corner = Math.min(0.5, Math.max(0, options.radius ?? APP_ICON.corner));
  const radius = Math.round(size * corner);
  const [vw, vh] = LOGO_VIEWBOX;
  const inner = size * (1 - 2 * padding);
  const scale = inner / Math.max(vw, vh);
  const x = (size - vw * scale) / 2;
  const y = (size - vh * scale) / 2 + (background === null ? 0 : size * APP_ICON.low);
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
