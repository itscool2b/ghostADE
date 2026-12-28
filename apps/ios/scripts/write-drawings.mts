/**
 * Writes the desktop's drawings (apps/desktop/src/components/art/Drawings.tsx) for the iPhone app,
 * so the phone draws its empty screens in the same hand and never keeps a copy of its own:
 *   - Sources/GhostMarks/Drawings.generated.swift: each drawing's box, its lines behind the ghost
 *     and before it as path data, and where the ghost is at home in it.
 *
 * The lines are the desktop's own. The phone's path reader takes no arcs (SVGPathParser.swift), so
 * those become curves on the way.
 *
 *   node apps/ios/scripts/write-drawings.mts          write the file
 *   node apps/ios/scripts/write-drawings.mts --check  fail when it is out of date (CI)
 */
import "./register-ts.mjs";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { emit, finish, repo, swiftHeader, swiftString } from "./lib.mjs";

const SCRIPT = "node apps/ios/scripts/write-drawings.mts";
const CHECK = `${SCRIPT} --check`;
const SOURCE = "apps/desktop/src/components/art/Drawings.tsx";

/** The drawings the phone draws, by the name it gives them, and the desktop's component. */
const DRAWINGS = {
  agents: "AgentsDrawing",
  bell: "BellDrawing",
  browser: "BrowserDrawing",
  changes: "ChangesDrawing",
  chat: "ChatDrawing",
  clock: "AutomationsDrawing",
  devices: "DevicesDrawing",
  folder: "FolderDrawing",
  notes: "NotesDrawing",
  phone: "PhoneDrawing",
  search: "SearchDrawing",
} as const;

const desktop = createRequire(repo("apps/desktop/package.json"));
const load = async (name: string) => {
  const module = await import(pathToFileURL(desktop.resolve(name)).href);
  return module.default ?? module;
};
const React = await load("react");
const ReactServer = await load("react-dom/server");
// Static imports resolve before register-ts.mjs runs, so the drawings load afterwards.
const drawings = await import(`../../desktop/src/components/art/Drawings.tsx`);

// The box every drawing stands in comes from Drawings.tsx, the line's weight and how wide a drawing
// stands from art.css: read them, so a change there reaches the phone.
const source = readFileSync(repo(SOURCE), "utf8");
const STYLES = "apps/desktop/src/art.css";
const styles = readFileSync(repo(STYLES), "utf8");
const line = Number(/stroke-width: var\(--line, ([\d.]+)\)/.exec(styles)?.[1]);
const stands = Number(/\.drawing \{[^}]*?\n {2}width: (\d+)px;/.exec(styles)?.[1]);
const page = /const PAGE = \[(\d+), (\d+)\] as const;/.exec(source)?.slice(1).map(Number);
if (!(line > 0 && stands > 0 && page?.length === 2))
  throw new Error(`${SOURCE} and ${STYLES}: no line weight, width or page`);

interface Point {
  readonly x: number;
  readonly y: number;
}

type Segment =
  | { readonly kind: "L"; readonly to: Point }
  | { readonly kind: "C"; readonly c1: Point; readonly c2: Point; readonly to: Point };

interface Subpath {
  readonly start: Point;
  readonly segments: Segment[];
  closed: boolean;
}

/** Path data as subpaths of absolute lines and cubics; arcs become cubics. */
function parse(d: string): Subpath[] {
  const tokens = d.match(/[MmLlHhVvCcSsAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? [];
  const rest = d.replace(/[MmLlHhVvCcSsAaZz]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g, "");
  if (/[^\s,]/.test(rest)) throw new Error(`unsupported path data: ${d}`);
  const subpaths: Subpath[] = [];
  let current: Subpath | null = null;
  let at: Point = { x: 0, y: 0 };
  /** The last curve's second handle, which a smooth curve mirrors; none after anything else. */
  let handle: Point | null = null;
  let command = "";
  let i = 0;
  const number = () => {
    const token = tokens[i++];
    if (token === undefined || /[A-Za-z]/.test(token)) throw new Error(`a number is missing: ${d}`);
    return Number(token);
  };
  const flag = () => {
    const value = number();
    if (value !== 0 && value !== 1) throw new Error(`an arc flag is not 0 or 1: ${d}`);
    return value === 1;
  };
  const open = () => {
    if (!current) throw new Error(`a path must start with M: ${d}`);
    return current;
  };
  while (i < tokens.length) {
    const token = tokens[i] as string;
    if (/[A-Za-z]/.test(token)) {
      command = token;
      i += 1;
      if (command === "Z" || command === "z") {
        const sub = open();
        sub.closed = true;
        at = sub.start;
        current = null;
        continue;
      }
    } else if (command === "" || command === "Z" || command === "z") {
      throw new Error(`a number without a command: ${d}`);
    }
    const relative = command === command.toLowerCase();
    const base = relative ? at : { x: 0, y: 0 };
    const mirrored = handle ? { x: 2 * at.x - handle.x, y: 2 * at.y - handle.y } : at;
    handle = null;
    switch (command.toUpperCase()) {
      case "M": {
        at = { x: base.x + number(), y: base.y + number() };
        current = { start: at, segments: [], closed: false };
        subpaths.push(current);
        // Pairs after a move are lines.
        command = relative ? "l" : "L";
        break;
      }
      case "L": {
        at = { x: base.x + number(), y: base.y + number() };
        open().segments.push({ kind: "L", to: at });
        break;
      }
      case "H": {
        at = { x: (relative ? at.x : 0) + number(), y: at.y };
        open().segments.push({ kind: "L", to: at });
        break;
      }
      case "V": {
        at = { x: at.x, y: (relative ? at.y : 0) + number() };
        open().segments.push({ kind: "L", to: at });
        break;
      }
      case "C": {
        const c1 = { x: base.x + number(), y: base.y + number() };
        const c2 = { x: base.x + number(), y: base.y + number() };
        const to = { x: base.x + number(), y: base.y + number() };
        open().segments.push({ kind: "C", c1, c2, to });
        at = to;
        handle = c2;
        break;
      }
      case "S": {
        const c2 = { x: base.x + number(), y: base.y + number() };
        const to = { x: base.x + number(), y: base.y + number() };
        open().segments.push({ kind: "C", c1: mirrored, c2, to });
        at = to;
        handle = c2;
        break;
      }
      case "A": {
        const rx = number();
        const ry = number();
        const rotation = number();
        const large = flag();
        const sweep = flag();
        const to = { x: base.x + number(), y: base.y + number() };
        open().segments.push(...arc(at, rx, ry, rotation, large, sweep, to));
        at = to;
        break;
      }
      default:
        throw new Error(`unsupported command ${command}: ${d}`);
    }
  }
  return subpaths;
}

/** An elliptical arc as cubics of at most a quarter turn (SVG 1.1, F.6.5 and F.6.6). */
function arc(
  from: Point,
  rxIn: number,
  ryIn: number,
  rotation: number,
  large: boolean,
  sweep: boolean,
  to: Point,
): Segment[] {
  if (from.x === to.x && from.y === to.y) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) return [{ kind: "L", to }];
  const phi = (rotation * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (from.x - to.x) / 2;
  const dy = (from.y - to.y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const numerator = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  let k = Math.sqrt(Math.max(0, numerator / denominator));
  if (large === sweep) k = -k;
  const cxp = (k * rx * y1) / ry;
  const cyp = (-k * ry * x1) / rx;
  const cx = cos * cxp - sin * cyp + (from.x + to.x) / 2;
  const cy = sin * cxp + cos * cyp + (from.y + to.y) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) =>
    Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const start = angle(1, 0, (x1 - cxp) / rx, (y1 - cyp) / ry);
  let turn = angle((x1 - cxp) / rx, (y1 - cyp) / ry, (-x1 - cxp) / rx, (-y1 - cyp) / ry);
  if (!sweep && turn > 0) turn -= 2 * Math.PI;
  else if (sweep && turn < 0) turn += 2 * Math.PI;
  const pieces = Math.max(1, Math.ceil(Math.abs(turn) / (Math.PI / 2) - 1e-9));
  const step = turn / pieces;
  const t = (4 / 3) * Math.tan(step / 4);
  const map = (u: number, v: number): Point => ({
    x: cx + rx * u * cos - ry * v * sin,
    y: cy + rx * u * sin + ry * v * cos,
  });
  const segments: Segment[] = [];
  let theta = start;
  for (let piece = 0; piece < pieces; piece += 1) {
    const [c1, s1, c2, s2] = [
      Math.cos(theta),
      Math.sin(theta),
      Math.cos(theta + step),
      Math.sin(theta + step),
    ];
    const last = piece === pieces - 1;
    segments.push({
      kind: "C",
      c1: map(c1 - t * s1, s1 + t * c1),
      c2: map(c2 + t * s2, s2 - t * c2),
      to: last ? to : map(c2, s2),
    });
    theta += step;
  }
  return segments;
}

const round = (value: number) => {
  if (!Number.isFinite(value)) throw new Error("a point is not finite");
  const r = Math.round(value * 100) / 100;
  return Object.is(r, -0) ? "0" : String(r);
};
const at = (point: Point) => `${round(point.x)} ${round(point.y)}`;

/** A line as the phone reads it: absolute moves, lines, curves and closes. */
function plain(d: string): string {
  return parse(d)
    .map(
      (sub) =>
        `M${at(sub.start)}${sub.segments
          .map((segment) =>
            segment.kind === "L"
              ? `L${at(segment.to)}`
              : `C${at(segment.c1)} ${at(segment.c2)} ${at(segment.to)}`,
          )
          .join("")}${sub.closed ? "Z" : ""}`,
    )
    .join("");
}

interface Line {
  readonly tone: "plain" | "faded" | "ink";
  /** Something made of paper: it is filled, and hides what is behind it. */
  readonly sheet: boolean;
  /** Its turn to draw itself as the drawing arrives. */
  readonly turn: number;
  readonly path: string;
}

/** Where the ghost is: its top left corner and its width in the drawing's units, and its mood. */
interface Haunt {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly mood?: string;
}

interface Drawing {
  readonly name: string;
  readonly doc: string;
  readonly width: number;
  readonly height: number;
  readonly behind: Line[];
  readonly before: Line[];
  readonly ghost: Haunt;
}

/** The desktop's own words on each drawing, its doc comment. */
function docs(): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of source.matchAll(/\/\*\*([\s\S]*?)\*\/\s*export function (\w+)\(/g)) {
    const text = (match[1] as string)
      .split("\n")
      .map((line) => line.replace(/^\s*\*\s?/, "").trim())
      .filter(Boolean)
      .join(" ");
    found.set(match[2] as string, text);
  }
  return found;
}

function attributes(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const match of text.matchAll(/([\w:-]+)="([^"]*)"/g))
    out[match[1] as string] = match[2] as string;
  return out;
}

/** What the phone knows how to draw a line in; a class beyond these is a mistake here. */
const TONES = new Set(["", "ink", "faded"]);

/** One layer of a drawing, as the desktop hands it to LineArt. */
function layer(component: string, content: unknown): Line[] {
  const html: string = ReactServer.renderToStaticMarkup(
    React.createElement(React.Fragment, null, content),
  );
  const paths = [...html.matchAll(/<path ([^>]*?)\s*\/?>(?:<\/path>)?/g)];
  if (html.replace(/<path [^>]*?>(?:<\/path>)?/g, "") !== "")
    throw new Error(`${component}: the phone draws paths only`);
  const lines: Line[] = [];
  let paper: string | undefined;
  for (const match of paths) {
    const attrs = attributes(match[1] as string);
    const d = attrs.d;
    const turn = Number(/^--i:(\d+)$/.exec(attrs.style ?? "")?.[1]);
    if (!d || !Number.isInteger(turn)) throw new Error(`${component}: a path without data or turn`);
    const kind = attrs.class ?? "";
    if (paper !== undefined && (paper !== d || kind === "paper"))
      throw new Error(`${component}: the phone's paper has a line round it`);
    if (kind === "paper") {
      paper = d;
      continue;
    }
    if (!TONES.has(kind)) throw new Error(`${component}: unknown class ${kind}`);
    lines.push({
      tone: kind === "ink" ? "ink" : kind === "faded" ? "faded" : "plain",
      sheet: paper === d,
      turn,
      path: plain(d),
    });
    paper = undefined;
  }
  if (paper !== undefined) throw new Error(`${component}: the phone's paper has a line round it`);
  return lines;
}

function read(name: string, component: string, words: Map<string, string>): Drawing {
  const drawing = drawings[component];
  if (typeof drawing !== "function") throw new Error(`${SOURCE} has no ${component}`);
  // A drawing is a plain function that answers with one Drawing element: what it holds, unmounted.
  const {
    size = page,
    ghost,
    behind,
    children,
  } = drawing().props as {
    readonly size?: readonly number[];
    readonly ghost?: Haunt;
    readonly behind?: unknown;
    readonly children?: unknown;
  };
  const [width, height] = size;
  if (!(width && height)) throw new Error(`${component}: no size`);
  if (!(ghost && ghost.width > 0)) throw new Error(`${component}: nobody is at home`);
  if (ghost.mood !== undefined && !["idle", "wait", "asleep"].includes(ghost.mood))
    throw new Error(`${component}: the phone's ghost knows no mood ${ghost.mood}`);
  const layers = { behind: layer(component, behind), before: layer(component, children) };
  if (layers.behind.length + layers.before.length === 0) throw new Error(`${component}: no lines`);
  const doc = words.get(component);
  if (!doc) throw new Error(`${component}: no doc comment in ${SOURCE}`);
  return { name, doc, width, height, ghost, ...layers };
}

const words = docs();
const all = Object.entries(DRAWINGS).map(([name, component]) => read(name, component, words));

const layerSource = (name: "behind" | "before", ...doc: readonly string[]) => [
  ...doc.map((line) => `    /// ${line}`),
  `    var ${name}: [DrawingLine] {`,
  "        switch self {",
  ...all.flatMap((drawing) =>
    drawing[name].length === 0
      ? [`        case .${drawing.name}: []`]
      : [
          `        case .${drawing.name}:`,
          "            [",
          ...drawing[name].map(
            ({ tone, sheet, turn, path }) =>
              `                DrawingLine(tone: .${tone}, sheet: ${sheet}, turn: ${turn}, path: ${swiftString(path)}),`,
          ),
          "            ]",
        ],
  ),
  "        }",
  "    }",
];

const swift = [
  swiftHeader(SCRIPT, `${SOURCE} and ${STYLES}`, CHECK),
  "public import CoreGraphics",
  "",
  "/// The desktop's drawings the phone draws its empty screens with, by their names here. Each is",
  "/// decorative: the words beside it say what it shows.",
  "public enum GhostDrawing: String, CaseIterable, Sendable {",
  ...all.flatMap((drawing) => [`    /// ${drawing.doc}`, `    case ${drawing.name}`]),
  "",
  "    /// The drawing's own box, in its units: its lines and the ghost are placed in it.",
  "    var viewBox: CGSize {",
  "        switch self {",
  ...all.map(
    (drawing) =>
      `        case .${drawing.name}: CGSize(width: ${drawing.width}, height: ${drawing.height})`,
  ),
  "        }",
  "    }",
  "",
  "    /// The weight of a drawing's line, in its units (art.css, the default of --line).",
  `    static let lineWidth: CGFloat = ${line}`,
  "",
  "    /// How wide a drawing stands on an empty page, in points (art.css).",
  `    public static let width: CGFloat = ${stands}`,
  "",
  "    /// Where the ghost is at home in it, and what it is up to.",
  "    var ghost: DrawingGhost {",
  "        switch self {",
  ...all.map(
    ({ name, ghost }) =>
      `        case .${name}: DrawingGhost(x: ${ghost.x}, y: ${ghost.y}, width: ${ghost.width}, mood: .${ghost.mood ?? "idle"})`,
  ),
  "        }",
  "    }",
  "",
  ...layerSource("behind", "Its lines behind the ghost, in the order the desktop draws them."),
  "",
  ...layerSource("before", "Its lines before the ghost, in the same way."),
  "}",
  "",
].join("\n");

emit(repo("apps/ios/GhostKit/Sources/GhostMarks/Drawings.generated.swift"), swift);
finish(SCRIPT);
