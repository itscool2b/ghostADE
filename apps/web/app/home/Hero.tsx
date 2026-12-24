import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { type CSSProperties, useCallback, useRef } from "react";
import { type Platform, usePlatform } from "../platform";
import { SectionLink } from "../ui";
import { AppWindow } from "./AppWindow";
import { announcement } from "./Shipped";
import { Sky } from "./Sky";
import { Subscriptions } from "./Subscriptions";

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

/** The one filled button of a view: Ghost for the visitor's own system, once that is known. */
export function DownloadAction() {
  const platform = usePlatform();
  return (
    <a className="btn btn-primary btn-lg" href="/download">
      {platform && <SystemGlyph platform={platform} />}
      {platform ? `Download for ${platform}` : "Download Ghost"}
    </a>
  );
}

/** How long the ghost keeps its eyes on a plan that has just rolled in, in seconds. */
const GLANCE = 1.4;

const at = (place: number) => ({ "--w": place }) as CSSProperties;

/**
 * The opening: a painted sky, the statement with the ghost set between its words, one button, and
 * the app at work in front of it all, standing in a bank of cloud that goes down into the page.
 */
export function Hero() {
  const ghost = useRef<GhostHandle>(null);
  const glance = useCallback((line: Element) => ghost.current?.watch(line, GLANCE), []);
  return (
    <section className="hero" id="top" aria-labelledby="hero-title" data-zone="">
      <Sky name="sky" />
      <div className="wrap hero-copy">
        <h1 id="hero-title" className="hero-title">
          <span className="word-in" style={at(0)}>
            Many
          </span>{" "}
          <span className="word-in" style={at(1)}>
            agents.
          </span>
          <br />{" "}
          <span className="hero-left">
            <span className="word-in" style={at(3)}>
              One
            </span>
          </span>
          <span className="hero-ghost">
            <span>
              <Ghost ref={ghost} look />
            </span>
          </span>{" "}
          <span className="hero-right">
            <span className="word-in" style={at(4)}>
              window.
            </span>
          </span>
        </h1>
        <Subscriptions onRoll={glance} />
        <div className="hero-actions">
          <DownloadAction />
        </div>
        <SectionLink className="announcement" href="#shipped">
          {announcement} <span aria-hidden="true">›</span>
        </SectionLink>
      </div>
      <div className="wrap hero-window">
        <AppWindow />
      </div>
      <picture className="hero-cloud" aria-hidden="true">
        <source media="(max-width: 767px)" srcSet="/art/cloud-small.webp" width={1200} height={230} />
        <img src="/art/cloud.webp" width={2400} height={460} alt="" decoding="async" />
      </picture>
    </section>
  );
}
