import { AgentMark, Ghost } from "@ghost/ui/graphite";
import {
  ChevronRight,
  Copy,
  FileText,
  History,
  Lock,
  MessageSquare,
  MousePointer2,
  Play,
  RotateCcw,
  Square,
  SquareDashedMousePointer,
  Terminal,
  Volume2,
} from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import {
  Ask,
  Box,
  Carried,
  In,
  Lines,
  press,
  Said,
  type Scene,
  Segment,
  Sheet,
  Turned,
  Typed,
  Working,
} from "./kit";

/** The same chat in Ghost and in the agent's own terminal, and back. */
const chatView: Scene = {
  moments: [
    { name: "chat", ms: 700, hand: null },
    ...press("terminal"),
    { name: "terminal", ms: 1700 },
    ...press("chat-again", 560),
    { name: "back", ms: 1900, hand: null },
  ],
  still: "terminal",
  draw: ({ since }) => {
    const terminal = since("terminal") && !since("back");
    return (
      <Sheet at={[16, 10, 328, 190]}>
        <span className="scene-head">
          <strong>Checkout total</strong>
          <span className="g-segmented">
            <Segment on={!terminal} hand="chat-again">
              <MessageSquare size={14} />
              Chat
            </Segment>
            <Segment on={terminal} hand="terminal">
              <Terminal size={14} />
              Terminal
            </Segment>
          </span>
        </span>
        <Carried at={[0, 36, 656]} by={[terminal ? -328 : 0, 0]} className="scene-two">
          <span className="scene-talk">
            <span className="scene-mine">
              <Said>Why is the total a cent off?</Said>
            </span>
            <span>Each line was rounded before tax.</span>
            <Lines widths={[92, 64]} />
          </span>
          <span className="scene-shell">
            <span>
              <b>&gt;</b> why is the total a cent off?
            </span>
            <span>
              <i>●</i> Read(src/checkout.ts)
            </span>
            <span>
              <i>●</i> Each line was rounded before tax.
            </span>
            <span>
              <b>&gt;</b> <Typed text="" on={false} />
            </span>
          </span>
        </Carried>
      </Sheet>
    );
  },
};

/** An element of a page is picked, a note goes with it, and both land in the message box. */
const browser: Scene = {
  moments: [
    { name: "page", ms: 700, hand: null },
    ...press("annotate"),
    { name: "picking", ms: 200 },
    ...press("pay", 700),
    { name: "picked", ms: 420 },
    { name: "note", ms: 1150 },
    { name: "sent", ms: 2700, hand: null },
  ],
  still: "note",
  draw: ({ since }) => (
    <>
      <Sheet at={[16, 10, 328, 102]}>
        <span className="scene-bar">
          <span className="scene-url">
            <Lock size={11} />
            localhost:5173/checkout
          </span>
          <span
            className="g-button g-button-ghost g-button-24"
            data-hand="annotate"
            data-lit={since("picking") && !since("sent") ? "" : undefined}
          >
            <SquareDashedMousePointer size={13} />
            Annotate
          </span>
        </span>
        <span className="scene-shop">
          <strong>Checkout</strong>
          <Lines widths={[100, 72, 88]} />
        </span>
        <span className="scene-order">
          Total $12.35
          <span
            className="g-button g-button-primary g-button-28"
            data-hand="pay"
            data-picked={since("picked") && !since("sent") ? "" : undefined}
          >
            Pay now
          </span>
        </span>
        <In
          on={since("note") && !since("sent")}
          grows="100% 0%"
          at={[40, 62, 180]}
          className="scene-sheet scene-note"
        >
          <Typed text="Make this one larger" on={since("note")} />
        </In>
      </Sheet>
      <Box at={[16, 120, 328]}>
        <Ask gone={since("sent")}>Message Claude Code</Ask>
        <In on={since("sent")} from="above" at={[12, 10]} className="scene-row">
          <span className="scene-chip">
            <MousePointer2 size={12} />
            Pay now
          </span>
          Make this one larger
        </In>
      </Box>
    </>
  ),
};

/** The divider is dragged, and a double click makes it even again. */
const browserDivider: Scene = {
  moments: [
    { name: "even", ms: 600, hand: null },
    { name: "to-middle", ms: 640, hand: "middle" },
    { name: "hold", ms: 160, press: true },
    { name: "wide", ms: 760, hand: "left" },
    { name: "rest", ms: 420 },
    { name: "narrow", ms: 860, hand: "right" },
    { name: "rest-again", ms: 420 },
    { name: "twice", ms: 180, press: true },
    { name: "evened", ms: 2100 },
  ],
  still: "even",
  draw: ({ since }) => {
    const by = since("evened") ? 0 : since("narrow") ? 52 : since("wide") ? -60 : 0;
    const held = since("evened") ? "" : " scene-dragged";
    return (
      <Sheet at={[16, 10, 328, 180]}>
        <span className="scene-talk" style={{ width: 164 }}>
          <Carried by={[by, 0]} className={`scene-mine${held}`}>
            <Said>Fixed?</Said>
          </Carried>
          <Carried scale={[1 + by / 132, 1]} className={`scene-written${held}`}>
            <Lines widths={[92, 100, 64, 84]} />
          </Carried>
        </span>
        <span data-hand="middle" style={{ position: "absolute", left: 164, top: 84 }} />
        <span data-hand="left" style={{ position: "absolute", left: 104, top: 84 }} />
        <span data-hand="right" style={{ position: "absolute", left: 216, top: 84 }} />
        <Carried at={[164, 0, 260, 180]} by={[by, 0]} className={`scene-side-page${held}`}>
          <span className="scene-bar">
            <span className="scene-url">
              <Lock size={11} />
              localhost:5173
            </span>
          </span>
          <span className="scene-shop">
            <strong>Storefront</strong>
            <span className="scene-goods">
              <span />
              <span />
              <span />
              <span />
            </span>
          </span>
        </Carried>
      </Sheet>
    );
  },
};

/** You fill in the field, the agent presses the button: one phone, two hands. */
const device: Scene = {
  moments: [
    { name: "app", ms: 700, hand: null },
    ...press("email"),
    { name: "typing", ms: 1100 },
    { name: "agent", ms: 800, hand: null },
    { name: "tapped", ms: 340 },
    { name: "in", ms: 2500 },
  ],
  still: "agent",
  draw: ({ since, at }) => (
    <>
      <span className="scene-handset" style={{ left: 32, top: 8 }}>
        <Carried by={[since("in") ? -124 : 0, 0]} at={[0, 0, 124, 180]} className="scene-app">
          <span className="g-statement">Sign in</span>
          <span className="scene-field" data-hand="email">
            <Ask gone={since("typing")}>Email</Ask>
            <Typed text="ada@shop.test" on={since("typing")} caret={since("typing")} />
          </span>
          <span className="g-button g-button-primary g-button-28">Continue</span>
        </Carried>
        <Carried by={[since("in") ? 0 : 124, 0]} at={[0, 0, 124, 180]} className="scene-app">
          <span className="g-statement">Welcome</span>
          <Lines widths={[100, 72]} />
          <span className="scene-goods">
            <span />
            <span />
          </span>
        </Carried>
        <span
          className="scene-tap"
          data-on={since("agent") && !since("in") ? "" : undefined}
          data-down={at("tapped") ? "" : undefined}
        />
      </span>
      <Turn at={42} on={since("typing")} mark={<MousePointer2 size={16} />}>
        You type an email
      </Turn>
      <Turn at={78} on={since("agent")} mark={<AgentMark agent="claude-code" size={16} />}>
        Claude Code signs in
      </Turn>
    </>
  ),
};

function Turn({
  at,
  on,
  mark,
  children,
}: {
  at: number;
  on: boolean;
  mark: ReactNode;
  children: string;
}) {
  return (
    <span
      className="scene-row scene-turn"
      data-on={on ? "" : undefined}
      style={{ position: "absolute", left: 184, top: at }}
    >
      {mark} {children}
    </span>
  );
}

/** A game runs beside the chat, and its last fifteen seconds go to the agent. */
const game: Scene = {
  moments: [
    { name: "playing", ms: 2100, hand: null },
    ...press("clip"),
    { name: "clipped", ms: 700 },
    { name: "sent", ms: 2900, hand: null },
  ],
  still: "sent",
  draw: ({ since }) => (
    <>
      <Sheet at={[16, 10, 328, 102]} className="scene-game">
        <span className="scene-roofs">
          {[0, 1, 2, 3, 4, 5].map((roof) => (
            <span key={roof} style={{ "--roof": roof } as CSSProperties} />
          ))}
        </span>
        <span className="scene-hopper">
          <Ghost calm small />
        </span>
        <span className="scene-score">128 m</span>
        <span className="g-button g-button-28 scene-clip" data-hand="clip">
          <History size={14} />
          Send last 15 s
        </span>
      </Sheet>
      <Box at={[16, 120, 328]}>
        <Ask gone={since("clipped")}>Message Claude Code</Ask>
        <In on={since("clipped")} from="above" at={[12, 9]} className="scene-row">
          <span className="scene-film">
            {[0, 1, 2, 3, 4].map((frame) => (
              <span key={frame} style={{ "--frame": frame } as CSSProperties} />
            ))}
          </span>
          The jump comes too late
        </In>
      </Box>
    </>
  ),
};

/** A shell opens under the chat, and the agent's own opens beside it. */
const terminal: Scene = {
  moments: [
    { name: "chat", ms: 500, hand: null },
    ...press("open"),
    { name: "shell", ms: 520, hand: null },
    { name: "typing", ms: 620 },
    { name: "ready", ms: 1300 },
    { name: "agent", ms: 700 },
    { name: "passed", ms: 2500 },
  ],
  still: "ready",
  draw: ({ since }) => (
    <Sheet at={[16, 10, 328, 190]}>
      <span className="scene-head">
        <strong>Fix the checkout total</strong>
        <span
          className="g-button g-button-ghost g-button-28 g-button-icon"
          data-lit={since("shell") ? "" : undefined}
          data-hand="open"
        >
          <Terminal size={16} />
        </span>
      </span>
      <Lines at={[16, 52, 200]} widths={[92, 100, 74]} />
      <In on={since("shell")} grows="94% 0%" at={[0, 36, 328, 154]} className="scene-panel">
        <span className="g-tabs" style={{ padding: "6px 8px" }}>
          <Segment on={!since("agent")}>PowerShell</Segment>
          {/* Its words come; the pill behind them slides over from the tab before. */}
          <Segment on={since("agent")}>
            <In on={since("agent")} from="here">
              <AgentMark agent="claude-code" size={14} />
              pnpm test
            </In>
          </Segment>
        </span>
        <span className="scene-stack scene-shell">
          <In on={!since("agent")} from="here">
            <span>
              <b>&gt;</b> <Typed text="pnpm dev" on={since("typing")} caret={!since("ready")} />
            </span>
            <In on={since("ready")}>
              <i>ready</i> in 312 ms
            </In>
            <In on={since("ready")} late={2}>
              <b>➜</b> http://localhost:5173
            </In>
          </In>
          <In on={since("agent")} from="here">
            <span>
              <b>&gt;</b> pnpm test checkout
            </span>
            <In on={since("passed")}>
              <i>✓</i> rounds the total once
            </In>
            <In on={since("passed")} late={2}>
              <i>✓</i> 24 passed
            </In>
          </In>
        </span>
      </In>
    </Sheet>
  ),
};

/** Run is pressed, and the project is up. */
const run: Scene = {
  moments: [
    { name: "stopped", ms: 700, hand: null },
    ...press("run"),
    { name: "started", ms: 900, hand: null },
    { name: "up", ms: 2900 },
  ],
  still: "up",
  draw: ({ since }) => (
    <Sheet at={[16, 10, 328, 190]}>
      <span className="scene-head">
        <strong>Fix the checkout total</strong>
        <span className="g-button g-button-28" data-hand="run">
          <Turned turned={since("started")}>
            {[
              <span key="run" className="scene-row">
                <Play size={13} /> Run
              </span>,
              <span key="stop" className="scene-row">
                <Square size={11} fill="currentColor" /> Stop
              </span>,
            ]}
          </Turned>
        </span>
      </span>
      <span className="scene-shell" style={{ paddingTop: 12 }}>
        <In on={since("started")}>
          <b>&gt;</b> pnpm dev
        </In>
        <In on={since("up")}>
          <i>ready</i> in 312 ms
        </In>
      </span>
      <In on={since("up")} late={2} at={[152, 48, 160, 150]} className="scene-sheet">
        <span className="scene-shop">
          <strong>Storefront</strong>
          <span className="scene-goods">
            <span />
            <span />
            <span />
            <span />
          </span>
        </span>
      </In>
    </Sheet>
  ),
};

const DIFF = [
  { kind: "", no: 11, text: "const lines = cart.lines" },
  { kind: "del", no: 12, text: "return sum(lines.map(round))" },
  { kind: "add", no: 12, text: "return round(sum(lines) * tax)" },
];

/** A changed line gets a comment, and the review goes to the agent. */
const changes: Scene = {
  moments: [
    { name: "diff", ms: 900, hand: null },
    ...press("line-2"),
    { name: "comment", ms: 1050 },
    ...press("send", 560),
    { name: "sent", ms: 2500, hand: null },
  ],
  still: "comment",
  draw: ({ since }) => (
    <Sheet at={[16, 10, 328, 190]}>
      <span className="scene-head">
        <span className="scene-mono">src/checkout.ts</span>
        <span className="scene-quiet scene-count">
          <ins>+1</ins> <del>-1</del>
        </span>
      </span>
      <span className="scene-diff">
        {DIFF.map((line, i) => (
          <span key={line.text} data-kind={line.kind || undefined} data-hand={`line-${i}`}>
            <span>{line.no}</span>
            {line.text}
          </span>
        ))}
      </span>
      <In
        on={since("comment") && !since("sent")}
        grows="20% 0%"
        at={[40, 104, 272]}
        className="scene-sheet scene-comment"
      >
        <span className="scene-grow">
          <Typed text="Is tax a rate or a factor?" on={since("comment")} />
        </span>
        <span className="g-button g-button-primary g-button-24" data-hand="send">
          Send
        </span>
      </In>
      <In on={since("sent")} late={2} at={[42, 116]}>
        <Working words="Claude Code is reading your comment" agent="claude-code" />
      </In>
    </Sheet>
  ),
};

/** What the agent did, unfolded: the call that failed says why. */
const toolResults: Scene = {
  moments: [
    { name: "folded", ms: 700, hand: null },
    ...press("worked"),
    { name: "open", ms: 800 },
    ...press("failed", 560),
    { name: "why", ms: 2800, hand: null },
  ],
  still: "why",
  draw: ({ since }) => (
    <Sheet at={[24, 8, 312, 190]} className="scene-page">
      <span className="scene-call" data-hand="worked" data-open={since("open") ? "" : undefined}>
        Worked for 18 s · 3 steps
        <ChevronRight size={12} />
      </span>
      <In on={since("open")} from="above" className="scene-call">
        <FileText size={14} /> Read src/checkout.ts
      </In>
      <In on={since("open")} from="above" late={1} hand="failed" className="scene-call">
        <Terminal size={14} /> pnpm test checkout
        <span className="scene-failed">Failed</span>
      </In>
      <In on={since("why")} from="above" className="scene-output">
        <span>rounds the total once</span>
        <span>
          Expected <ins>$12.35</ins>, received <del>$12.34</del>
        </span>
      </In>
    </Sheet>
  ),
};

const REPLY = "The total now rounds once, at the end, and matches the receipts.".split(" ");

/** The speaker is pressed and the reply is read, a word at a time. */
const readAloud: Scene = {
  moments: [
    { name: "reply", ms: 800, hand: null },
    ...press("speaker"),
    { name: "reading", ms: 4300 },
    { name: "read", ms: 1500, hand: null },
  ],
  still: "reading",
  draw: ({ since }) => (
    <Sheet at={[24, 16, 312, 190]} className="scene-page scene-reply">
      <span className="scene-spoken" data-on={since("reading") ? "" : undefined}>
        {REPLY.map((word, i) => (
          <span key={word + String(i)} style={{ "--word": i } as CSSProperties}>
            {word}{" "}
          </span>
        ))}
      </span>
      <span className="scene-after">
        <Copy size={16} />
        <span className="scene-speaker" data-on={since("reading") ? "" : undefined}>
          <span data-hand="speaker">
            <Volume2 size={16} />
          </span>
          <span className="scene-voice">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((bar) => (
              <span key={bar} style={{ "--bar": bar } as CSSProperties} />
            ))}
          </span>
        </span>
        <RotateCcw size={16} />
      </span>
    </Sheet>
  ),
};

/** The picture that goes along: the till's receipt, with a ring round the cent that is missing. */
function Receipt() {
  return (
    <svg viewBox="0 0 56 38" aria-hidden="true" focusable="false">
      <path d="M8 9h22M8 15h16M8 21h19M42 9h6M42 15h6M42 21h6" />
      <text x="8" y="32" fontSize="5.5">
        Total
      </text>
      <text x="47.75" y="32" fontSize="5.5" textAnchor="end">
        12.34
      </text>
      <rect x="28.5" y="25.5" width="22" height="9" rx="4.5" />
    </svg>
  );
}

/** A picture and a document drop in, and the picture is looked at before it goes. */
const attachments: Scene = {
  moments: [
    { name: "empty", ms: 600, hand: null },
    { name: "dropped", ms: 1000 },
    ...press("picture"),
    { name: "large", ms: 1700, hand: null },
    { name: "back", ms: 1700 },
  ],
  still: "back",
  draw: ({ since }) => {
    const large = since("large") && !since("back");
    return (
      <>
        <Box at={[24, 60, 312]} ready={since("dropped")}>
          <Ask>Message Claude Code</Ask>
        </Box>
        <In on={since("dropped")} from="above" late={2} at={[104, 14, 124]} className="scene-file">
          <FileText size={16} />
          <span>
            receipts.pdf
            <span className="scene-quiet">2 pages</span>
          </span>
        </In>
        <In on={since("dropped")} from="above" at={[40, 14]}>
          <Carried by={large ? [112, 40] : [0, 0]} scale={large ? 3.1 : 1}>
            <span className="scene-picture" data-hand="picture">
              <Receipt />
            </span>
          </Carried>
        </In>
      </>
    );
  },
};

export const TOOLS: Readonly<Record<string, Scene>> = {
  "chat-view": chatView,
  "open-beside": {
    moments: [
      { name: "left", ms: 950, hand: null },
      { name: "right", ms: 2200, hand: null },
    ],
    still: "right",
    draw: ({ since }) => (
      <>
        <Sheet at={[12, 12, 162, 170]}>
          <span className="scene-talk">
            <span className="scene-mine">
              <Said>Fix the page.</Said>
            </span>
            <Lines widths={[85, 95, 62]} />
          </span>
        </Sheet>
        {since("right") ? (
          <Sheet at={[184, 12, 162, 170]}>
            <span className="scene-talk">
              <span className="scene-mine">
                <Said>Test the API.</Said>
              </span>
              <Lines widths={[96, 72]} />
            </span>
          </Sheet>
        ) : null}
      </>
    ),
  },
  "side-chat": {
    moments: [
      { name: "asked", ms: 1300, hand: null },
      { name: "answered", ms: 2600, hand: null },
    ],
    still: "answered",
    draw: ({ since }) => (
      <Sheet at={[16, 10, 328, 190]}>
        <span className="scene-head">
          <strong>Side chat</strong>
          <Lock size={14} />
        </span>
        <span className="scene-talk">
          <span className="scene-mine">
            <Said>Why change the search?</Said>
          </span>
          {since("answered") ? <span>It missed names written in lowercase.</span> : null}
        </span>
      </Sheet>
    ),
  },
  browser,
  "browser-divider": browserDivider,
  device,
  game,
  terminal,
  run,
  changes,
  "tool-results": toolResults,
  "read-aloud": readAloud,
  attachments,
};
