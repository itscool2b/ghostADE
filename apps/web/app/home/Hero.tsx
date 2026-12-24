import { type CSSProperties, Fragment } from "react";
import { type Platform, usePlatform } from "../platform";
import { SectionLink } from "../ui";
import { AppWindow } from "./AppWindow";
import { announcement } from "./Shipped";
import { Subscriptions } from "./Subscriptions";
import { Perch, watch } from "./Thread";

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

const glance = (line: Element) => watch(line, GLANCE);
const at = (place: number) => ({ "--w": place }) as CSSProperties;

/** The words of a half of the statement, which come into focus one after another. */
const words = (text: string, from: number) =>
  text.split(" ").map((word, index) => (
    <Fragment key={word}>
      {index > 0 && " "}
      <span className="word-in" style={at(from + index)}>
        {word}
      </span>
    </Fragment>
  ));

/**
 * The opening: white, and the statement in one line as wide as the page. The ghost comes down
 * between its halves and parts them. Then one button, and the app at work.
 */
export function Hero() {
  return (
    <section className="hero" id="top" aria-labelledby="hero-title" data-zone="">
      <div className="wrap hero-copy">
        <h1 id="hero-title" className="hero-title">
          <span className="hero-half">{words("Many agents.", 0)}</span>{" "}
          <Perch className="hero-ghost" />
          <span className="hero-half">{words("One window.", 2)}</span>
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
    </section>
  );
}
