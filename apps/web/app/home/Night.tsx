import type { AgentBrandId } from "@ghost/ui";
import { Ghost } from "@ghost/ui/graphite";
import { type CSSProperties, type ReactNode, useRef } from "react";
import { Glyph } from "./Glyph";
import { SpriteMark } from "./Sprite";
import { type Moment, part, press, Scene, usePlay } from "./scene";
import { Perch } from "./Thread";

const KEYS: readonly Moment[] = [
  { name: "shut", ms: 900 },
  { name: "claude-code", ms: 800 },
  { name: "codex", ms: 800 },
  { name: "cursor", ms: 800 },
  { name: "kept", ms: 300 },
];
const HOLDERS: readonly { agent: AgentBrandId; name: string }[] = [
  { agent: "claude-code", name: "Claude Code" },
  { agent: "codex", name: "Codex" },
  { agent: "cursor", name: "Cursor" },
];

/** Three agents take out their keys, and the ghost on top of them has its eyes shut. */
function KeysScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, KEYS);
  return (
    <Scene
      box={box}
      play={play}
      className="keys"
      label="Claude Code, Codex and Cursor each keep a key of their own. A ghost sits on top of them with its eyes shut."
    >
      <div className="keys-pile" aria-hidden="true">
        <span className="keys-ghost">
          <Ghost mood={play.since("shut") ? "asleep" : "idle"} small />
        </span>
        {HOLDERS.map(({ agent, name }) => (
          <p key={agent} data-kept={play.since(agent) ? "" : undefined}>
            <SpriteMark agent={agent} size={22} />
            {name}
            <span className="keys-dots">
              {Array.from({ length: 8 }, (_, at) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: eight dots are eight dots
                <i key={at} style={{ "--i": at } as CSSProperties} />
              ))}
            </span>
            <Glyph name="key" />
          </p>
        ))}
      </div>
    </Scene>
  );
}

const ASKED: readonly Moment[] = [
  { name: "ask", ms: 900 },
  ...press("deny"),
  { name: "denied", ms: 1200 },
  ...press("allow"),
  { name: "allowed", ms: 900 },
];
const REQUESTS = ["git push --force", "pnpm test checkout", "pnpm publish"] as const;

/** Two requests, one turned down and one let through, and a third that waits. */
function GateScene() {
  const box = useRef<HTMLDivElement>(null);
  const play = usePlay(box, ASKED);
  const at = play.since("allowed") ? 2 : play.since("denied") ? 1 : 0;
  return (
    <Scene
      box={box}
      play={play}
      className="gate"
      label="Claude Code asks before it runs a command. A forced push is denied, a test run is allowed once, and the next request waits."
    >
      <div className="gate-in" aria-hidden="true">
        <div className="answer-ask">
          <p>Claude Code wants to run</p>
          <p className="mono gate-command">
            <span key={at}>{REQUESTS[at]}</span>
          </p>
          <p className="answer-actions">
            <span className="ui-pill" data-hand="deny">
              Deny
            </span>
            <span className="ui-pill ui-pill-ink" data-hand="allow">
              Allow once
            </span>
          </p>
        </div>
        <p className="gate-said" {...part(at > 0)}>
          <Glyph name="close" />
          <span className="mono">{REQUESTS[0]}</span>
          <span>Denied. Nothing ran.</span>
        </p>
        <p className="gate-said" data-ran="" {...part(at > 1)}>
          <Glyph name="check" />
          <span className="mono">{REQUESTS[1]}</span>
          <span>12 passed</span>
        </p>
      </div>
    </Scene>
  );
}

const SAID = [
  "Ship it when the tests pass.",
  "Allow this command once.",
  "Show me the diff before you push.",
  "Both tests pass. The pull request is open.",
] as const;
/** The same length in letters that say nothing: a mark for every mark, spaces too. */
const sealed = (text: string) =>
  Array.from(text, (letter, at) => {
    const marks = "k7Qx2mVb9dTfR4wZs8HnL3cYpJ6uGa5E";
    return marks[(letter.charCodeAt(0) * 7 + at * 11) % marks.length];
  }).join("");

function Lines({ of }: { of: readonly string[] }) {
  return (
    <div className="sealed-lines">
      {of.map((text, at) => (
        <p key={text} style={{ "--i": at } as CSSProperties}>
          <span>{text}</span>
          <span>{text}</span>
        </p>
      ))}
    </div>
  );
}

/** What is said on the phone goes by on its way to the computer. In the relay it cannot be read. */
function SealedScene() {
  return (
    <div className="ui scene sealed">
      <p className="sr-only">
        Messages pass from a phone to a computer. Inside the relay between them they are unreadable.
      </p>
      <div className="sealed-way" aria-hidden="true">
        <Lines of={SAID} />
        <div className="sealed-relay">
          <Lines of={SAID.map(sealed)} />
        </div>
      </div>
      <p className="sealed-names" aria-hidden="true">
        <span>
          <Glyph name="phone" />
          Phone
        </span>
        <span>
          <Glyph name="lock" />
          Relay
        </span>
        <span>
          <Glyph name="screen" />
          Computer
        </span>
      </p>
    </div>
  );
}

const CARDS: readonly { id: string; title: string; text: string; scene: ReactNode }[] = [
  {
    id: "signins",
    title: "Your sign-ins stay yours",
    text: "Each agent keeps its own keys. Ghost never reads, stores or proxies them.",
    scene: <KeysScene />,
  },
  {
    id: "approval",
    title: "You choose what to allow",
    text: "Unless you grant full access, Ghost asks before running a command. Answer on your computer or a paired phone.",
    scene: <GateScene />,
  },
  {
    id: "relay",
    title: "Encrypted from your phone",
    text: "The relay carries the session but can’t read it.",
    scene: <SealedScene />,
  },
];

/** What stays at home, what is asked first and what cannot be read, in the page's one dark part. */
export function Night() {
  return (
    <section className="night" id="trust" aria-labelledby="trust-title" data-zone="">
      <div className="night-in" data-look="dark">
        <div className="wrap">
          <div className="night-head">
            <Perch className="head-perch" />
            <h2 className="title" id="trust-title">
              <span className="title-line">Your chats stay</span>{" "}
              <span className="title-line">on your computer.</span>
            </h2>
            <p className="lead">
              Ghost doesn’t upload your work. Your agents still send what they need to their own
              services.
            </p>
          </div>
          <div className="night-cards">
            {CARDS.map(({ id, title, text, scene }) => (
              <article className="night-card" key={id} aria-labelledby={`trust-${id}`}>
                <div className="night-art">{scene}</div>
                <h3 id={`trust-${id}`}>{title}</h3>
                <p>{text}</p>
              </article>
            ))}
          </div>
        </div>
      </div>
      <span className="night-span" data-night-span="" aria-hidden="true" />
    </section>
  );
}
