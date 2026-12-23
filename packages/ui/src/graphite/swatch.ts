import type { CSSProperties } from "react";
import { THEMES, type ThemeId, themeTokens } from "./themes";
import { GRAPHITE_THEMES } from "./tokens";

/**
 * A theme's own colours for a drawing of the window, whatever theme the page itself wears: Settings'
 * pictures, setup's, and the website's.
 */

/** Every colour a theme paints with in one appearance: its tokens laid over the base palette's. */
export function themeColors(
  id: ThemeId,
  appearance: "dark" | "light",
): Readonly<Record<string, string>> {
  const theme = THEMES.find((candidate) => candidate.id === id);
  const base: Readonly<Record<string, string>> = GRAPHITE_THEMES[appearance];
  return theme ? { ...base, ...themeTokens(theme[appearance], appearance) } : base;
}

/** The same as the drawings' `--swatch-*` properties. */
export function swatch(id: ThemeId, appearance: "dark" | "light"): CSSProperties {
  const tokens = themeColors(id, appearance);
  const dark = appearance === "dark";
  const value = (name: string, fallback = "") => tokens[name] ?? fallback;
  const wash = (name: string, share: number, over = "transparent") =>
    `color-mix(in srgb, ${value(name)} ${share}%, ${over})`;
  // The base palette's pane is its page and what it raises is its overlay (tokens.css).
  const pane = value("glass-layer", value("bg"));
  const style: Record<string, string> = {
    "--swatch-window": value("window"),
    "--swatch-bg": value("bg"),
    "--swatch-pane": pane,
    "--swatch-raised": value("glass-pop", value("overlay")),
    "--swatch-card": value("surface-2"),
    "--swatch-fg": value("fg-1"),
    "--swatch-soft": value("fg-2"),
    "--swatch-muted": value("fg-3"),
    // The pill that acts, and the theme's mark as a fill, a line and the wash of what is chosen.
    "--swatch-button": value("primary"),
    "--swatch-on-button": value("on-light"),
    "--swatch-accent": value("accent"),
    "--swatch-on-accent": value("on-accent"),
    "--swatch-mark": value("accent-line"),
    "--swatch-chosen": value("chosen", wash("accent-line", dark ? 13 : 14)),
    // The message someone sent (--ui-paper).
    "--swatch-paper": wash("accent-line", dark ? 15 : 11, pane),
    "--swatch-selection": value("selection"),
    "--swatch-code-bg": value("code-bg"),
    "--swatch-code-fg": value("code-fg"),
    "--swatch-keyword": value("code-keyword"),
    "--swatch-string": value("code-string"),
    "--swatch-number": value("code-number"),
    "--swatch-function": value("code-function"),
    "--swatch-type": value("code-type", value("code-keyword")),
    "--swatch-comment": value("code-dim"),
    "--swatch-green": value("green"),
    "--swatch-red": value("red"),
    "--swatch-warning": value("warning"),
    "--swatch-terminal": value("terminal-bg"),
    // A diff's lines as the app tints them, so a drawing's code keeps its contrast too. The base
    // palette's mirror has no diff tokens: its lines are green and red at tokens.css's strengths.
    "--swatch-diff-add": value("diff-add-line", wash("green", dark ? 10 : 8)),
    "--swatch-diff-del": value("diff-del-line", wash("red", dark ? 10 : 8)),
  };
  // The terminal's eight colours, as a strip of them shows.
  for (const [index, name] of ["red", "green", "yellow", "blue", "magenta", "cyan"].entries())
    style[`--swatch-ansi-${index}`] = value(`ansi-${name}`);
  return style as CSSProperties;
}
