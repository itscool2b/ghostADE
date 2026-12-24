import { Ghost } from "@ghost/ui/graphite";
import { type CSSProperties, useRef } from "react";
import { useBeats } from "../motion";
import { Glyph } from "./Glyph";
import { SpriteMark } from "./Sprite";

const ASKED = "The checkout total is a cent off. Find out why and fix it.";
const ANSWER =
  "Fixed. Each line was rounded before tax, so the cents drifted. The total now rounds once, at the end, and all 12 checkout tests pass.";

/** What each beat brings: typed, sent, then a step at a time, the answer, and what it came to. */
const TIMES = [2300, 700, 900, 1500, 1200, 1700, 1100, 2600];
const [SENT, READ, FAILED, EDITED, PASSED, ANSWERED, DONE] = [1, 2, 3, 4, 5, 6, 8];

const PROJECTS = [
  {
    name: "storefront",
    chats: [
      { title: "Fix the checkout total", state: "open" },
      { title: "Dark mode for settings", state: "working" },
      { title: "Upgrade to Node 24", when: "2h" },
    ],
  },
  {
    name: "docs",
    chats: [
      { title: "Rewrite the quickstart", state: "working" },
      { title: "Find the broken links", when: "1d" },
    ],
  },
] as const;

const DIFF = [
  ["", "11", "const lines = cart.lines;"],
  ["del", "12", "return sum(lines.map(round));"],
  ["add", "12", "return round(sum(lines) * tax);"],
  ["", "13", "}"],
] as const;

/** One of the window's parts, unseen until its beat has come. */
const part = (here: boolean) => ({ "data-part": "", "data-in": here ? "" : undefined });

function Step({
  icon,
  children,
  here,
  meta,
}: {
  icon: "file" | "terminal" | "pencil";
  children: string;
  here: boolean;
  meta?: { text: string; tone?: "bad" | "good" };
}) {
  return (
    <p className="app-step" {...part(here)}>
      <Glyph name={icon} />
      <span className="mono">{children}</span>
      {meta && (
        <span className="app-step-meta" data-tone={meta.tone}>
          {meta.text}
        </span>
      )}
    </p>
  );
}

/**
 * Ghost, drawn on the page in its own light colours, doing one task: it is asked, looks, runs the
 * test, changes a line, runs it again and answers. It plays once when it comes into view and rests
 * at its end, which is what the printed page holds. A picture for the eye: what it shows is said
 * once for everyone else.
 */
export function AppWindow() {
  const box = useRef<HTMLDivElement>(null);
  const { beat, started, done, replay } = useBeats(box, TIMES, { threshold: 0.3 });
  return (
    <div className="app-stage">
      <div
        className="app"
        ref={box}
        role="img"
        aria-label="Ghost on a computer. In the sidebar, two projects with five chats, two of them working. In the open chat Claude Code was asked why a checkout total is a cent off. It read a file, ran the tests, changed one line, ran them again and answered that all 12 pass."
        data-started={started ? "" : undefined}
        data-beat={beat}
      >
        <div className="app-side" aria-hidden="true">
          <div className="app-dots">
            <i />
            <i />
            <i />
          </div>
          <p className="app-new">
            <Glyph name="compose" />
            New chat
          </p>
          {PROJECTS.map(({ name, chats }) => (
            <div className="app-project" key={name}>
              <p className="app-folder">
                <Glyph name="folder" />
                {name}
              </p>
              {chats.map((chat) => (
                <p
                  className="app-chat"
                  key={chat.title}
                  data-open={"state" in chat && chat.state === "open" ? "" : undefined}
                >
                  <span>{chat.title}</span>
                  {"when" in chat ? (
                    <span className="app-when">{chat.when}</span>
                  ) : (
                    <i
                      className="app-busy"
                      data-done={chat.state === "open" && beat >= DONE ? "" : undefined}
                    />
                  )}
                </p>
              ))}
            </div>
          ))}
          <span className="app-ghost">
            <Ghost calm look />
          </span>
        </div>
        <div className="app-pane" aria-hidden="true">
          <p className="app-title">
            <span>Fix the checkout total</span>
            <span className="app-where">storefront</span>
          </p>
          <div className="app-turn">
            <p className="app-asked" {...part(beat >= SENT)}>
              {ASKED}
            </p>
            <div className="app-work">
              <Step icon="file" here={beat >= READ}>
                Read src/checkout.ts
              </Step>
              <Step icon="terminal" here={beat >= FAILED} meta={{ text: "1 failed", tone: "bad" }}>
                pnpm test checkout
              </Step>
              <div className="app-diff" {...part(beat >= EDITED)}>
                <p className="app-diff-head">
                  <Glyph name="pencil" />
                  <span className="mono">src/checkout.ts</span>
                  <span className="app-step-meta">
                    <b data-tone="good">+1</b> <b data-tone="bad">−1</b>
                  </span>
                </p>
                <pre>
                  {DIFF.map(([kind, line, code]) => (
                    <span key={kind + line} data-kind={kind || undefined}>
                      <i>{line}</i>
                      {code}
                    </span>
                  ))}
                </pre>
              </div>
              <Step
                icon="terminal"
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
          </div>
          <div className="app-box">
            <p className="app-field">
              <span className="app-hint" data-gone={beat < SENT ? "" : undefined}>
                Message Claude Code
              </span>
              <span className="app-typed" data-on={beat < SENT ? "" : undefined}>
                {ASKED}
              </span>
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
              <span className="app-send" data-ready={beat < SENT ? "" : undefined}>
                <Glyph name={beat >= SENT && beat < DONE ? "stop" : "up"} />
              </span>
            </p>
          </div>
        </div>
      </div>
      <button
        type="button"
        className="replay"
        data-on={started && done ? "" : undefined}
        aria-label="Play the window again"
        onClick={replay}
      >
        <Glyph name="replay" />
      </button>
    </div>
  );
}
