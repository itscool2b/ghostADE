import { Logo } from "@ghost/ui/graphite";
import type { ReactNode } from "react";
import { Glyph } from "../home/Glyph";
import type { Platform } from "../platform";

/** The window's own buttons, as its system draws them. */
const CONTROLS: Record<Platform, ReactNode> = {
  Windows: (
    <svg viewBox="0 0 60 12" width="60" height="12" focusable="false" aria-hidden="true">
      <path d="M2 6h8M26 2h8v8h-8ZM50 2l8 8M58 2l-8 8" />
    </svg>
  ),
  macOS: (
    <svg viewBox="0 0 46 12" width="46" height="12" focusable="false" aria-hidden="true">
      <circle cx="6" cy="6" r="5" />
      <circle cx="23" cy="6" r="5" />
      <circle cx="40" cy="6" r="5" />
    </svg>
  ),
  Linux: (
    <svg viewBox="0 0 12 12" width="12" height="12" focusable="false" aria-hidden="true">
      <path d="m2 2 8 8M10 2l-8 8" />
    </svg>
  ),
};

/**
 * How Ghost is installed on each system, drawn on the stage over its installers: the setup at work,
 * the disk image with the ghost on its way to Applications, and the one command. Each stands
 * finished. The one the ghost comes to plays once and ends where it stood (pages.css).
 */
export function InstallArt({
  platform,
  version,
  deb,
  children,
}: {
  platform: Platform;
  version?: string;
  /** The Debian package's name, as the command has it. */
  deb: string;
  /** What is on the window's upper edge. */
  children: ReactNode;
}) {
  return (
    <div className="installer-stage" data-system={platform.toLowerCase()} aria-hidden="true">
      <div className="how">
        {children}
        <div className="how-bar">
          <span>
            {platform === "Windows" ? "Ghost Setup" : platform === "macOS" ? "Ghost" : "Terminal"}
          </span>
          {CONTROLS[platform]}
        </div>
        {platform === "Windows" ? (
          <div className="how-setup">
            <span className="how-tile">
              <Logo size={30} />
            </span>
            <span className="how-step">
              Installing Ghost
              <span className="how-progress">
                <i />
              </span>
            </span>
          </div>
        ) : platform === "macOS" ? (
          <div className="how-image">
            <span className="how-item">
              <span className="how-tile">
                <Logo size={30} />
                <span className="how-dragged">
                  <Logo size={30} />
                </span>
              </span>
              Ghost
            </span>
            <Glyph name="right" />
            <span className="how-item">
              <svg className="how-folder" viewBox="0 0 52 44" aria-hidden="true" focusable="false">
                <path d="M4 7a5 5 0 0 1 5-5h10.5a5 5 0 0 1 3.9 1.9L26 7h17a5 5 0 0 1 5 5v25a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5Z" />
                <path d="M4 15h44v22a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5Z" />
              </svg>
              Applications
            </span>
          </div>
        ) : (
          <div className="how-shell mono">
            <span className="how-typed">sudo apt install</span>
            <span className="how-typed">./{deb}</span>
            <span className="how-answer">Setting up ghost{version ? ` (${version})` : ""}</span>
          </div>
        )}
      </div>
    </div>
  );
}
