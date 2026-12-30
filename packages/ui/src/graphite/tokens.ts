/**
 * The Graphite values code needs as numbers or hex strings: build steps rasterise brand images from
 * them (the website social card), and contrast is checked in tests. tokens.css is the source of
 * truth for styling; tokens.test.ts fails if the two drift.
 */

/** Solid colours, as lowercase `#rrggbb`, named after their `--g-*` custom property. */
export const GRAPHITE_COLORS = {
  bg: "#101010",
  "surface-1": "#141414",
  "surface-2": "#1a1a1a",
  "surface-3": "#212121",
  "surface-4": "#2a2a2a",
  line: "#222222",
  "line-strong": "#747474",
  "fg-1": "#f3f3f3",
  "fg-2": "#b0b0b0",
  "fg-3": "#969696",
  "fg-4": "#636363",
  "on-light": "#0d0d0d",
  primary: "#f3f3f3",
  "primary-hover": "#dfdfdf",
  "primary-active": "#cbcbcb",
  accent: "#90d5fd",
  "accent-hover": "#a6ddfd",
  "accent-active": "#79c6f5",
  "on-accent": "#0d0d0d",
  "accent-line": "#90d5fd",
  volt: "#90d5fd",
  green: "#5fd598",
  red: "#fd7772",
  "red-hover": "#fe938e",
  "green-line": "#5fd598",
  "red-line": "#fd7772",
  "warning-line": "#e7cc76",
  "diff-hunk": "#0c0c0c",
  selection: "#203a5a",
  focus: "#90d5fd",
  "code-fg": "#d6d6d6",
  "code-dim": "#8f8f8f",
  "code-keyword": "#90d5fd",
  "code-string": "#8fdcb9",
  "code-number": "#c8aaf2",
  "code-function": "#f3f3f3",
  "code-type": "#90d5fd",
  "code-builtin": "#90d5fd",
  "code-attr": "#f3f3f3",
  "ansi-black": "#515151",
  "ansi-red": "#fd7772",
  "ansi-green": "#5fd598",
  "ansi-yellow": "#e7cc76",
  "ansi-blue": "#80b3fd",
  "ansi-magenta": "#d2a0f1",
  "ansi-cyan": "#6ed4d7",
  "ansi-white": "#d6d6d6",
  "ansi-bright-black": "#8f8f8f",
  "ansi-bright-red": "#fe9b96",
  "ansi-bright-green": "#89e5b1",
  "ansi-bright-yellow": "#f4dd94",
  "ansi-bright-blue": "#a0c6ff",
  "ansi-bright-magenta": "#dfb9f8",
  "ansi-bright-cyan": "#98e4e6",
  "ansi-bright-white": "#f3f3f3",
  "project-slate": "#8a98a6",
  "project-sand": "#a59e92",
  "project-sage": "#8c9c88",
  "project-clay": "#a88e80",
  hover: "#212121",
  outline: "#747474",
  overlay: "#1a1a1a",
  warning: "#e7cc76",
  "on-danger": "#0d0d0d",
  "code-bg": "#171717",
  "terminal-bg": "#101010",
  "terminal-fg": "#d6d6d6",
  "terminal-cursor": "#90d5fd",
  "terminal-cursor-text": "#101010",
  "terminal-selection": "#203a5a",
  window: "#090909",
} as const;

/** Light counterpart, with the same semantic keys. */
export const GRAPHITE_LIGHT_COLORS = {
  bg: "#ffffff",
  "surface-1": "#ffffff",
  "surface-2": "#fafafa",
  "surface-3": "#f5f5f5",
  "surface-4": "#ededed",
  line: "#ededed",
  "line-strong": "#8a8a8a",
  "fg-1": "#0d0d0d",
  "fg-2": "#454545",
  "fg-3": "#666666",
  "fg-4": "#a3a3a3",
  "on-light": "#ffffff",
  primary: "#0d0d0d",
  "primary-hover": "#2b2b2b",
  "primary-active": "#000000",
  accent: "#90d5fd",
  "accent-hover": "#7ecafa",
  "accent-active": "#6cbdf3",
  "on-accent": "#0d0d0d",
  "accent-line": "#146ef5",
  volt: "#0f5bd6",
  green: "#0f6b3a",
  red: "#b3231f",
  "red-hover": "#961a17",
  "green-line": "#0f9548",
  "red-line": "#e0322c",
  "warning-line": "#c26a00",
  "diff-hunk": "#fafafa",
  selection: "#c2e8fe",
  focus: "#146ef5",
  "code-fg": "#242424",
  "code-dim": "#696969",
  "code-keyword": "#1a5fb8",
  "code-string": "#0d6b50",
  "code-number": "#6f3bab",
  "code-function": "#0d0d0d",
  "code-type": "#1a5fb8",
  "code-builtin": "#1a5fb8",
  "code-attr": "#0d0d0d",
  "ansi-black": "#222222",
  "ansi-red": "#b3231f",
  "ansi-green": "#0f6b3a",
  "ansi-yellow": "#7a5200",
  "ansi-blue": "#1a5fb8",
  "ansi-magenta": "#763ba7",
  "ansi-cyan": "#00677a",
  "ansi-white": "#5e5e5e",
  "ansi-bright-black": "#666666",
  "ansi-bright-red": "#901e1c",
  "ansi-bright-green": "#0d532a",
  "ansi-bright-yellow": "#6b4300",
  "ansi-bright-blue": "#164c96",
  "ansi-bright-magenta": "#622f8c",
  "ansi-bright-cyan": "#005461",
  "ansi-bright-white": "#0d0d0d",
  "project-slate": "#8a98a6",
  "project-sand": "#a59e92",
  "project-sage": "#8c9c88",
  "project-clay": "#a88e80",
  hover: "#f5f5f5",
  outline: "#8a8a8a",
  overlay: "#ffffff",
  warning: "#8a4a00",
  "on-danger": "#ffffff",
  "code-bg": "#f9f9f9",
  "terminal-bg": "#ffffff",
  "terminal-fg": "#242424",
  "terminal-cursor": "#146ef5",
  "terminal-cursor-text": "#ffffff",
  "terminal-selection": "#c2e8fe",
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
