/**
 * Writes the iPhone app's two palettes, apps/ios/GhostKit/Sources/GhostTheme/Palettes.generated.swift,
 * and its launch screen's colour from the desktop's own, never by hand:
 *   - Ghost Dark and Ghost Light are GRAPHITE_COLORS and GRAPHITE_LIGHT_COLORS (tokens.ts), plus the
 *     values only tokens.css declares (the ink ladder, the card, the brand plate). Light cascades
 *     over dark, as the stylesheet does.
 *   - The launch screen's colour (LaunchBackground in the asset catalog, which Info.plist names) is
 *     Ghost's own window in each appearance, so the app opens on the colour it stands on.
 *   - The sent message's paper comes from apps/desktop/src/ui-tokens.css: the ink mixed into the
 *     pane, a little more of it in dark, with the ink itself for the words in both. The two shares
 *     are read from there.
 *
 *   node apps/ios/scripts/write-palettes.mts          write the files
 *   node apps/ios/scripts/write-palettes.mts --check  fail when they are out of date (CI)
 */
import { readFileSync } from "node:fs";
import {
  GRAPHITE_COLORS,
  GRAPHITE_LIGHT_COLORS,
} from "../../../packages/ui/src/graphite/tokens.ts";
import { emit, finish, repo, swiftHeader, xcodeJson } from "./lib.mjs";

const SCRIPT = "node apps/ios/scripts/write-palettes.mts";
const OUTPUT = repo("apps/ios/GhostKit/Sources/GhostTheme/Palettes.generated.swift");
const LAUNCH = repo(
  "apps/ios/Ghost/Resources/Assets.xcassets/LaunchBackground.colorset/Contents.json",
);

type Appearance = "dark" | "light";
type Tokens = Map<string, string>;

/** `--g-*` declarations in a piece of CSS, by name without the prefix. */
function declarations(css: string): Tokens {
  const found: Tokens = new Map();
  for (const match of css.matchAll(/--g-([\w-]+)\s*:\s*([^;]+);/g)) {
    found.set(match[1] ?? "", (match[2] ?? "").replace(/\s+/g, " ").trim());
  }
  return found;
}

/**
 * How much ink the sent message's paper takes in each appearance, and that it is still fg-1 mixed into
 * the pane with fg-1 on it: ui-tokens.css has it once for dark (:root) and once for light.
 */
function paperShares(): Record<Appearance, number> {
  const css = readFileSync(repo("apps/desktop/src/ui-tokens.css"), "utf8");
  const papers = [...css.matchAll(/--ui-paper:\s*([^;]+);/g)].map((match) => match[1] ?? "");
  const inks = [...css.matchAll(/--ui-paper-ink:\s*([^;]+);/g)].map((match) => match[1] ?? "");
  const shares = papers.map((value) =>
    Number(
      /^color-mix\(in srgb, var\(--g-fg-1\) ([\d.]+)%, var\(--g-glass-layer\)\)$/.exec(
        value.replace(/\s+/g, " ").trim(),
      )?.[1],
    ),
  );
  const [dark, light] = shares;
  if (shares.length !== 2 || !(dark && dark < 100) || !(light && light < 100))
    throw new Error("ui-tokens.css: --ui-paper is no longer the ink in the pane, twice");
  if (inks.length !== 2 || inks.some((ink) => ink.trim() !== "var(--g-fg-1)"))
    throw new Error("ui-tokens.css: --ui-paper-ink is no longer fg-1, twice");
  return { dark: dark / 100, light: light / 100 };
}
const PAPER = paperShares();

const tokensCss = readFileSync(repo("packages/ui/src/graphite/tokens.css"), "utf8");
const LIGHT_SELECTOR = ':root[data-theme="light"]';
const rootBlock = /:root \{([\s\S]*?)\n\}/.exec(tokensCss.split(LIGHT_SELECTOR)[0] ?? "")?.[1];
const lightBlock = /:root\[data-theme="light"\] \{([^}]+)\}/.exec(tokensCss)?.[1];
if (!rootBlock || !lightBlock) throw new Error("tokens.css: the :root or light block is missing");

/** Graphite in each appearance: the stylesheet's cascade, checked against tokens.ts. */
const GRAPHITE: Record<Appearance, Tokens> = {
  dark: declarations(rootBlock),
  light: new Map([...declarations(rootBlock), ...declarations(lightBlock)]),
};
for (const [appearance, mirror] of [
  ["dark", GRAPHITE_COLORS],
  ["light", GRAPHITE_LIGHT_COLORS],
] as const) {
  for (const [name, value] of Object.entries(mirror)) {
    const css = GRAPHITE[appearance].get(name);
    if (css !== value) {
      throw new Error(`tokens.ts and tokens.css disagree on ${appearance} --g-${name}`);
    }
  }
}

interface Rgba {
  readonly hex: number;
  readonly alpha: number;
}

/** A `#rrggbb` or `rgb(r g b / a)` value. */
function parse(value: string, what: string): Rgba {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex?.[1]) return { hex: Number.parseInt(hex[1], 16), alpha: 1 };
  const rgb = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(value);
  if (rgb) {
    const [r, g, b] = [rgb[1], rgb[2], rgb[3]].map(Number);
    const alpha = Number(rgb[4]);
    if ([r, g, b].some((c) => c === undefined || c > 255) || !(alpha >= 0 && alpha <= 1)) {
      throw new Error(`${what}: out of range: ${value}`);
    }
    return { hex: ((r ?? 0) << 16) | ((g ?? 0) << 8) | (b ?? 0), alpha };
  }
  throw new Error(`${what}: not a #rrggbb or rgb(r g b / a) colour: ${value}`);
}

const channel = (color: Rgba, shift: number) => (color.hex >> shift) & 255;

/**
 * CSS `color-mix(in srgb, a <amount>, b)` of two opaque colours, rounded to 8 bits. It is counted in
 * fractions, as RGBA.swift counts it, so a channel that falls between two steps falls the same way.
 */
function mix(a: Rgba, amount: number, b: Rgba): Rgba {
  if (a.alpha !== 1 || b.alpha !== 1) throw new Error("mix: only opaque colours");
  const [r, g, bl] = [16, 8, 0].map((shift) =>
    Math.round(
      ((channel(a, shift) / 255) * amount + (channel(b, shift) / 255) * (1 - amount)) * 255,
    ),
  );
  return { hex: ((r ?? 0) << 16) | ((g ?? 0) << 8) | (bl ?? 0), alpha: 1 };
}

interface Field {
  readonly name: string;
  readonly doc: string;
  readonly token?: string;
  readonly derive?: (color: (token: string) => Rgba, appearance: Appearance) => Rgba;
}

const field = (name: string, token: string, doc: string): Field => ({ name, token, doc });

const percent = (share: number) => `${Number((share * 100).toFixed(1))}%`;

/** Every colour a palette holds, in declaration order, with the token it comes from. */
const FIELDS: readonly Field[] = [
  field("window", "window", "The opaque window under everything (`--g-window`)."),
  field("page", "bg", "The page (`--g-bg`)."),
  field("pane", "glass-layer", "The solid pane content sits on (`--g-glass-layer`)."),
  field(
    "raised",
    "glass-pop",
    "A raised layer on the pane: the message box, what waits for the person (`--g-glass-pop`).",
  ),
  field(
    "card",
    "card",
    "A card on the pane: a breath of ink, with no line around it (`--g-card`).",
  ),
  field("surface1", "surface-1", "Surface 1 (`--g-surface-1`); in dark each surface is lighter."),
  field("surface2", "surface-2", "Surface 2 (`--g-surface-2`)."),
  field("surface3", "surface-3", "Surface 3 (`--g-surface-3`), the agent tile."),
  field("surface4", "surface-4", "Surface 4 (`--g-surface-4`)."),
  field("overlay", "overlay", "Menus and popovers, which are solid (`--g-overlay`)."),
  field(
    "brandPlate",
    "brand-plate",
    "The plate under the agents' white marks, dark in both appearances (`--g-brand-plate`).",
  ),
  field("line", "line", "An ordinary divider (`--g-line`)."),
  field(
    "lineStrong",
    "line-strong",
    "A strong line: control outlines, and an agent's tile while it is not installed (`--g-line-strong`).",
  ),
  field("fg1", "fg-1", "Primary text (`--g-fg-1`)."),
  field("fg2", "fg-2", "Secondary text (`--g-fg-2`)."),
  field("fg3", "fg-3", "Tertiary text and meta lines (`--g-fg-3`)."),
  field("fg4", "fg-4", "Disabled text (`--g-fg-4`)."),
  field("primary", "primary", "A filled control at rest (`--g-primary`)."),
  field(
    "primaryHover",
    "primary-hover",
    "A filled control under the pointer (`--g-primary-hover`).",
  ),
  field(
    "primaryPressed",
    "primary-active",
    "A filled control while pressed (`--g-primary-active`).",
  ),
  field("onPrimary", "on-light", "The label on a filled control (`--g-on-light`)."),
  field(
    "primaryDisabled",
    "fill-primary-disabled",
    "A filled control that cannot act yet (`--g-fill-primary-disabled`).",
  ),
  field(
    "ghost",
    "ghost",
    "The ghost's own light blue, the same in dark and in light (`--g-ghost`).",
  ),
  field("ghostEyes", "ghost-eyes", "The ghost's eyes, white in both (`--g-ghost-eyes`)."),
  field(
    "ghostCap",
    "ghost-cap",
    "The ghost's cap: navy, and in dark a step lighter, or it would not be seen (`--g-ghost-cap`).",
  ),
  field(
    "ghostUnder",
    "ghost-under",
    "The underside of the cap's brim and the button on top of it (`--g-ghost-under`).",
  ),
  field(
    "accent",
    "volt",
    "The ghost's blue as words, a link's, deep enough on every layer to read (`--g-volt`).",
  ),
  field("accentFill", "accent", "The ghost's blue as a fill: Send (`--g-accent`)."),
  field("onAccent", "on-accent", "What stands on the accent's fill (`--g-on-accent`)."),
  field(
    "accentLine",
    "accent-line",
    "The ghost's blue as a dot, a bar or a thin line, deep enough to be seen (`--g-accent-line`).",
  ),
  field("chosen", "chosen", "The grey of what is chosen (`--g-chosen`)."),
  field("focus", "focus", "Focus rings (`--g-focus`)."),
  field("selection", "selection", "Selected text and rows (`--g-selection`)."),
  field("hover", "hover", "A solid row under the pointer (`--g-hover`)."),
  field("green", "green", "Success (`--g-green`)."),
  field(
    "greenLine",
    "green-line",
    "Success as a dot, a bar or a thin line, deep enough to be seen (`--g-green-line`).",
  ),
  field("red", "red", "Failure and destructive actions (`--g-red`)."),
  field("redLine", "red-line", "Failure as a dot, a bar or a thin line (`--g-red-line`)."),
  field("redHover", "red-hover", "A destructive control under the pointer (`--g-red-hover`)."),
  field("amber", "warning", "Caution: away, waiting (`--g-warning`)."),
  field(
    "amberLine",
    "warning-line",
    "Caution as a dot, a bar or a thin line (`--g-warning-line`).",
  ),
  field("onDanger", "on-danger", "The label on a red fill (`--g-on-danger`)."),
  field("inkControl", "glass-control", "Ink ladder: a quiet control (`--g-glass-control`)."),
  field(
    "inkHover",
    "glass-control-hover",
    "Ink ladder: a control under the pointer (`--g-glass-control-hover`).",
  ),
  field(
    "inkActive",
    "glass-control-active",
    "Ink ladder: a pressed control (`--g-glass-control-active`).",
  ),
  field("rim", "glass-rim", "Ink ladder: a layer's hairline rim (`--g-glass-rim`)."),
  field(
    "rimStrong",
    "glass-rim-strong",
    "Ink ladder: a stronger rim, as on focus (`--g-glass-rim-strong`).",
  ),
  {
    name: "paper",
    doc: `The sent message's bubble: the ink mixed into the pane, ${percent(PAPER.dark)} in dark and ${percent(PAPER.light)} in light.`,
    derive: (color, appearance) => mix(color("fg-1"), PAPER[appearance], color("glass-layer")),
  },
  {
    name: "onPaper",
    doc: "The words on the paper: fg-1 in both appearances.",
    derive: (color) => color("fg-1"),
  },
  field("codeBackground", "code-bg", "Behind code blocks (`--g-code-bg`)."),
  field("codeText", "code-fg", "Code's own text, between fg-1 and fg-2 (`--g-code-fg`)."),
  field(
    "syntaxKeyword",
    "code-keyword",
    "highlight.js keyword, selector-tag, built_in, doctag, template-tag and type (`--g-code-keyword`).",
  ),
  field(
    "syntaxString",
    "code-string",
    "highlight.js string, regexp, template-variable, symbol, link, selector-attr and selector-pseudo (`--g-code-string`).",
  ),
  field(
    "syntaxNumber",
    "code-number",
    "highlight.js number, literal and bullet (`--g-code-number`).",
  ),
  field(
    "syntaxTitle",
    "code-function",
    "highlight.js title, section, selector-id, selector-class and name (`--g-code-function`).",
  ),
  field(
    "syntaxAttr",
    "code-attr",
    "highlight.js attr, attribute, property, params and variable (`--g-code-attr`).",
  ),
  field("syntaxComment", "code-dim", "highlight.js comment, quote and meta (`--g-code-dim`)."),
  field("syntaxAddition", "green", "highlight.js addition (`--g-green`)."),
  field("syntaxDeletion", "red-hover", "highlight.js deletion (`--g-red-hover`)."),
  field("terminalBackground", "terminal-bg", "Behind terminal output (`--g-terminal-bg`)."),
  field("terminalText", "terminal-fg", "Terminal text (`--g-terminal-fg`)."),
  field("terminalCursor", "terminal-cursor", "The terminal's cursor (`--g-terminal-cursor`)."),
  field(
    "terminalCursorText",
    "terminal-cursor-text",
    "Text under the terminal's cursor (`--g-terminal-cursor-text`).",
  ),
  field(
    "terminalSelection",
    "terminal-selection",
    "Selected terminal text (`--g-terminal-selection`).",
  ),
  field("diffHunk", "diff-hunk", "A diff's hunk header band (`--g-diff-hunk`)."),
  field("diffAddLine", "diff-add-line", "An added line (`--g-diff-add-line`)."),
  field(
    "diffAddWord",
    "diff-add-word",
    "The changed words on an added line (`--g-diff-add-word`).",
  ),
  field("diffDeleteLine", "diff-del-line", "A removed line (`--g-diff-del-line`)."),
  field(
    "diffDeleteWord",
    "diff-del-word",
    "The changed words on a removed line (`--g-diff-del-word`).",
  ),
  field("scrim", "scrim", "Behind a modal (`--g-scrim`)."),
];

/** The terminal's sixteen ANSI colours, in SGR order (30 to 37, then 90 to 97). */
const ANSI = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "bright-black",
  "bright-red",
  "bright-green",
  "bright-yellow",
  "bright-blue",
  "bright-magenta",
  "bright-cyan",
  "bright-white",
].map((name) => `ansi-${name}`);

function swiftColor({ hex, alpha }: Rgba): string {
  const digits = `0x${hex.toString(16).padStart(6, "0")}`;
  return alpha === 1 ? `RGBA(hex: ${digits})` : `RGBA(hex: ${digits}, alpha: ${alpha})`;
}

const palettes = (["dark", "light"] as const).map((appearance) => {
  const tokens = GRAPHITE[appearance];
  const color = (token: string): Rgba => {
    const value = tokens.get(token);
    if (value === undefined) throw new Error(`${appearance}: --g-${token} is missing`);
    // A token may be another one by a second name: --g-card is --g-glass-card.
    const other = /^var\(--g-([\w-]+)\)$/.exec(value)?.[1];
    return other ? color(other) : parse(value, `${appearance} --g-${token}`);
  };
  // The palette leaves out --g-outline, which is the strong line.
  if (tokens.get("outline") !== tokens.get("line-strong")) {
    throw new Error(`${appearance}: --g-outline is no longer --g-line-strong`);
  }
  const args = [
    `isDark: ${appearance === "dark"}`,
    ...FIELDS.map((f) => {
      const value = f.derive ? f.derive(color, appearance) : color(f.token ?? "");
      return `${f.name}: ${swiftColor(value)}`;
    }),
    `ansi: [\n${ANSI.map((token) => `            ${swiftColor(color(token))},`).join("\n")}\n        ]`,
  ];
  return (
    `    /// Ghost ${appearance === "dark" ? "Dark" : "Light"}.\n` +
    `    static let ghost${appearance === "dark" ? "Dark" : "Light"} = Palette(\n${args.map((arg) => `        ${arg}`).join(",\n")}\n    )`
  );
});

const properties = [
  "    /// Whether this is Ghost Dark.",
  "    public let isDark: Bool",
  ...FIELDS.flatMap((f) => [`    /// ${f.doc}`, `    public let ${f.name}: RGBA`]),
  "    /// The terminal's sixteen ANSI colours, in SGR order: black, red, green, yellow, blue,",
  "    /// magenta, cyan and white, then their bright forms (`--g-ansi-*`).",
  "    public let ansi: [RGBA]",
];

const swift = `${swiftHeader(
  SCRIPT,
  "packages/ui/src/graphite/tokens.ts and tokens.css, and apps/desktop/src/ui-tokens.css",
  `${SCRIPT} --check`,
)}
/// Every colour the app draws with in one of Ghost's two looks, as the desktop's \`--g-*\` tokens
/// resolve there.
public struct Palette: Sendable, Hashable {
${properties.join("\n")}
}

extension Palettes {
${palettes.join("\n\n")}
}
`;

emit(OUTPUT, swift);

/** Ghost's window as an asset catalog's colour, for light and, marked so, for dark. */
const launch = (["light", "dark"] as const).map((appearance) => {
  const window = parse(GRAPHITE[appearance].get("window") ?? "", `${appearance} --g-window`);
  if (window.alpha !== 1) throw new Error("the launch screen's colour must be opaque");
  const part = (shift: number) =>
    `0x${channel(window, shift).toString(16).toUpperCase().padStart(2, "0")}`;
  return {
    ...(appearance === "dark"
      ? { appearances: [{ appearance: "luminosity", value: "dark" }] }
      : {}),
    color: {
      "color-space": "srgb",
      components: { alpha: "1.000", blue: part(0), green: part(8), red: part(16) },
    },
    idiom: "universal",
  };
});
emit(LAUNCH, `${xcodeJson({ colors: launch, info: { author: "xcode", version: 1 } })}\n`);
finish(SCRIPT);
