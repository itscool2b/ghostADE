/**
 * The app where the website draws it: each `--m-*` colour of those drawings and the desktop token it
 * is (without `--g-`). On the white page the drawings are Ghost Light: the website's base.css holds
 * the values, and its static tests hold those to the tokens. On the dark page they are Ghost Dark's
 * own tokens. What no drawing uses is not listed.
 */

export const DRAWN_APP = {
  ink: "fg-1",
  "on-ink": "on-light",
  "fg-2": "fg-2",
  "fg-3": "fg-3",
  window: "window",
  surface: "glass-layer",
  raised: "glass-pop",
  line: "line",
  rim: "glass-rim",
  "rim-strong": "glass-rim-strong",
  fill: "glass-control",
  "fill-hover": "glass-control-hover",
  card: "glass-card",
  chosen: "chosen",
  accent: "accent",
  "on-accent": "on-accent",
  mark: "accent-line",
  blue: "volt",
  green: "green",
  red: "red",
  "add-bg": "diff-add-line",
  code: "code-bg",
  "code-fg": "code-fg",
  inline: "shadow-inline",
  pop: "shadow-pop",
} as const satisfies Readonly<Record<string, string>>;

/** How much of the ink is in a sent message's ground in light, over the pane (`--ui-paper`). */
const PAPER = 0.045;

type Appearance = "dark" | "light";
type Values = Readonly<Record<string, string>>;

const channels = (hex: string): number[] =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16));

function mix(under: string, over: string, share: number): string {
  const [a, b] = [channels(under), channels(over)];
  const part = (at: number) => Math.round((a[at] ?? 0) + ((b[at] ?? 0) - (a[at] ?? 0)) * share);
  return `#${[0, 1, 2].map((at) => part(at).toString(16).padStart(2, "0")).join("")}`;
}

/** The base palette's tokens, both appearances whole, out of tokens.css itself. */
export function baseTokens(tokensCss: string): Record<Appearance, Values> {
  const block = (selector: string): Values => {
    const from = tokensCss.indexOf(`\n${selector} {`);
    if (from < 0) throw new Error(`tokens.css has no ${selector}`);
    const body = tokensCss
      .slice(tokensCss.indexOf("{", from) + 1, tokensCss.indexOf("\n}", from))
      .replace(/\/\*[\s\S]*?\*\//g, "");
    return Object.fromEntries(
      Array.from(body.matchAll(/--g-([\w-]+):\s*([^;]+);/g), ([, name = "", value = ""]) => [
        name,
        value.replace(/\s+/g, " ").trim(),
      ]),
    );
  };
  const dark = block(":root");
  return { dark, light: { ...dark, ...block(':root[data-theme="light"]') } };
}

/** Every `--m-*` value (without `--m-`), from the light tokens. */
export function drawnApp(tokens: Values): Values {
  const value = (name: string) => {
    const found = tokens[name];
    if (!found) throw new Error(`No --g-${name}`);
    return found;
  };
  return {
    k: channels(value("fg-1")).join(" "),
    ...Object.fromEntries(Object.entries(DRAWN_APP).map(([ours, theirs]) => [ours, value(theirs)])),
    paper: mix(value("glass-layer"), value("fg-1"), PAPER),
  };
}
