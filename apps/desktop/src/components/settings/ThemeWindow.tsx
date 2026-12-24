import { swatch } from "@ghost/ui/graphite";
import type { ReactNode } from "react";
import type { ThemePreference } from "../../bindings";
import "./theme-window.css";

/**
 * A small drawing of the window in a theme: the window under a sidebar with three rows (the first
 * chosen), the pane with a sent message, two lines of an answer and its code, and the message box
 * with the caret and the send button in the theme's mark. Every length is a share of the drawing, so
 * it draws the same at any width. Decorative: the choice's name says what it shows. An agent's theme
 * draws its agent's mark at the sidebar's head.
 */
export function ThemeWindow({
  id,
  appearance,
  className,
  mark,
}: {
  readonly id: ThemePreference;
  readonly appearance: "dark" | "light";
  readonly className?: string;
  readonly mark?: ReactNode;
}) {
  return (
    <span
      className={className ? `theme-window ${className}` : "theme-window"}
      style={swatch(id, appearance)}
      data-appearance={appearance}
      aria-hidden="true"
    >
      <span className="theme-window-side">
        {mark ? <span className="theme-window-mark settings-theme-mark">{mark}</span> : null}
        <span className="theme-window-row" data-on="" />
        <span className="theme-window-row" />
        <span className="theme-window-row" data-short="" />
      </span>
      <span className="theme-window-pane">
        <span className="theme-window-sent" />
        <span className="theme-window-line" />
        <span className="theme-window-line" data-short="" />
        <span className="theme-window-code">
          <span data-part="keyword" />
          <span data-part="string" />
          <span data-part="number" />
        </span>
        <span className="theme-window-box">
          <span className="theme-window-caret" />
          <span className="theme-window-send" />
        </span>
      </span>
    </span>
  );
}
