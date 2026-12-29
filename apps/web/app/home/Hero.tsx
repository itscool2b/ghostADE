import type { GhostHandle } from "@ghost/ui/graphite";
import { useEffect, useRef } from "react";
import { useLocation } from "react-router";
import { useReducedMotion } from "../motion";
import { ForSystem, type Platform } from "../platform";
import { AppWindow } from "./AppWindow";
import { Glyph } from "./Glyph";
import { HeroGhost } from "./HeroGhost";
import { SpriteMark } from "./Sprite";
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

const STEPS = [
  {
    title: "Annotate",
    icon: "pick",
    text: "Point to a button in the browser and tell Codex what to change.",
  },
  {
    title: "Hand off",
    icon: "flow",
    text: "Approve the plan and give it to Claude Code in the same chat.",
  },
  {
    title: "Test",
    icon: "terminal",
    text: "Follow the test run and see the updated page beside the chat.",
  },
  {
    title: "Review",
    icon: "changes",
    text: "Comment on a line of code and send it back for another pass.",
  },
] as const;

/**
 * The browser owns scrolling and the native radios own selection, including before hydration.
 * A click or arrow key holds until the reader scrolls into a different step.
 */
function Walkthrough() {
  const track = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const ghost = useRef<GhostHandle>(null);
  const { hash } = useLocation();
  const reduced = useReducedMotion();

  useEffect(() => {
    const root = track.current;
    const frame = stage.current;
    if (!root || !frame) return;
    const picks = root.querySelectorAll<HTMLInputElement>('input[name="walk"]');
    const choose = (index: number) => {
      const input = picks[index];
      if (input) input.checked = true;
    };
    let last = -1;
    let previous = -1;
    let tick = 0;
    const sync = () => {
      tick = 0;
      const distance = root.offsetHeight - frame.offsetHeight;
      if (distance <= 0) {
        previous = -1;
        return;
      }
      const from =
        Number.parseFloat(getComputedStyle(frame).top) - root.getBoundingClientRect().top;
      const progress = Math.max(0, Math.min(1, from / distance));
      if (progress === previous) return;
      previous = progress;
      const index = Math.round(progress * (STEPS.length - 1));
      if (index !== last) {
        choose(index);
        last = index;
      }
      root.style.setProperty("--walk", String(progress));
    };
    const scroll = () => {
      if (!tick) tick = requestAnimationFrame(sync);
    };
    if (!reduced) sync();
    if (hash === "#handoff" || hash === "#switching") choose(1);
    if (reduced) return;
    window.addEventListener("scroll", scroll, { passive: true });
    window.addEventListener("resize", scroll);
    return () => {
      cancelAnimationFrame(tick);
      window.removeEventListener("scroll", scroll);
      window.removeEventListener("resize", scroll);
    };
  }, [hash, reduced]);

  return (
    <div className="walk" ref={track}>
      <div id="handoff" className="walk-anchor">
        <span id="switching" />
      </div>
      <div className="hero-stage wrap" ref={stage}>
        <HeroGhost ghost={ghost} stage={stage} />
        <div className="hero-window">
          <AppWindow />
          <div className="walk-steps" role="radiogroup" aria-label="Follow a change in Ghost">
            {STEPS.map(({ title, icon, text }, index) => (
              <label className="walk-step" key={title}>
                <input
                  type="radio"
                  className="sr-only"
                  id={`walk-${index}`}
                  name="walk"
                  value={index}
                  defaultChecked={index === 0}
                />
                <span className="walk-label">
                  <Glyph name={icon} />
                  {title}
                </span>
                <span className="walk-description">{text}</span>
              </label>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

export function Hero() {
  return (
    <section className="hero" id="top" aria-labelledby="hero-title">
      <div className="wrap hero-copy">
        <h1 id="hero-title" className="hero-title">
          <span className="hero-line">
            <Words text="Your coding agents," />
          </span>{" "}
          <span className="hero-line">
            <Words text="in one window." from={3} />
          </span>
        </h1>
        <div className="hero-intro">
          <p>
            Plan with{" "}
            <span className="hero-brand">
              <SpriteMark agent="codex" size={18} />
              Codex
            </span>
            , build with{" "}
            <span className="hero-brand">
              <SpriteMark agent="claude-code" size={18} />
              Claude Code
            </span>{" "}
            and review the changes in the same chat.
          </p>
          <div className="hero-actions">
            <DownloadAction />
            <a className="btn btn-lg btn-quiet" href="/features#tour">
              <Glyph name="play" />
              Take the tour
            </a>
          </div>
        </div>
      </div>
      <Walkthrough />
    </section>
  );
}
