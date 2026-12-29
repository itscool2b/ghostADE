/**
 * Draws Ghost's icons as pixels, from the one mark in src/graphite/logoPaths.ts, and writes the
 * files that hold them: PNG, ICO, ICNS, BMP, the SVG of a small icon and the layers of Apple's
 * (`layered`). The desktop's icons
 * (apps/desktop/scripts/app-icons.mjs) and the website's favicons (apps/web/scripts/site-images.ts)
 * come from here, so there is one way an icon is drawn.
 *
 * A small icon is not the large one shrunk: its two eyes would run into one pale mark. On a tile up
 * to 48px wide the ghost stands on whole pixels and its eyes are set for that very size (`SMALL`).
 * Every edge is exact: a pixel is as full as the part of it the shape covers.
 */
import { crc32, deflateSync, inflateSync } from "node:zlib";
import {
  APP_ICON,
  LOGO_CAP,
  LOGO_CAP_PATH,
  LOGO_COLOR,
  LOGO_EYE_PATHS,
  LOGO_EYES,
  LOGO_INK_PATH,
  LOGO_OUTLINE_PATH,
  LOGO_TILE,
  LOGO_UNDER,
  LOGO_UNDER_PATH,
  LOGO_VIEWBOX,
} from "../src/graphite/logoPaths.ts";

export type Point = readonly [number, number];
/** Closed polygons. One that runs the other way round inside another is a hole. */
export type Shape = readonly (readonly Point[])[];
/** For every pixel, row by row, how much of it is covered, from 0 to 1. */
export type Cover = Float64Array;
/** What is covered in one colour. */
export type Layer = readonly [cover: Cover, color: string];

export interface Box {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Picture {
  readonly width: number;
  readonly height: number;
  /** Four bytes a pixel, row by row; the colour is not multiplied by the opacity. */
  readonly rgba: Uint8Array;
}

/** The hairline round the tile of a large icon, from the sheet: on white it still has an edge. */
export const RIM = "#e3e5eb";

/** A path of M, L, Q, C and Z commands as polygons. */
export function outline(d: string): Shape {
  const steps = 24;
  const shape: Point[][] = [];
  let polygon: Point[] = [];
  let from: Point = [0, 0];
  for (const [, command = "", rest = ""] of d.matchAll(/([MLQCZ])([^MLQCZ]*)/g)) {
    if (command === "Z") continue;
    const n = (rest.match(/-?\d+(?:\.\d+)?/g) ?? []).map(Number);
    const points = Array.from(
      { length: n.length >> 1 },
      (_, i): Point => [n[i * 2] ?? 0, n[i * 2 + 1] ?? 0],
    );
    if (command === "M") {
      polygon = [];
      shape.push(polygon);
    }
    const each = command === "C" ? 3 : command === "Q" ? 2 : 1;
    for (let i = 0; i + each <= points.length; i += each) {
      const knots = [from, ...points.slice(i, i + each)];
      for (let step = each === 1 ? steps : 1; step <= steps; step++)
        polygon.push(between(knots, step / steps));
      from = points[i + each - 1] ?? from;
    }
  }
  return shape;
}

/** The point at `t` of a curve with these knots and handles (De Casteljau). */
function between(points: readonly Point[], t: number): Point {
  const [first = [0, 0], ...others] = points;
  if (others.length === 0) return first;
  let last = first;
  return between(
    others.map((point): Point => {
      const mid: Point = [last[0] + (point[0] - last[0]) * t, last[1] + (point[1] - last[1]) * t];
      last = point;
      return mid;
    }),
    t,
  );
}

/** A shape drawn in a view box, set into a box of the picture. */
export const place = (shape: Shape, [across, down]: Point, { x, y, width, height }: Box): Shape =>
  shape.map((polygon) =>
    polygon.map(([px, py]): Point => [x + (px * width) / across, y + (py * height) / down]),
  );

/** A square with round corners, `x` and `y` px in. */
export function rounded(side: number, radius: number, x = 0, y = 0): Shape {
  const steps = 48;
  const corners: readonly (readonly [number, number, number])[] = [
    [side - radius, radius, -0.5],
    [side - radius, side - radius, 0],
    [radius, side - radius, 0.5],
    [radius, radius, 1],
  ];
  return [
    corners.flatMap(([cx, cy, turn]) =>
      Array.from({ length: steps + 1 }, (_, i): Point => {
        const angle = (turn + i / steps / 2) * Math.PI;
        return [x + cx + Math.cos(angle) * radius, y + cy + Math.sin(angle) * radius];
      }),
    ),
  ];
}

/**
 * Two upright eyes, as they are set on pixels: the left one's left side, their top and their foot, how
 * wide one is, and how far it is from one to the next.
 */
export type Eyes = readonly [left: number, top: number, foot: number, wide: number, apart: number];

/** The eyes as a shape: two bars with round ends. */
export function eyes(left: number, top: number, foot: number, wide: number, apart: number): Shape {
  const steps = 16;
  const end = (cx: number, cy: number, turn: number) =>
    Array.from({ length: steps + 1 }, (_, i): Point => {
      const at = (turn + i / steps) * Math.PI;
      return [cx + (Math.cos(at) * wide) / 2, cy + (Math.sin(at) * wide) / 2];
    });
  return [0, apart].map((on) => {
    const middle = left + on + wide / 2;
    return [...end(middle, top + wide / 2, -1), ...end(middle, foot - wide / 2, 0)];
  });
}

/** How much of each pixel a shape covers. What reaches past the picture is cut off. */
export function cover(shape: Shape, width: number, height: number): Cover {
  // Each edge says, for the rows it runs through, how much is inside to its right. It is cut at every
  // pixel's border, so each piece lies in one pixel; adding a row up from the left gives the cover.
  const change = new Float64Array((width + 1) * height);
  const add = (at: number, value: number) => {
    change[at] = (change[at] ?? 0) + value;
  };
  for (const polygon of shape)
    polygon.forEach(([x0, y0], i) => {
      const [x1, y1] = polygon[(i + 1) % polygon.length] ?? [x0, y0];
      if (y0 === y1) return;
      const cuts = [0, 1];
      for (const [a, b] of [
        [x0, x1],
        [y0, y1],
      ] as const)
        for (let line = Math.ceil(Math.min(a, b)); line < Math.max(a, b); line++)
          cuts.push((line - a) / (b - a));
      cuts.sort((a, b) => a - b);
      cuts.forEach((to, k) => {
        const start = cuts[k - 1];
        if (start === undefined || to <= start) return;
        const down = (to - start) * (y1 - y0);
        const x = x0 + ((start + to) / 2) * (x1 - x0);
        const row = Math.floor(y0 + ((start + to) / 2) * (y1 - y0));
        if (row < 0 || row >= height || x >= width) return;
        const column = Math.max(0, Math.floor(x));
        const past = Math.max(0, x - column);
        add(row * (width + 1) + column, down * (1 - past));
        add(row * (width + 1) + column + 1, down * past);
      });
    });
  const out = new Float64Array(width * height);
  for (let y = 0; y < height; y++) {
    let sum = 0;
    for (let x = 0; x < width; x++) {
      sum += change[y * (width + 1) + x] ?? 0;
      out[y * width + x] = Math.min(1, Math.abs(sum));
    }
  }
  return out;
}

/** The first cover without the other. */
const without = (cover: Cover, other: Cover): Cover =>
  cover.map((value, i) => Math.max(0, value - (other[i] ?? 0)));

const [UNDER, BODY, EYES, CAP] = [
  LOGO_UNDER_PATH,
  LOGO_OUTLINE_PATH,
  LOGO_EYE_PATHS.join(""),
  LOGO_CAP_PATH,
].map(outline) as [Shape, Shape, Shape, Shape];

/**
 * The ghost standing in a box of the picture, with its own eyes or some set for its size, and the
 * opening in its cap closed where that would be a smudge.
 */
export function ghost(
  width: number,
  height: number,
  box: Box,
  own = place(EYES, LOGO_VIEWBOX, box),
  closed = false,
): readonly Layer[] {
  const part = (shape: Shape) => cover(place(shape, LOGO_VIEWBOX, box), width, height);
  return [
    [part(UNDER), LOGO_UNDER.light],
    [part(BODY), LOGO_COLOR],
    [cover(own, width, height), LOGO_EYES],
    [part(closed ? CAP.slice(0, 1) : CAP), LOGO_CAP.light],
  ];
}

/** The ghost in one colour, its eyes cut through and its cap set off by a gap, with eyes of its own. */
export function inked(width: number, height: number, box: Box, own: Shape): Cover {
  // Its last two shapes are the logo's own eyes.
  const drawn = place(outline(LOGO_INK_PATH).slice(0, -2), LOGO_VIEWBOX, box);
  return without(cover(drawn, width, height), cover(own, width, height));
}

const channels = (hex: string): readonly [number, number, number] => {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
};

/** Lays covers over each other, each in one colour, the first at the bottom. */
export function paint(width: number, height: number, ...layers: readonly Layer[]): Picture {
  const rgba = new Uint8Array(width * height * 4);
  const colors = layers.map(([, color]) => channels(color));
  for (let i = 0; i < width * height; i++) {
    let [r, g, b, a] = [0, 0, 0, 0];
    layers.forEach(([part], k) => {
      const full = part[i] ?? 0;
      const [red, green, blue] = colors[k] ?? [0, 0, 0];
      // Multiplied by the opacity while they are added up.
      r = red * full + r * (1 - full);
      g = green * full + g * (1 - full);
      b = blue * full + b * (1 - full);
      a = full + a * (1 - full);
    });
    // What is clear once it is a byte stays empty, and has no colour.
    if (a * 255 >= 0.5) rgba.set([r / a, g / a, b / a, a * 255].map(Math.round), i * 4);
  }
  return { width, height, rgba };
}

/**
 * The same picture so many times smaller, each pixel the mean of those it is made of. A shape that
 * lies on another hides all of it then, also where the edges of both run through one pixel.
 */
function smaller({ width, height, rgba }: Picture, times: number): Picture {
  const out = new Uint8Array((width / times) * (height / times) * 4);
  for (let i = 0; i < out.length / 4; i++) {
    const [left, top] = [(i % (width / times)) * times, Math.floor(i / (width / times)) * times];
    let [r, g, b, a] = [0, 0, 0, 0];
    for (let y = top; y < top + times; y++)
      for (let x = left; x < left + times; x++) {
        const [red = 0, green = 0, blue = 0, full = 0] = rgba.subarray((y * width + x) * 4);
        r += red * full;
        g += green * full;
        b += blue * full;
        a += full;
      }
    if (a > 0) out.set([r / a, g / a, b / a, a / times ** 2].map(Math.round), i * 4);
  }
  return { width: width / times, height: height / times, rgba: out };
}

/** A small ghost by the width of its tile: its box, and its eyes. Each was set by eye. */
const SMALL: Readonly<Record<number, readonly [Box, Eyes]>> = {
  14: [{ x: 1, y: 1, width: 12, height: 11 }, [7, 4, 7, 1.6, 3]],
  16: [{ x: 1, y: 1, width: 14, height: 13 }, [9, 5, 8, 1.6, 3]],
  20: [{ x: 2, y: 2, width: 16, height: 15 }, [11, 6, 10, 2, 3]],
  24: [{ x: 2, y: 3, width: 20, height: 18 }, [13, 8, 12, 2.2, 4]],
  26: [{ x: 2, y: 3, width: 22, height: 20 }, [15, 8, 13, 2.2, 4]],
  28: [{ x: 2, y: 3, width: 24, height: 21 }, [16, 9, 14, 2.4, 4]],
  30: [{ x: 3, y: 4, width: 24, height: 21 }, [17, 10, 15, 2.4, 4]],
  32: [{ x: 3, y: 4, width: 26, height: 23 }, [18, 10, 15, 2.6, 5]],
  36: [{ x: 4, y: 5, width: 28, height: 25 }, [21, 12, 17, 2.6, 5]],
  40: [{ x: 4, y: 5, width: 32, height: 28 }, [24, 13, 18, 2.8, 5]],
  42: [{ x: 4, y: 5, width: 34, height: 30 }, [25, 14, 20, 3, 6]],
  48: [{ x: 5, y: 6, width: 38, height: 34 }, [28, 16, 23, 3.4, 6]],
};
/** The widest tile with a drawing of its own. */
const SMALL_MAX = 48;
/** The widest tile whose ghost has no opening in its cap. */
const CLOSED_MAX = 24;
/** The corner of a small tile, which keeps a little more of itself than the sheet's. */
const SMALL_CORNER = 0.1875;
/** How many times finer a small icon is drawn before it is made as small as it is. */
const FINE = 8;

/** The icon of a small tile, in a picture that may leave room round it. */
function smallIcon(size: number, tile: number, [box, set]: readonly [Box, Eyes]): Picture {
  const [side, across, inset] = [size * FINE, tile * FINE, ((size - tile) / 2) * FINE];
  const [left, top, foot, wide, apart] = set.map((value) => value * FINE) as [...Eyes];
  const stands = {
    x: box.x * FINE + inset,
    y: box.y * FINE + inset,
    width: box.width * FINE,
    height: box.height * FINE,
  };
  const looks = eyes(left + inset, top + inset, foot + inset, wide, apart);
  const ground = cover(rounded(across, across * SMALL_CORNER, inset, inset), side, side);
  const drawn = ghost(side, side, stands, looks, tile <= CLOSED_MAX);
  return smaller(paint(side, side, [ground, LOGO_TILE], ...drawn), FINE);
}

/** Where a ghost this share of the tile wide stands on it, as on the sheet, on whole pixels. */
function standing(side: number, share: number): Box {
  const x = Math.round((side * (1 - share)) / 2);
  const width = side - 2 * x;
  const height = Math.round((width * LOGO_VIEWBOX[1]) / LOGO_VIEWBOX[0]);
  return { x, y: Math.round((side - height) / 2 + side * APP_ICON.low), width, height };
}

/** The app's icon: the ghost on its white tile, which may leave room round itself (`tile`). */
export function icon(size: number, tile = size): Picture {
  const small = SMALL[tile];
  if (small) return smallIcon(size, tile, small);
  if (tile <= SMALL_MAX) throw new Error(`no ghost is drawn for a tile of ${tile}px`);
  const inset = (size - tile) / 2;
  const { x, y, ...box } = standing(tile, APP_ICON.ghost);
  const radius = tile * APP_ICON.corner;
  const ground = cover(rounded(tile, radius, inset, inset), size, size);
  const line = Math.max(1, tile * 0.004);
  const inner = rounded(tile - 2 * line, radius - line, inset + line, inset + line);
  return paint(
    size,
    size,
    [ground, LOGO_TILE],
    [without(ground, cover(inner, size, size)), RIM],
    ...ghost(size, size, { x: x + inset, y: y + inset, ...box }),
  );
}

/**
 * The icon of a small tile as an SVG, which a tab's icon is where the browser takes one. It is drawn
 * on that tile's own grid, so its edges stand on whole pixels at every multiple of the size.
 */
export function vector(tile: number): string {
  const small = SMALL[tile];
  if (!small) throw new Error(`no ghost is drawn for a tile of ${tile}px`);
  const [box, [left, top, foot, wide, apart]] = small;
  const n = (value: number) => String(Number(value.toFixed(2)));
  const scale = LOGO_VIEWBOX.map((side, i) => ((i ? box.height : box.width) / side).toFixed(5));
  const path = (color: string, d: string) => `<path fill="${color}" d="${d}"/>`;
  // Its opening is the second of the cap's two shapes.
  const cap = tile <= CLOSED_MAX ? `${LOGO_CAP_PATH.split("Z")[0]}Z` : LOGO_CAP_PATH;
  const eye = (x: number) =>
    `<rect x="${n(x)}" y="${top}" width="${wide}" height="${foot - top}" rx="${n(wide / 2)}" fill="${LOGO_EYES}"/>`;
  const stands = `<g transform="translate(${box.x} ${box.y}) scale(${scale.join(" ")})">`;
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${tile}" height="${tile}" viewBox="0 0 ${tile} ${tile}">` +
    `<rect width="${tile}" height="${tile}" rx="${n(tile * SMALL_CORNER)}" fill="${LOGO_TILE}"/>` +
    `${stands}${path(LOGO_UNDER.light, LOGO_UNDER_PATH)}${path(LOGO_COLOR, LOGO_OUTLINE_PATH)}` +
    `${path(LOGO_CAP.light, cap)}</g>${eye(left)}${eye(left + apart)}</svg>`
  );
}

/** For a home screen, which cuts its own corners: a whole square, the ghost `share` of it wide. */
export function plate(size: number, share: number = APP_ICON.ghost): Picture {
  return paint(
    size,
    size,
    [new Float64Array(size * size).fill(1), LOGO_TILE],
    ...ghost(size, size, standing(size, share)),
  );
}

/**
 * The icon in layers, as Apple's Icon Composer keeps it: the files of its folder, by their path in it.
 *
 * An icon that is one picture is lit by the system since macOS 26: the ghost is shaded from its head
 * down, and a small icon stands in a grey frame. Of this one the system knows the parts, and that the
 * ghost takes no light, so it is as flat as the logo at every size. Its tile is white where somebody
 * has their icons dark too, and it has to say so: a system darkens a tile that says nothing. Where
 * they are tinted or clear the system draws the tile and has one colour for what stands on it: there
 * it gets the logo in one colour, for of the other it would see one white patch.
 *
 * `squares` are the systems that take it, as Icon Composer names them: "shared" is every one whose
 * icons are squares.
 */
export function layered(squares: "shared" | readonly string[]): ReadonlyMap<string, string> {
  const side = 1024;
  const [across, down] = LOGO_VIEWBOX;
  const { x, y, width, height } = standing(side, APP_ICON.ghost);
  const scale = `${(width / across).toFixed(6)} ${(height / down).toFixed(6)}`;
  const drawing = (...paths: readonly (readonly [color: string, d: string])[]) =>
    `<svg xmlns="http://www.w3.org/2000/svg" width="${side}" height="${side}" viewBox="0 0 ${side} ${side}">` +
    `<g transform="translate(${x} ${y}) scale(${scale})">` +
    `${paths.map(([color, d]) => `<path fill="${color}" d="${d}"/>`).join("")}</g></svg>\n`;
  const white = { solid: "srgb:1.00000,1.00000,1.00000,1.00000" };
  const layer = (name: string, tinted: boolean) => ({
    glass: false,
    "hidden-specializations": [{ value: tinted }, { appearance: "tinted", value: !tinted }],
    "image-name": `${name}.svg`,
    name,
  });
  const icon = {
    "fill-specializations": [{ value: white }, { appearance: "dark", value: white }],
    groups: [
      {
        layers: [layer("ghost", false), layer("ghost-ink", true)],
        shadow: { kind: "none", opacity: 0 },
        specular: false,
        translucency: { enabled: false, value: 0 },
      },
    ],
    "supported-platforms": { squares },
  };
  return new Map([
    ["icon.json", `${JSON.stringify(icon, null, 2)}\n`],
    [
      "Assets/ghost.svg",
      drawing(
        [LOGO_UNDER.light, LOGO_UNDER_PATH],
        [LOGO_COLOR, LOGO_OUTLINE_PATH],
        [LOGO_EYES, LOGO_EYE_PATHS.join("")],
        [LOGO_CAP.light, LOGO_CAP_PATH],
      ),
    ],
    ["Assets/ghost-ink.svg", drawing(["#ffffff", LOGO_INK_PATH])],
  ]);
}

const SIGNATURE = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/**
 * An 8-bit PNG in sRGB. A picture with nothing to see through can do without its opacity. Its rows
 * are unfiltered: flat colours come out smallest that way.
 */
export function png({ width, height, rgba }: Picture, opaque = false, density = 0): Buffer {
  const each = opaque ? 3 : 4;
  const stride = 1 + width * each;
  const rows = new Uint8Array(stride * height);
  for (let i = 0; i < width * height; i++)
    rows.set(
      rgba.subarray(i * 4, i * 4 + each),
      Math.floor(i / width) * stride + 1 + (i % width) * each,
    );
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, opaque ? 2 : 6, 0, 0, 0], 8);
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("sRGB", Uint8Array.of(0)),
    // Pixels a metre, across and down. A point is a 72nd of an inch.
    ...(density
      ? [chunk("pHYs", Buffer.concat([...Array(2).fill(be32(metre(density))), Buffer.of(1)]))]
      : []),
    chunk("IDAT", deflateSync(rows, { level: 9, memLevel: 9 })),
    chunk("IEND", new Uint8Array()),
  ]);
}

function chunk(type: string, body: Uint8Array): Buffer {
  const named = Buffer.concat([Buffer.from(type, "latin1"), body]);
  return Buffer.concat([be32(body.length), named, be32(crc32(named))]);
}

const metre = (density: number) => Math.round((density * 72) / 0.0254);

const be32 = (value: number) => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value);
  return out;
};

/** The pixels of a PNG that `png` wrote. */
export function pixels(file: Uint8Array): Picture {
  const bytes = Buffer.from(file);
  const data: Buffer[] = [];
  let [width, height, each] = [0, 0, 4];
  for (let at = SIGNATURE.length; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      [width, height] = [body.readUInt32BE(0), body.readUInt32BE(4)];
      each = body[9] === 2 ? 3 : 4;
    }
    if (type === "IDAT") data.push(body);
    at += length + 12;
  }
  const rows = inflateSync(Buffer.concat(data));
  const stride = 1 + width * each;
  const rgba = new Uint8Array(width * height * 4).fill(255);
  for (let i = 0; i < width * height; i++) {
    const from = Math.floor(i / width) * stride + 1 + (i % width) * each;
    rgba.set(rows.subarray(from, from + each), i * 4);
  }
  return { width, height, rgba };
}

/** A Windows icon: one PNG for each size, in the order given. */
export function ico(pictures: readonly Picture[]): Buffer {
  const files = pictures.map((picture) => png(picture));
  const head = Buffer.alloc(6 + 16 * files.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(files.length, 4);
  let start = head.length;
  pictures.forEach(({ width, height }, i) => {
    const entry = 6 + 16 * i;
    const length = files[i]?.length ?? 0;
    // 256 is written as 0. One plane of 32 bits a pixel.
    head.set([width & 255, height & 255, 0, 0], entry);
    head.writeUInt16LE(1, entry + 4);
    head.writeUInt16LE(32, entry + 6);
    head.writeUInt32LE(length, entry + 8);
    head.writeUInt32LE(start, entry + 12);
    start += length;
  });
  return Buffer.concat([head, ...files]);
}

/**
 * A macOS icon, drawn at every size Finder and the Dock ask for, each also at twice its density. The
 * two smallest are in the older form (colours, then their mask), which every release reads.
 */
export function icns(draw: (size: number) => Picture): Buffer {
  const parts: [string, Uint8Array][] = [];
  for (const [size, color, mask] of [
    [16, "is32", "s8mk"],
    [32, "il32", "l8mk"],
  ] as const) {
    const { rgba } = draw(size);
    const plane = (channel: number) => rgba.filter((_, i) => i % 4 === channel);
    parts.push([color, Buffer.concat([0, 1, 2].map((channel) => packed(plane(channel))))]);
    parts.push([mask, plane(3)]);
  }
  for (const [size, ...types] of [
    [32, "ic11"],
    [64, "ic12"],
    [128, "ic07"],
    [256, "ic13", "ic08"],
    [512, "ic14", "ic09"],
    [1024, "ic10"],
  ] as const) {
    const file = png(draw(size));
    for (const type of types) parts.push([type, file]);
  }
  const body = Buffer.concat(
    parts.map(([type, data]) =>
      Buffer.concat([Buffer.from(type, "latin1"), be32(data.length + 8), data]),
    ),
  );
  return Buffer.concat([Buffer.from("icns", "latin1"), be32(body.length + 8), body]);
}

/** One channel in the old form's own packing: 3 to 130 equal bytes as one, others in runs up to 128. */
function packed(plane: Uint8Array): Buffer {
  const out: number[] = [];
  let loose: number[] = [];
  const flush = () => {
    if (loose.length > 0) out.push(loose.length - 1, ...loose);
    loose = [];
  };
  for (let i = 0; i < plane.length; ) {
    const value = plane[i] ?? 0;
    let run = 1;
    while (run < 130 && plane[i + run] === value) run++;
    if (run >= 3) {
      flush();
      out.push(run + 125, value);
    } else {
      run = 1;
      loose.push(value);
      if (loose.length === 128) flush();
    }
    i += run;
  }
  flush();
  return Buffer.from(out);
}

/** A 24-bit Windows bitmap, the only pictures the installer takes. Nothing in it is see-through. */
export function bmp({ width, height, rgba }: Picture): Buffer {
  const stride = Math.ceil((width * 3) / 4) * 4;
  const out = Buffer.alloc(54 + stride * height);
  out.write("BM", 0, "latin1");
  out.writeUInt32LE(out.length, 2);
  out.writeUInt32LE(54, 10);
  out.writeUInt32LE(40, 14);
  out.writeInt32LE(width, 18);
  out.writeInt32LE(height, 22);
  out.writeUInt16LE(1, 26);
  out.writeUInt16LE(24, 28);
  out.writeUInt32LE(stride * height, 34);
  // The bottom row first, blue before green before red.
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const from = (y * width + x) * 4;
      out.set(rgba.slice(from, from + 3).reverse(), 54 + (height - 1 - y) * stride + x * 3);
    }
  return out;
}
