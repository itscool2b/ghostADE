import {
  LOCKUP,
  LOGO_INK_PATH,
  LOGO_SMALL_MAX,
  LOGO_VIEWBOX,
  logoParts,
  WORDMARK_PATH,
  WORDMARK_WIDTH,
} from "./logoPaths";

export interface LogoProps {
  /** Width of the logo in px; its height follows from the logo's shape. Default 20. */
  readonly size?: number;
  /**
   * `ghost` is its own light blue in its navy cap, in light and in dark. `ink` is the drawing for one
   * colour, in that of the text around it.
   */
  readonly tone?: "ghost" | "ink";
  readonly className?: string;
  /** Accessible name; without one the logo is decorative. */
  readonly label?: string;
}

/**
 * The Ghost logo in its own colours (`--g-ghost` and those after it), a little wider than tall, so
 * `size` is its width. At `LOGO_SMALL_MAX` px and below it draws the small variant, whose eyes stand
 * further apart and stay two at that size. `Ghost` is the same drawing alive.
 */
export function Logo({ size = 20, tone = "ghost", className, label }: LogoProps) {
  const box = Number.isFinite(size) ? Math.max(8, Math.min(1024, Math.round(size))) : 20;
  const [width, height] = LOGO_VIEWBOX;
  return (
    <svg
      className={className ? `g-logo ${className}` : "g-logo"}
      data-tone={tone === "ink" ? tone : undefined}
      width={box}
      height={Math.round((box * height) / width)}
      viewBox={`0 0 ${width} ${height}`}
      fill="currentColor"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      {tone === "ink" ? (
        <path d={LOGO_INK_PATH} />
      ) : (
        logoParts(box <= LOGO_SMALL_MAX).map(([part, d]) => (
          <path key={part} className={`g-ghost-${part}`} d={d} />
        ))
      )}
    </svg>
  );
}

export interface WordmarkProps {
  /**
   * Font size of "Ghost ADE" in px. Default 16 with the ghost; the words alone are as large as the
   * text around them.
   */
  readonly size?: number;
  /** Show the ghost with the words. Default true. */
  readonly mark?: boolean;
  /** The ghost over the words instead of before them. */
  readonly stacked?: boolean;
  readonly className?: string;
}

/**
 * "Ghost ADE" as the owner's sheet letters it, with the ghost before the words or over them, in the
 * sheet's proportions (`LOCKUP`). The lettering is an outline, in the colour of the text around it,
 * over the same words as real text, so a wordmark inside a link names the link.
 */
export function Wordmark({ size, mark = true, stacked = false, className }: WordmarkProps) {
  const fontSize = Math.max(10, Math.min(320, Number.isFinite(size) ? Number(size) : 16));
  const { ghost } = stacked ? LOCKUP.over : LOCKUP.before;
  return (
    <span
      className={className ? `g-wordmark ${className}` : "g-wordmark"}
      data-stacked={stacked || undefined}
      style={mark || size !== undefined ? { fontSize: `${fontSize}px` } : undefined}
    >
      {mark ? <Logo size={Math.round(fontSize * ghost)} /> : null}
      <span className="g-wordmark-text">
        <svg viewBox={`0 -855 ${WORDMARK_WIDTH} 1000`} aria-hidden="true" focusable="false">
          <path d={WORDMARK_PATH} />
        </svg>
        <span>Ghost ADE</span>
      </span>
    </span>
  );
}
