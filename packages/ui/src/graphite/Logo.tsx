import { LOGO_PATH, LOGO_SMALL_MAX, LOGO_SMALL_PATH, LOGO_VIEWBOX } from "./logoPaths";

export interface LogoProps {
  /** Width of the logo in px; its height follows from the logo's shape. Default 20. */
  readonly size?: number;
  /** `ghost` is its own light blue, in every theme. `ink` takes the colour of the text around it. */
  readonly tone?: "ghost" | "ink";
  readonly className?: string;
  /** Accessible name; without one the logo is decorative. */
  readonly label?: string;
}

/**
 * The Ghost logo in its own light blue (`--g-ghost`), a little wider than tall, so `size` is its
 * width. At `LOGO_SMALL_MAX` px and below it draws the small variant, whose wider eyes stay open at
 * that size. `Ghost` is the same shape alive.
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
      <path fillRule="evenodd" d={box <= LOGO_SMALL_MAX ? LOGO_SMALL_PATH : LOGO_PATH} />
    </svg>
  );
}

export interface WordmarkProps {
  /** Font size of "Ghost ADE" in px. Default 16. */
  readonly size?: number;
  /** Show the ghost with the words. Default true. */
  readonly mark?: boolean;
  /** The ghost over the words instead of before them. */
  readonly stacked?: boolean;
  readonly className?: string;
}

/**
 * "Ghost ADE" in Geist 600 with tight tracking, with the ghost, in the proportions of the owner's
 * sheet: before the words it is 1.9 times as wide as the type is tall, over them 2.9 times. The
 * words are real text, so a wordmark inside a link names the link.
 */
export function Wordmark({ size = 16, mark = true, stacked = false, className }: WordmarkProps) {
  const fontSize = Number.isFinite(size) ? Math.max(10, Math.min(320, size)) : 16;
  return (
    <span
      className={className ? `g-wordmark ${className}` : "g-wordmark"}
      data-stacked={stacked || undefined}
      style={{ fontSize: `${fontSize}px` }}
    >
      {mark ? <Logo size={Math.round(fontSize * (stacked ? 2.9 : 1.9))} /> : null}
      <span className="g-wordmark-text">Ghost ADE</span>
    </span>
  );
}
