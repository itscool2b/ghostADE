/**
 * The Graphite values code needs as numbers or hex strings: build steps rasterise brand images from
 * them (the website social card), and contrast is checked in tests. tokens.css is the source of
 * truth for styling; tokens.test.ts fails if the two drift.
 */

/** Solid colours, as lowercase `#rrggbb`, named after their `--g-*` custom property. */
export const GRAPHITE_COLORS = {
  bg: "#0e0f12",
  "surface-1": "#131519",
  "surface-2": "#181b20",
  "surface-3": "#1f2329",
  "surface-4": "#272c33",
  "line-faint": "#191c21",
  line: "#23272e",
  "line-strong": "#6c7582",
  "fg-1": "#f2f4f8",
  "fg-2": "#a9b0bb",
  "fg-3": "#9199a5",
  "fg-4": "#5f6772",
  "on-light": "#0b0d12",
  primary: "#f2f4f8",
  "primary-hover": "#dfe3ea",
  "primary-active": "#cad0d9",
  accent: "#8cc3ff",
  "accent-hover": "#a3cfff",
  "accent-active": "#75b4f7",
  "on-accent": "#0b0d12",
  "accent-line": "#8cc3ff",
  volt: "#8cc3ff",
  green: "#5fd598",
  red: "#fd7772",
  "red-hover": "#fe938e",
  "green-line": "#5fd598",
  "red-line": "#fd7772",
  "warning-line": "#e7cc76",
  "diff-hunk": "#0b0c0f",
  selection: "#203a5a",
  focus: "#8cc3ff",
  "code-fg": "#d0d6e0",
  "code-bright": "#f2f4f8",
  "code-dim": "#8a93a0",
  "code-keyword": "#8cc3ff",
  "code-string": "#8fdcb9",
  "code-number": "#c8aaf2",
  "code-function": "#f2f4f8",
  "code-type": "#8cc3ff",
  "code-builtin": "#8cc3ff",
  "code-attr": "#f2f4f8",
  "ansi-black": "#4a515c",
  "ansi-red": "#fd7772",
  "ansi-green": "#5fd598",
  "ansi-yellow": "#e7cc76",
  "ansi-blue": "#80b3fd",
  "ansi-magenta": "#d2a0f1",
  "ansi-cyan": "#6ed4d7",
  "ansi-white": "#d0d6e0",
  "ansi-bright-black": "#8a93a0",
  "ansi-bright-red": "#fe9b96",
  "ansi-bright-green": "#89e5b1",
  "ansi-bright-yellow": "#f4dd94",
  "ansi-bright-blue": "#a0c6ff",
  "ansi-bright-magenta": "#dfb9f8",
  "ansi-bright-cyan": "#98e4e6",
  "ansi-bright-white": "#f2f4f8",
  "project-slate": "#8a98a6",
  "project-sand": "#a59e92",
  "project-sage": "#8c9c88",
  "project-clay": "#a88e80",
  "shade-near": "#050607",
  "shade-far": "#121418",
  hover: "#1f2329",
  selected: "#272c33",
  outline: "#6c7582",
  overlay: "#181b20",
  warning: "#e7cc76",
  "warning-tint": "#2a271d",
  "green-tint": "#17281f",
  "red-tint": "#2d1c1e",
  "on-danger": "#160b0c",
  "code-bg": "#131519",
  "terminal-bg": "#0e0f12",
  "terminal-fg": "#d0d6e0",
  "terminal-cursor": "#8cc3ff",
  "terminal-cursor-text": "#0e0f12",
  "terminal-selection": "#203a5a",
  window: "#08090b",
} as const;

/** Light counterpart, with the same semantic keys. */
export const GRAPHITE_LIGHT_COLORS = {
  bg: "#ffffff",
  "surface-1": "#ffffff",
  "surface-2": "#f7fafe",
  "surface-3": "#eff5fc",
  "surface-4": "#e6eef8",
  "line-faint": "#eef3f9",
  line: "#e0e8f1",
  "line-strong": "#7f8a99",
  "fg-1": "#0b0d12",
  "fg-2": "#434b58",
  "fg-3": "#5b6472",
  "fg-4": "#98a2b0",
  "on-light": "#ffffff",
  primary: "#0b0d12",
  "primary-hover": "#262c37",
  "primary-active": "#000000",
  accent: "#8cc3ff",
  "accent-hover": "#7ab8fc",
  "accent-active": "#68abf5",
  "on-accent": "#0b0d12",
  "accent-line": "#146ef5",
  volt: "#0f5bd6",
  green: "#0f6b3a",
  red: "#b3231f",
  "red-hover": "#961a17",
  "green-line": "#0f9548",
  "red-line": "#e0322c",
  "warning-line": "#c26a00",
  "diff-hunk": "#f7fafe",
  selection: "#bfdfff",
  focus: "#146ef5",
  "code-fg": "#1f2530",
  "code-bright": "#0b0d12",
  "code-dim": "#5b6472",
  "code-keyword": "#1a5fb8",
  "code-string": "#0d6b50",
  "code-number": "#6f3bab",
  "code-function": "#0b0d12",
  "code-type": "#1a5fb8",
  "code-builtin": "#1a5fb8",
  "code-attr": "#0b0d12",
  "ansi-black": "#1d222b",
  "ansi-red": "#b3231f",
  "ansi-green": "#0f6b3a",
  "ansi-yellow": "#7a5200",
  "ansi-blue": "#1a5fb8",
  "ansi-magenta": "#763ba7",
  "ansi-cyan": "#00677a",
  "ansi-white": "#565f6d",
  "ansi-bright-black": "#5b6472",
  "ansi-bright-red": "#901e1c",
  "ansi-bright-green": "#0d532a",
  "ansi-bright-yellow": "#6b4300",
  "ansi-bright-blue": "#164c96",
  "ansi-bright-magenta": "#622f8c",
  "ansi-bright-cyan": "#005461",
  "ansi-bright-white": "#0b0d12",
  "project-slate": "#8a98a6",
  "project-sand": "#a59e92",
  "project-sage": "#8c9c88",
  "project-clay": "#a88e80",
  "shade-near": "#dfe9f5",
  "shade-far": "#eff5fc",
  hover: "#eff5fc",
  selected: "#e6eef8",
  outline: "#7f8a99",
  overlay: "#ffffff",
  warning: "#8a4a00",
  "warning-tint": "#fdf3e6",
  "green-tint": "#e9f6ef",
  "red-tint": "#fdeeee",
  "on-danger": "#ffffff",
  "code-bg": "#f7fafe",
  "terminal-bg": "#ffffff",
  "terminal-fg": "#1f2530",
  "terminal-cursor": "#146ef5",
  "terminal-cursor-text": "#ffffff",
  "terminal-selection": "#bfdfff",
  window: "#ffffff",
} as const;

export const GRAPHITE_THEMES = { dark: GRAPHITE_COLORS, light: GRAPHITE_LIGHT_COLORS } as const;

export type GraphiteColor = keyof typeof GRAPHITE_COLORS;

/** Durations in ms, mirroring `--g-dur-*` (authored; see docs/design/visual-language.md). */
export const GRAPHITE_DURATIONS = {
  glide: 240,
  bloom: 2400,
  micro: 80,
  fast: 120,
  base: 160,
  letter: 250,
  panel: 180,
  settle: 120,
  row: 240,
  dim: 120,
  step: 180,
  headline: 240,
  reveal: 240,
  count: 240,
  tick: 1100,
  shimmer: 1400,
  glint: 3000,
  cycle: 3000,
  timer: 7500,
  exit: 120,
  wave: 80,
  ink: 560,
  dissolve: 320,
  found: 1600,
  flight: 640,
  arrive: 1100,
  land: 360,
  spring: 420,
  hover: 4800,
  blink: 5600,
} as const;

/** Staggers in ms, mirroring `--g-stagger*`. */
export const GRAPHITE_STAGGERS = { word: 0, letter: 0, row: 0 } as const;

/** Cubic-bezier control points, mirroring `--g-ease*`. */
export const GRAPHITE_EASINGS = {
  ease: [0.2, 0, 0, 1],
  out: [0.2, 0, 0, 1],
  quint: [0.2, 0, 0, 1],
  smooth: [0.2, 0, 0, 1],
  settle: [0.2, 0, 0, 1],
  soft: [0.2, 0, 0, 1],
  step: [0.2, 0, 0, 1],
  "in-out": [0.2, 0, 0, 1],
  reveal: [0.2, 0, 0, 1],
  in: [0.2, 0, 0, 1],
  glide: [0.32, 0.72, 0, 1],
  expo: [0.16, 1, 0.3, 1],
} as const satisfies Record<string, readonly [number, number, number, number]>;

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of a `#rrggbb` colour; NaN for anything else. */
export function relativeLuminance(hex: string): number {
  const match = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!match?.[1]) return Number.NaN;
  const n = Number.parseInt(match[1], 16);
  return (
    0.2126 * channel((n >> 16) & 255) + 0.7152 * channel((n >> 8) & 255) + 0.0722 * channel(n & 255)
  );
}

/** WCAG contrast ratio between two `#rrggbb` colours, from 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}
