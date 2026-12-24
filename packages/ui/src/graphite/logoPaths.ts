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
 * The lettering beside the ghost, "Ghost ADE", from the sheet: Geist at 600, set 0.035em tight. It
 * is an outline and not type, so the name looks the same everywhere and never waits for a font.
 * One em is 1000 units and the line it stands on is y 0.
 */
export const WORDMARK_PATH =
  "M367 16Q266 16 193 -31Q120 -79 82 -162Q43 -245 43 -354Q43 -461 83 -545Q122 -629 196 -677" +
  "Q270 -726 374 -726Q464 -726 526 -695Q587 -664 624 -609Q661 -554 676 -482L540 -475" +
  "Q529 -538 491 -575Q452 -613 375 -613Q307 -613 264 -578Q220 -543 199 -484Q177 -426 177 -354" +
  "Q177 -280 198 -222Q219 -164 264 -130Q308 -97 376 -97Q429 -97 467 -119Q505 -141 527 -179" +
  "Q549 -218 551 -265L376 -265L376 -366L678 -366L678 0L594 0L586 -156L602 -146Q591 -98 558 -61" +
  "Q524 -25 475 -4Q425 16 367 16ZM761 0L761 -710L889 -710L889 -412L873 -412Q881 -458 905 -487" +
  "Q929 -517 964 -531Q999 -546 1041 -546Q1100 -546 1141 -520Q1181 -495 1202 -449" +
  "Q1222 -403 1222 -343L1222 0L1094 0L1094 -312Q1094 -377 1072 -409Q1050 -442 1003 -442" +
  "Q951 -442 920 -408Q889 -374 889 -309L889 0ZM1546 12Q1467 12 1408 -22Q1348 -57 1316 -120" +
  "Q1283 -183 1283 -267Q1283 -352 1316 -414Q1348 -477 1408 -511Q1467 -546 1546 -546" +
  "Q1625 -546 1684 -511Q1743 -477 1776 -414Q1808 -352 1808 -267Q1808 -183 1776 -120" +
  "Q1743 -57 1684 -22Q1625 12 1546 12ZM1546 -92Q1608 -92 1642 -138Q1675 -184 1675 -267" +
  "Q1675 -349 1642 -395Q1608 -442 1546 -442Q1484 -442 1450 -395Q1416 -349 1416 -267" +
  "Q1416 -184 1450 -138Q1484 -92 1546 -92ZM2089 12Q2008 12 1955 -11Q1901 -34 1873 -75" +
  "Q1845 -116 1841 -168L1972 -174Q1979 -132 2006 -109Q2033 -86 2090 -86Q2135 -86 2159 -100" +
  "Q2182 -115 2182 -146Q2182 -164 2174 -176Q2165 -188 2141 -197Q2116 -206 2069 -215" +
  "Q1988 -229 1942 -249Q1896 -270 1878 -301Q1859 -332 1859 -378Q1859 -453 1917 -499" +
  "Q1974 -546 2085 -546Q2162 -546 2212 -521Q2261 -497 2287 -456Q2312 -416 2316 -366L2186 -360" +
  "Q2185 -385 2174 -405Q2163 -425 2141 -436Q2119 -448 2083 -448Q2038 -448 2015 -430" +
  "Q1991 -412 1991 -382Q1991 -361 2001 -347Q2010 -333 2033 -324Q2056 -316 2096 -309" +
  "Q2178 -297 2226 -276Q2274 -255 2295 -223Q2315 -192 2315 -148Q2315 -71 2254 -29" +
  "Q2192 12 2089 12ZM2576 0Q2496 0 2459 -37Q2421 -74 2421 -153L2421 -659L2549 -659L2549 -165" +
  "Q2549 -128 2565 -113Q2581 -99 2615 -99L2690 -99L2690 0ZM2337 -435L2337 -534L2690 -534" +
  "L2690 -435ZM2904 0L3160 -710L3319 -710L3575 0L3439 0L3380 -168L3099 -168L3040 0ZM3137 -279" +
  "L3342 -279L3240 -579ZM3615 0L3615 -710L3851 -710Q4021 -710 4113 -617Q4204 -525 4204 -354" +
  "Q4204 -184 4114 -92Q4024 0 3857 0ZM3745 -113L3851 -113Q3962 -113 4016 -173" +
  "Q4070 -233 4070 -354Q4070 -477 4016 -537Q3962 -597 3851 -597L3745 -597ZM4297 0L4297 -710" +
  "L4775 -710L4775 -597L4427 -597L4427 -412L4763 -412L4763 -300L4427 -300L4427 -113L4783 -113" +
  "L4783 0Z";

/** How wide the lettering is, in the same units. */
export const WORDMARK_WIDTH = 4832;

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
