/**
 * The Ghost logo: a light blue ghost leaning into its flight, with three feet, two white eyes and a
 * navy cap worn backwards. Traced from the picture the owner chose on 29 December 2026
 * (docs/design/brand/ghost-given.png; the drawing alone is ghost.svg beside it), a tenth of a pixel
 * off its edges. This file is the one source of the mark: the app, the website, every icon and the
 * iPhone app are drawn from it.
 *
 * It is four flat parts, one on the other, each in one colour (`logoParts`): what of the cap is
 * behind the ghost, the ghost, its eyes, and the cap. They are apart so the ghost can move under its
 * cap and look about; nothing in it is shaded.
 */

/** Width and height of the logo's coordinate space, which the ghost in its cap fills. */
export const LOGO_VIEWBOX = [1145, 1000] as const;

/** The ghost's own blue. In the app and on the website it is the token `--g-ghost`. */
export const LOGO_COLOR = "#90d5fd";

/** Its eyes, white on every ground (`--g-ghost-eyes`). */
export const LOGO_EYES = "#ffffff";

/**
 * The cap's navy (`--g-ghost-cap`). On a dark ground it is the same hue a step lighter, as far from
 * near black as a sign has to be (3:1): the navy itself would leave a ghost without a cap there.
 */
export const LOGO_CAP = { light: "#243a5e", dark: "#3a5d97" } as const;

/** The button on the cap and the underside of its brim, deeper than the cap (`--g-ghost-under`). */
export const LOGO_UNDER = { light: "#10213f", dark: "#24406f" } as const;

/** The tile behind the ghost on every icon: white (the owner, 27 December 2026). */
export const LOGO_TILE = "#ffffff";

/**
 * The ghost's outline without its eyes: thirteen curves, from where its back comes out from under the
 * cap down to the left foot, round the feet and up its right side, and over the head inside the cap.
 */
export const LOGO_OUTLINE_PATH =
  "M451.8 290.9C328.8 335.9 230.5 404.5 152.7 500.9C97 569.8 0 704.3 0 836.6" +
  "C0 912.7 42.1 1000 135.5 1000C219.2 1000 340.4 943.7 454.4 769.6" +
  "C450 786.7 447.8 803.3 447.8 820.4C447.8 903.5 499.6 945.7 554.9 945.7" +
  "C647.5 945.7 736.9 857.1 787.3 770.2C786.1 781.3 785.8 790.2 785.8 801.4" +
  "C785.8 852.2 814.1 891.3 866.2 891.3C992.9 891.3 1145.1 628.2 1145.1 463.5" +
  "C1145.1 445.1 1149 368.6 1092.3 268.9C1075 190 985 42 790 42" +
  "C640 42 488 130 451.8 290.9Z";

/** The two eyes, left then right: upright capsules. */
export const LOGO_EYE_PATHS = [
  "M720.7 322.9C720.7 299.9 739.4 281.2 762.4 281.2C785.5 281.2 804.2 299.9 804.2 322.9" +
    "L804.2 396.2C804.2 419.3 785.5 438 762.4 438C739.4 438 720.7 419.3 720.7 396.2Z",
  "M878.5 322.9C878.5 299.9 897.2 281.2 920.3 281.2C943.3 281.2 962 299.9 962 322.9L962 396.2" +
    "C962 419.3 943.3 438 920.3 438C897.2 438 878.5 419.3 878.5 396.2Z",
] as const;

/**
 * The cap: its crown and its brim, with the opening over the strap cut out, where the head shows. The
 * opening runs the other way round, so it is a hole by either of the rules a drawing may fill by.
 */
export const LOGO_CAP_PATH =
  "M495.8 166.7C537.6 106.3 627.9 26.7 782.4 26.7C904.1 26.7 964.9 71.1 995.2 96.5" +
  "C1063.6 153.7 1095.2 247.5 1095.2 258.4C1095.2 262.4 1094.2 266.1 1092.3 268.9" +
  "C1050.4 240.4 970.8 226.3 853.9 226.3C634.8 226.3 525.7 265.8 472.7 283.6" +
  "C465.7 286 458.7 288.4 451.8 290.9C451.6 275.8 454.9 270.6 461.1 250.8" +
  "C445.5 248.4 427 246.9 412.5 246.9C364.9 246.9 304.8 258.2 291.4 293.6" +
  "C289.5 289.3 288.4 284.8 288.4 280C288.4 233.9 383.1 185.6 495.8 166.7ZM768.6 192.9" +
  "C816.2 186.6 894.1 185.9 944.4 192.4C939.6 146.9 899 119.6 856.2 119.6" +
  "C806.1 119.6 771.1 153.3 768.6 192.9Z";

/** What of the cap is behind the ghost: the underside of the brim, and the button on top. */
export const LOGO_UNDER_PATH =
  "M291.4 293.6C301.9 317 338.8 331.3 371.7 336.7C447.1 344.4 536.1 305.5 529.4 252.1" +
  "C523.9 232.1 460.5 238.8 412.7 239.2C358.2 239.2 304.8 256.6 291.4 293.6ZM730.4 43.1" +
  "L730.4 26.3C732.1 10.6 750 0 770.4 0C790.9 0 809.3 8.4 812.2 27L812.2 43.1Z";

/**
 * The eyes of the small variant: larger, with half as much room again between them. Drawn a few
 * pixels wide, the full logo's two eyes run into one mark.
 */
export const LOGO_SMALL_EYE_PATHS = [
  "M684 329C684 298.1 709.1 273 740 273C770.9 273 796 298.1 796 329L796 419" +
    "C796 449.9 770.9 475 740 475C709.1 475 684 449.9 684 419Z",
  "M890 329C890 298.1 915.1 273 946 273C976.9 273 1002 298.1 1002 329L1002 419" +
    "C1002 449.9 976.9 475 946 475C915.1 475 890 449.9 890 419Z",
] as const;

/** The widest box, in px, that draws the small variant. */
export const LOGO_SMALL_MAX = 24;

/** A part of the logo, by what it is. The stylesheet has a colour for each (`.g-ghost-body`…). */
export type LogoPart = "under" | "body" | "eyes" | "cap";

/** The logo's parts in the order they are laid on each other, the cap last. */
export const logoParts = (small = false): readonly (readonly [part: LogoPart, d: string])[] => [
  ["under", LOGO_UNDER_PATH],
  ["body", LOGO_OUTLINE_PATH],
  ["eyes", (small ? LOGO_SMALL_EYE_PATHS : LOGO_EYE_PATHS).join("")],
  ["cap", LOGO_CAP_PATH],
];

/**
 * The logo in one colour, for the few places that have only one: the cap set off from the ghost by a
 * gap, and the eyes, a little lower, cut right through. One shape, whose holes run the other way.
 */
export const LOGO_INK_PATH =
  "M356 333.4C321.8 325.1 288.4 307.3 288.4 280C288.4 233.9 383.1 185.6 495.8 166.7" +
  "C532.7 113.4 607.4 45.1 730.4 26.3C732.1 10.6 750 0 770.4 0C790.9 0 809.3 8.4 812.2 27" +
  "C914.2 34.1 967.5 73.3 995.2 96.5C1063.6 153.7 1095.2 247.5 1095.2 258.4" +
  "C1095.2 262.4 1094.2 266.1 1092.3 268.9C1050.4 240.4 970.8 226.3 853.9 226.3" +
  "C634.8 226.3 525.7 265.8 472.7 283.6C431.1 297.6 392.3 314.1 356 333.4ZM768.6 192.9" +
  "C816.2 186.6 894.1 185.9 944.4 192.4C939.6 146.9 899 119.6 856.2 119.6" +
  "C806.1 119.6 771.1 153.3 768.6 192.9ZM1106.6 296.2C1050.4 274.4 970.8 260.3 853.9 260.3" +
  "C634.8 260.3 525.7 299.8 472.7 317.6C431.1 331.6 392.3 348.1 356 367.4" +
  "C343.2 364.4 330.6 359.9 319.7 354.1C255.7 393.2 200.4 441.9 152.7 500.9" +
  "C97 569.8 0 704.3 0 836.6C0 912.7 42.1 1000 135.5 1000C219.2 1000 340.4 943.7 454.4 769.6" +
  "C450 786.7 447.8 803.3 447.8 820.4C447.8 903.5 499.6 945.7 554.9 945.7" +
  "C647.5 945.7 736.9 857.1 787.3 770.2C786.1 781.3 785.8 790.2 785.8 801.4" +
  "C785.8 852.2 814.1 891.3 866.2 891.3C992.9 891.3 1145.1 628.2 1145.1 463.5" +
  "C1145.1 446.8 1148.3 382.4 1106.6 296.2ZM720.7 352.9C720.7 329.9 739.4 311.2 762.4 311.2" +
  "C785.5 311.2 804.2 329.9 804.2 352.9L804.2 426.2C804.2 449.3 785.5 468 762.4 468" +
  "C739.4 468 720.7 449.3 720.7 426.2ZM878.5 352.9C878.5 329.9 897.2 311.2 920.3 311.2" +
  "C943.3 311.2 962 329.9 962 352.9L962 426.2C962 449.3 943.3 468 920.3 468" +
  "C897.2 468 878.5 449.3 878.5 426.2Z";

/** The logo as lines, for a drawing that draws itself: only the edges that are seen, the ghost first. */
export const LOGO_LINE_PATHS = [
  "M1092.3 268.9C1050.4 240.4 970.8 226.3 853.9 226.3C634.8 226.3 525.7 265.8 472.7 283.6" +
    "C339.9 328.3 234.9 399.1 152.7 500.9C97 569.8 0 704.3 0 836.6C0 912.7 42.1 1000 135.5 1000" +
    "C219.2 1000 340.4 943.7 454.4 769.6C450 786.7 447.8 803.3 447.8 820.4" +
    "C447.8 903.5 499.6 945.7 554.9 945.7C647.5 945.7 736.9 857.1 787.3 770.2" +
    "C786.1 781.3 785.8 790.2 785.8 801.4C785.8 852.2 814.1 891.3 866.2 891.3" +
    "C992.9 891.3 1145.1 628.2 1145.1 463.5C1145.1 445.1 1149 368.6 1092.3 268.9Z",
  "M356 333.4C321.8 325.1 288.4 307.3 288.4 280C288.4 233.9 383.1 185.6 495.8 166.7" +
    "C537.6 106.3 627.9 26.7 782.4 26.7C904.1 26.7 964.9 71.1 995.2 96.5" +
    "C1063.6 153.7 1095.2 247.5 1095.2 258.4C1095.2 262.4 1094.2 266.1 1092.3 268.9",
  "M291.4 293.6C304.8 258.2 364.9 246.9 412.5 246.9C427 246.9 445.5 248.4 461.1 250.8" +
    "C454.9 270.6 451.6 275.8 451.8 290.9",
  "M768.6 192.9C771.1 153.3 806.1 119.6 856.2 119.6C899 119.6 939.6 146.9 944.4 192.4" +
    "C894.1 185.9 816.2 186.6 768.6 192.9Z",
  "M730.4 26.3C732.1 10.6 750 0 770.4 0C790.9 0 809.3 8.4 812.2 27",
  ...LOGO_EYE_PATHS,
] as const;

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
 * How the ghost and the name stand together, in em of the lettering, the ghost as high as the sheet
 * has it. Before the words it is `ghost` wide with `gap` after it, level with the middle of the
 * capitals. Over them it is wider, in the middle, and `gap` is what lies between it and the capitals.
 */
export const LOCKUP = {
  before: { ghost: 2.02, gap: 0.327 },
  over: { ghost: 3.11, gap: 0.45 },
} as const;

/**
 * How the app's icon is set, in shares of its tile: how wide the ghost is, how far it stands under the
 * middle, and the tile's round corner.
 */
export const APP_ICON = { ghost: 0.8, low: 0.0055, corner: 0.225 } as const;
