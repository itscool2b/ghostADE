import { AGENT_BRANDS, type AgentBrandId } from "@ghost/ui";
import { ForSystem, type Platform } from "../platform";
import { Glyph } from "./Glyph";
import { HeroGhost } from "./HeroGhost";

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

const LOGOS = ["claude-code", "codex", "cursor", "grok", "opencode", "antigravity"] as const;

function AgentLink({ id }: { id: AgentBrandId }) {
  return (
    // biome-ignore lint/a11y/useValidAnchor: The link navigates to the agent picker even before hydration.
    <a
      href="#agents"
      className="hero-agent"
      data-brand={id}
      onClick={(event) => {
        if (!event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
          document.getElementById(`pick-${id}`)?.click();
        }
      }}
    >
      <svg aria-hidden="true" width="30" height="30">
        <use href={`#agent-logo-${id}`} />
      </svg>
      {AGENT_BRANDS[id].name}
    </a>
  );
}

export function Hero() {
  return (
    <section className="hero wrap" id="top" aria-labelledby="hero-title">
      <a className="hero-news" href="/changelog">
        <span>What’s new in Ghost ADE</span>
        <span className="btn btn-quiet btn-sm">
          Read the changelog <Glyph name="right" />
        </span>
      </a>
      <div className="hero-center">
        <div className="hero-copy">
          <h1 id="hero-title" className="hero-title">
            Agentic
            <br /> development
          </h1>
          <div className="hero-actions">
            <DownloadAction />
            <a className="btn btn-lg btn-quiet" href="/features#tour">
              Take the tour
            </a>
          </div>
        </div>
        <HeroGhost />
        <p className="hero-lines">
          <span>Run nine coding agents</span> <span>Switch agents mid-chat</span>{" "}
          <span>Review changes together</span>
        </p>
      </div>
      <div className="hero-brands">
        {LOGOS.map((id) => (
          <AgentLink key={id} id={id} />
        ))}
      </div>
    </section>
  );
}
