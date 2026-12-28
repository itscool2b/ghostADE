import { Ghost, PixelLoader } from "@ghost/ui/graphite";
import { type CSSProperties, useEffect, useRef } from "react";
import { useBeats } from "../motion";
import { Glyph, type GlyphName } from "./Glyph";
import { Shop } from "./Shop";
import { SpriteMark } from "./Sprite";
import { part, Replay, Typed } from "./scene";
import { cheer } from "./Thread";

const ASKED = "The total is a cent off. Find out why and fix it.";
const ANSWER =
  "Fixed. Tax was rounded on every line, so the cents drifted. Now it is rounded once, on the sum.";

/**
 * What each beat brings: typed, sent, then a step at a time, the page put right, the tests passing,
 * the answer, and what it came to.
 */
const TIMES = [2100, 700, 800, 1300, 1100, 1400, 1000, 2300, 900];
const [SENT, READ, FAILED, EDITED, SHOWN, PASSED, ANSWERED, CHANGED, DONE] = [
  1, 2, 3, 4, 5, 6, 7, 8, 9,
];

const PROJECTS = [
  {
    name: "storefront",
    chats: [
      { title: "Fix the checkout total", agent: "claude-code", state: "open" },
      { title: "Faster product search", agent: "codex", state: "working" },
      { title: "Upgrade to Node 24", agent: "cursor", state: "2h" },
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

const DIFF = [
  ["", "11", "const", " lines = cart.lines;"],
  ["del", "12", "return", " sum(lines.map(addTax));"],
  ["add", "12", "return", " addTax(sum(lines));"],
  ["", "13", "", "}"],
] as const;

/** One thing the agent did: what, to what, and what came of it. */
function Step({
  icon,
  did,
  children,
  here,
  meta,
}: {
  icon: GlyphName;
  did: string;
  children: string;
  here: boolean;
  meta?: { text: string; tone: "bad" | "good" };
}) {
  return (
    <p className="app-step" {...part(here)}>
      <Glyph name={icon} />
      {did} <span className="mono">{children}</span>
      {meta && (
        <span className="app-step-meta" data-tone={meta.tone}>
          {meta.text}
        </span>
      )}
    </p>
  );
}

/** The sidebar: what there is, what needs somebody, and every project's chats, each by its agent. */
function Sidebar({ working }: { working: boolean }) {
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
              <SpriteMark agent={agent} size={16} />
              <span className="app-name">{title}</span>
              {state === "asks" ? (
                <i className="app-dot" />
              ) : state === "working" || (state === "open" && working) ? (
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

/**
 * Ghost, drawn on the page in its own light colours, doing one task: it is asked, looks, runs the
 * test, changes a line, which puts the page beside the chat right, runs it again and answers. It
 * plays once when it comes into view and rests at its end, which is what the printed page holds. A
 * picture for the eye: what it shows is said once for everyone else.
 */
export function AppWindow() {
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLDivElement>(null);
  const { beat, started, done, replay, from } = useBeats(box, TIMES, { share: 0.3 });
  const working = beat >= SENT && beat < DONE;
  // Where the message box is still under the window's edge nobody sees it typed: the chat would only
  // stand empty, so it begins with the question sent.
  // biome-ignore lint/correctness/useExhaustiveDependencies: asked once, as the film begins.
  useEffect(() => {
    if (!started || beat !== 0 || !field.current) return;
    if (field.current.getBoundingClientRect().bottom > window.innerHeight) from(SENT);
  }, [started, beat]);
  // The ghost over the window is glad of it, if it is there to see.
  useEffect(() => {
    if (started && beat === PASSED) cheer();
  }, [started, beat]);
  return (
    <div className="app-stage">
      <div
        className="ui app"
        ref={box}
        role="img"
        aria-label="Ghost on a computer. In the sidebar, two projects with five chats, each with an agent of its own: two are at work and one needs an answer. In the open chat Claude Code was told that a checkout's total is a cent off. It read a file, ran the tests, changed one line, ran them again and said what it did. In the browser beside the chat the page shows the right total."
        data-started={started ? "" : undefined}
        data-beat={beat}
      >
        <Sidebar working={working} />
        <div className="app-pane" aria-hidden="true">
          <p className="app-title">
            <span className="app-name">Fix the checkout total</span>
            <span className="app-where">storefront</span>
            <span className="app-works" data-on={working ? "" : undefined}>
              <PixelLoader size={12} tone="volt" />
              Working
            </span>
            <span className="app-acts">
              <span data-on="">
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
            <p className="app-asked" {...part(beat >= SENT)}>
              {ASKED}
            </p>
            <div className="app-work">
              <Step icon="file" did="Read" here={beat >= READ}>
                src/checkout.ts
              </Step>
              <Step
                icon="terminal"
                did="Ran"
                here={beat >= FAILED}
                meta={{ text: "1 failed", tone: "bad" }}
              >
                pnpm test checkout
              </Step>
              <div className="app-diff" {...part(beat >= EDITED)}>
                <p className="app-diff-head">
                  <Glyph name="pencil" />
                  Edited <span className="mono">src/checkout.ts</span>
                  <span className="app-diff-count">
                    <b data-tone="good">+1</b> <b data-tone="bad">−1</b>
                  </span>
                </p>
                <pre>
                  {DIFF.map(([kind, line, word, rest]) => (
                    <span key={kind + line} data-kind={kind || undefined}>
                      <i>{line}</i>
                      {word && <b>{word}</b>}
                      {rest}
                    </span>
                  ))}
                </pre>
              </div>
              <Step
                icon="terminal"
                did="Ran"
                here={beat >= PASSED}
                meta={{ text: "12 passed", tone: "good" }}
              >
                pnpm test checkout
              </Step>
            </div>
            <p className="app-answer" {...part(beat >= ANSWERED)}>
              {ANSWER.split(" ").map((word, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: a word's place in a fixed answer is its identity
                <span key={at} style={{ "--i": at } as CSSProperties}>
                  {word}{" "}
                </span>
              ))}
            </p>
            <p className="app-changed" {...part(beat >= CHANGED)}>
              <Glyph name="changes" />
              <b>Changed 1 file</b>
              <span className="mono">checkout.ts</span>
              <span className="app-review">Review</span>
            </p>
            <p className="app-after" {...part(beat >= DONE)}>
              <Glyph name="copy" />
              <Glyph name="speaker" />
              <Glyph name="replay" />
              <Glyph name="fork" />
              14 s
            </p>
          </div>
          <div className="app-box" ref={field}>
            <p className="app-field">
              <span className="app-hint" data-gone={beat < SENT ? "" : undefined}>
                {working ? "Queue a message for Claude Code" : "Message Claude Code"}
              </span>
              <Typed on={beat < SENT}>{ASKED}</Typed>
            </p>
            <p className="app-tools">
              <Glyph name="plus" />
              <Glyph name="shield" />
              <span className="app-tools-text">Ask for approval</span>
              <span className="app-agent">
                <SpriteMark agent="claude-code" size={16} />
                Claude Code
                <Glyph name="chevron" />
              </span>
              <span
                className="app-send"
                data-ready={beat < SENT ? "" : undefined}
                data-busy={working ? "" : undefined}
                data-idle={beat >= DONE ? "" : undefined}
              >
                <Glyph name={working ? "stop" : "up"} />
              </span>
            </p>
          </div>
        </div>
        <div className="app-page" aria-hidden="true">
          <p className="app-tabs">
            <span className="app-tab">
              <Glyph name="globe" />
              <span className="app-name">Checkout</span>
              <Glyph name="close" />
            </span>
            <Glyph name="plus" />
            <Glyph name="close" />
          </p>
          <p className="app-bar">
            <Glyph name="left" />
            <Glyph name="right" />
            <Glyph name="replay" />
            <span className="app-address">
              <Glyph name="lock" />
              <span className="app-name">localhost:3000/checkout</span>
            </span>
            <Glyph name="pick" />
          </p>
          <Shop fixed={beat >= SHOWN} />
        </div>
      </div>
      <Replay on={started && done} onClick={replay} />
    </div>
  );
}
