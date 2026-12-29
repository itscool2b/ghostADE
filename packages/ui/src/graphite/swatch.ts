import type { CSSProperties } from "react";
import { GRAPHITE_THEMES } from "./tokens";

/**
 * Ghost Light's or Ghost Dark's colours for a drawing of the window, whichever of the two the page
 * itself wears: Settings' pictures, setup's, the tour's, and the website's. They are the drawings'
 * `--swatch-*` properties.
 */
export function swatch(appearance: "dark" | "light"): CSSProperties {
  const colors = GRAPHITE_THEMES[appearance];
  const dark = appearance === "dark";
  const wash = (color: string, share: number, over = "transparent") =>
    `color-mix(in srgb, ${color} ${share}%, ${over})`;
  const style: Record<string, string> = {
    "--swatch-window": colors.window,
    "--swatch-bg": colors.bg,
    "--swatch-pane": colors.bg,
    "--swatch-raised": colors.overlay,
    "--swatch-card": colors["surface-2"],
    "--swatch-fg": colors["fg-1"],
    "--swatch-soft": colors["fg-2"],
    "--swatch-muted": colors["fg-3"],
    // The pill that acts, the ghost's blue as a fill and as a line, and the grey of what is chosen.
    "--swatch-button": colors.primary,
    "--swatch-on-button": colors["on-light"],
    "--swatch-accent": colors.accent,
    "--swatch-on-accent": colors["on-accent"],
    "--swatch-mark": colors["accent-line"],
    "--swatch-chosen": wash(colors["fg-1"], dark ? 9 : 6),
    // The message someone sent (--ui-paper).
    "--swatch-paper": wash(colors["fg-1"], dark ? 6.5 : 4.5, colors.bg),
    "--swatch-code-bg": colors["code-bg"],
    "--swatch-code-fg": colors["code-fg"],
    "--swatch-keyword": colors["code-keyword"],
    "--swatch-string": colors["code-string"],
    "--swatch-number": colors["code-number"],
    "--swatch-green": colors.green,
    "--swatch-red": colors.red,
    // A diff's lines at tokens.css's strengths.
    "--swatch-diff-add": wash(colors.green, dark ? 10 : 8),
    "--swatch-diff-del": wash(colors.red, dark ? 10 : 8),
  };
  return style as CSSProperties;
}
