import { Ghost, PixelLoader } from "@ghost/ui/graphite";
import reel from "../film.json";
import type { PartName } from "./film-story";
import { Glyph } from "./Glyph";
import { SpriteMark } from "./Sprite";

const PROJECTS = [
  {
    name: "cadence",
    chats: [
      { title: "Show the file size", agent: "claude-code", state: "open" },
      { title: "Trim the silences", agent: "codex", state: "working" },
      { title: "Export to MP3", agent: "cursor", state: "2h" },
    ],
  },
  {
    name: "docs",
    chats: [
      { title: "Rewrite the quickstart", agent: "grok", state: "asks" },
      { title: "Find the broken links", agent: "antigravity", state: "working" },
    ],
  },
] as const;

/** The sidebar: what there is, what needs somebody, and every project's chats, each by its agent. */
function Sidebar() {
  return (
    <div className="app-side" aria-hidden="true">
      <p className="app-lights">
        <svg viewBox="0 0 52 12" aria-hidden="true" focusable="false">
          <circle cx="6" cy="6" r="6" fill="#ff5f57" />
          <circle cx="26" cy="6" r="6" fill="#febc2e" />
          <circle cx="46" cy="6" r="6" fill="#28c840" />
        </svg>
        <Glyph name="panel" />
      </p>
      <p className="app-top">
        <span className="app-new">
          <Glyph name="compose" />
          New chat
          <span className="app-keys">
            <Glyph name="command" />N
          </span>
        </span>
        <span className="app-find">
          <Glyph name="search" />
        </span>
      </p>
      <p className="app-nav">
        <Glyph name="board" />
        Dashboard
        <span className="app-asks">1</span>
      </p>
      <p className="app-nav">
        <Glyph name="flow" />
        Automations
      </p>
      <p className="app-nav">
        <Glyph name="sliders" />
        Customize
      </p>
      <p className="app-label app-needs">
        Needs you <b>1</b>
      </p>
      <p className="app-nav app-need">
        <i className="app-dot" />
        <span className="app-name">Rewrite the quickstart</span>
        <span className="app-of">docs</span>
      </p>
      <p className="app-label">
        Projects
        <Glyph name="chevron" />
      </p>
      {PROJECTS.map(({ name, chats }) => (
        <div className="app-project" key={name}>
          <p className="app-nav app-folder">
            <Glyph name="open" />
            {name}
            <Glyph name="chevron" />
          </p>
          {chats.map(({ title, agent, state }) => (
            <p className="app-chat" key={title} data-open={state === "open" ? "" : undefined}>
              {state === "open" ? <CurrentAgent /> : <SpriteMark agent={agent} size={16} />}
              <span className="app-name">{title}</span>
              {state === "asks" ? (
                <i className="app-dot" />
              ) : state === "working" ? (
                <PixelLoader size={12} tone="volt" />
              ) : (
                <span className="app-when">{state === "open" ? "now" : state}</span>
              )}
            </p>
          ))}
        </div>
      ))}
      <p className="app-foot">
        <span className="app-ghost">
          <Ghost calm look />
        </span>
        <Glyph name="bell" />
        <Glyph name="gear" />
      </p>
    </div>
  );
}

function CurrentAgent({ name = false }: { name?: boolean }) {
  return (
    <>
      <span className="agent-first">
        <SpriteMark agent="codex" size={16} />
        {name && "Codex"}
      </span>
      <span className="agent-next">
        <SpriteMark agent="claude-code" size={16} />
        {name && "Claude Code"}
      </span>
    </>
  );
}

/** The actual panes, cropped from the same lossless captures as the long tour. */
function Capture({ part, over }: { part: PartName; over?: "page" | "diff" }) {
  const [x = 0, y = 0, width = 0, height = 0] = reel.parts[part].box;
  const [left = 0, top = 0, full = 1, tall = 1] = over ? reel.parts[over].box : [];
  return (
    <img
      className={over ? "capture-layer" : "capture"}
      src={`/product/film/${part}-2.webp`}
      srcSet={reel.densities.map((d) => `/product/film/${part}-${d}.webp ${d}x`).join(", ")}
      style={
        over
          ? {
              left: `${((x - left) * 100) / full}%`,
              top: `${((y - top) * 100) / tall}%`,
              width: `${(width * 100) / full}%`,
            }
          : undefined
      }
      width={width}
      height={height}
      draggable={false}
      alt=""
    />
  );
}

function Preview() {
  return (
    <div className="app-page">
      <div className="app-browser">
        <Capture part="page" />
        <div className="app-annotation">
          <Capture part="annotating" over="page" />
          <Capture part="picked" over="page" />
          <div className="app-note">
            <p>
              <Glyph name="pick" />
              Download · Button
              <Glyph name="close" />
            </p>
            Show the size under Download, with the version.
            <p>
              <SpriteMark agent="codex" size={16} />
              Codex
              <Glyph name="chevron" />
              <span className="app-send">
                <Glyph name="up" />
              </span>
            </p>
          </div>
        </div>
        <div className="app-version">
          <Capture part="version" over="page" />
        </div>
      </div>
      <div className="app-changes">
        <Capture part="diff" />
        <Capture part="posted" over="diff" />
        <Capture part="posted-foot" over="diff" />
      </div>
    </div>
  );
}

function Plan() {
  return (
    <div className="app-plan">
      <p className="app-speaker">
        <SpriteMark agent="codex" size={18} />
        Codex
      </p>
      <p className="app-answer">
        I’ll use the file size we already fetch for the tooltip. Here’s my plan.
      </p>
      <div className="plan-sheet">
        <p>
          <Glyph name="file" />
          Implementation plan
        </p>
        <ol>
          <li>Move the file size out of the tooltip.</li>
          <li>Show the version and size below the link.</li>
          <li>Test the label with and without a file size.</li>
        </ol>
        <p className="plan-action">
          <span>Implement with</span>
          <SpriteMark agent="claude-code" size={16} />
          Claude Code
          <Glyph name="chevron" />
          <label htmlFor="walk-1" className="plan-accept">
            Accept plan
          </label>
        </p>
        <p className="plan-done">
          <Glyph name="check" />
          Plan accepted
        </p>
      </div>
      <div className="app-takeover">
        <p className="app-speaker">
          <SpriteMark agent="claude-code" size={18} />
          Claude Code
        </p>
        <p className="app-step">
          <Glyph name="file" />
          Read <span className="mono">src/Download.tsx</span>
        </p>
      </div>
    </div>
  );
}

function Result() {
  return (
    <div className="app-result">
      <p className="app-speaker">
        <SpriteMark agent="claude-code" size={18} />
        Claude Code
      </p>
      <p className="app-step">
        <Glyph name="pencil" />
        Edited <span className="mono">src/Download.tsx</span>
      </p>
      <p className="app-step">
        <Glyph name="terminal" />
        Ran <span className="mono">pnpm test download</span>
        <span className="app-step-meta" data-tone="good">
          7 passed
        </span>
      </p>
      <div className="app-tests">
        <Capture part="tests-ended" />
      </div>
      <div className="app-review">
        <p className="app-answer">
          The version and file size now appear under Download. All seven tests pass.
        </p>
        <p className="app-changed">
          <Glyph name="changes" />
          Changed 2 files<span data-tone="good">+6</span>
          <span data-tone="bad">−3</span>
        </p>
        <p className="app-asked">Round it to whole megabytes.</p>
      </div>
    </div>
  );
}

/** The stable shell gives each step the same sidebar, chat and composer. The radio labels
 * describe the work for readers who cannot see the illustration. */
export function AppWindow() {
  return (
    <div className="ui app" aria-hidden="true">
      <Sidebar />
      <div className="app-pane">
        <p className="app-title">
          <span className="app-name">Show the file size</span>
          <span className="app-where">cadence</span>
          <span className="app-acts">
            <span>
              <Glyph name="globe" />
            </span>
            <span>
              <Glyph name="terminal" />
            </span>
            <span>
              <Glyph name="changes" />
            </span>
          </span>
        </p>
        <div className="app-turn">
          <p className="app-asked">
            <span className="app-target">
              <Glyph name="pick" />
              Download · Button
            </span>
            Show the size under Download, with the version.
          </p>
          <Plan />
          <Result />
        </div>
        <div className="app-box">
          <p className="app-field app-hint">
            Message <span className="agent-first">Codex</span>
            <span className="agent-next">Claude Code</span>
          </p>
          <p className="app-tools">
            <Glyph name="plus" />
            <Glyph name="shield" />
            <span className="app-tools-text">Ask for approval</span>
            <span className="app-agent">
              <CurrentAgent name />
              <Glyph name="chevron" />
            </span>
            <span className="app-send" data-idle="">
              <Glyph name="up" />
            </span>
          </p>
        </div>
      </div>
      <Preview />
    </div>
  );
}
