import type { GhostHandle } from "@ghost/ui/graphite";
import { useCallback, useRef } from "react";
import { ForSystem, type Platform } from "../platform";
import { AppWindow } from "./AppWindow";
import { HeroGhost } from "./HeroGhost";
import { Subscriptions } from "./Subscriptions";
import { Words } from "./Words";

/** A plain glyph for the visitor's system, drawn on the pill beside its name. Decorative. */
export function SystemGlyph({ platform }: { platform: Platform }) {
  return (
    <svg
      className="os-glyph"
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill={platform === "Windows" ? "currentColor" : "none"}
      stroke={platform === "Windows" ? "none" : "currentColor"}
      strokeWidth="1.3"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {platform === "Windows" ? (
        <path d="M1.5 2.5h5.75v5.25H1.5zM8.75 2.5h5.75v5.25H8.75zM1.5 9.25h5.75v5.25H1.5zM8.75 9.25h5.75v5.25H8.75z" />
      ) : platform === "macOS" ? (
        <>
          <rect x="2.5" y="3" width="11" height="7.5" rx="1.25" />
          <path d="M1 13h14" />
        </>
      ) : (
        <>
          <rect x="1.75" y="2.5" width="12.5" height="11" rx="1.75" />
          <path d="m4.75 6.25 2 1.75-2 1.75M8.5 10h3" />
        </>
      )}
    </svg>
  );
}

/**
 * The one filled button of a view: Ghost for the visitor's own system, once that is known. It is not
 * dragged as a link is: Firefox keeps a link pressed in after a drag, until the next click.
 */
export function DownloadAction() {
  return (
    <a className="btn btn-primary btn-lg" href="/download" draggable={false}>
      <ForSystem>
        {(platform) => (
          <>
            {platform && <SystemGlyph platform={platform} />}
            {platform ? `Download for ${platform}` : "Download Ghost"}
          </>
        )}
      </ForSystem>
    </a>
  );
}

/** How long the ghost keeps its eyes on a plan that has just rolled in, in seconds. */
const GLANCE = 1.4;

/**
 * The opening, laid out as Aside's: the statement in one line, one line under it, one button, and the
 * app at work, rising out of a band of the ghost's own blue. The ghost comes and goes out of that.
 */
export function Hero() {
  const ghost = useRef<GhostHandle>(null);
  const stage = useRef<HTMLDivElement>(null);
  const glance = useCallback((line: Element) => ghost.current?.watch(line, GLANCE), []);
  return (
    <section className="hero" id="top" aria-labelledby="hero-title">
      <div className="wrap hero-copy">
        <h1 id="hero-title" className="hero-title">
          <span className="hero-line">
            <Words text="Many agents." />
          </span>{" "}
          <span className="hero-line">
            <Words text="One window." from={2} />
          </span>
        </h1>
        <Subscriptions onRoll={glance} />
        <div className="hero-actions">
          <DownloadAction />
        </div>
      </div>
      <div className="hero-stage" ref={stage}>
        <HeroGhost ghost={ghost} stage={stage} />
        <div className="wrap hero-window">
          <AppWindow />
        </div>
      </div>
    </section>
  );
}
