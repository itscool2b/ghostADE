import { AGENT_BRANDS, type AgentBrandId } from "@ghost/ui";
import {
  Fragment,
  type PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { useInView, usePageVisible, useReducedMotion } from "../motion";
import { type Reel, reel } from "./reel";
import { AgentTile } from "./Sprite";
import { PLANS } from "./Subscriptions";
import { Perch, watch } from "./Thread";

interface Shown {
  id: AgentBrandId;
  /** Something Ghost does with it, beside how it signs in. */
  line: string;
  /** What is seen in its window, which shows that at work. */
  seen: string;
}

/** As people would say them, the ones most of them have first. */
const AGENTS: readonly Shown[] = [
  {
    id: "claude-code",
    line: "What it changed stands under its answer, ready to review.",
    seen: "Claude Code says how it made a waveform faster, with the code and the file it changed.",
  },
  {
    id: "codex",
    line: "Let it say what it will do first, and change that before it writes a line.",
    seen: "Codex has a plan of four steps, to accept or to change.",
  },
  {
    id: "cursor",
    line: "Each of its edits opens right in the chat, line by line.",
    seen: "Cursor has edited a file. The new lines stand under the old ones.",
  },
  {
    id: "grok",
    line: "You decide whether it asks before it runs a command.",
    seen: "Grok Build has fixed fifteen links and asks before it runs a command.",
  },
  {
    id: "opencode",
    line: "A server it starts goes on running in the terminal under the chat.",
    seen: "OpenCode has built a page. Its server runs in the terminal under the chat.",
  },
  {
    id: "antigravity",
    line: "When it answers with a diagram, you see it drawn.",
    seen: "Antigravity explains what an import does with a diagram.",
  },
  {
    id: "pi",
    line: "Write on while it works: your messages wait in line until it is done.",
    seen: "Pi is writing the release notes, and two more messages wait in line for it.",
  },
  {
    id: "oh-my-pi",
    line: "When it has a question, you pick the answer.",
    seen: "oh-my-pi asks which key should play and pause, with two answers to choose from.",
  },
  {
    id: "hermes",
    line: "Every window here wears its agent’s colors, and yours can, too.",
    seen: "Hermes has read a week of feedback and sums it up in a table.",
  },
];

/**
 * The app with each agent, in that agent's theme (scripts/product-images.mjs): in a wide window, whose
 * pictures have as many pixels as screens of 100, 150, 200 and 300 percent give it here, and in an
 * upright one for a phone.
 */
const WIDE = { name: "", pixels: [600, 900, 1200, 1800], size: { width: 960, height: 640 } };
const TALL = { name: "tall-", pixels: [720, 1080, 1224], size: { width: 576, height: 720 } };
const picturesOf = (agent: AgentBrandId, { name, pixels }: typeof WIDE) =>
  pixels.map((wide) => `/product/agents/${agent}-${name}${wide}.webp ${wide}w`).join(", ");

/** How each signs in. */
function entry(agent: AgentBrandId): string {
  const plan = PLANS.find((each) => each.agent === agent)?.name;
  return `${AGENT_BRANDS[agent].name} signs in ${plan ? `with your ${plan} plan` : "its own way"}.`;
}

/** How long a name stands before the next one takes its turn, in ms. */
const STAND_MS = 3400;
/** How long a hand rests on a name before it has picked it: one that passes over has not. */
const REST_MS = 110;

/** How long the row waits for the picture of a name somebody has picked, in ms. */
const LATE_MS = 900;

/** Has the picture of a window ready to be drawn, whether it was wanted yet or not. */
const ready = (row: HTMLElement | null, index: number) => {
  const picture = row?.querySelectorAll("img")[index];
  if (!picture) return Promise.resolve();
  picture.loading = "eager";
  return picture.decode().catch(() => undefined);
};

/**
 * Every agent, as Venice sets the names of those it works for: one statement in the page's largest
 * letters, over one row of windows. The names stand; the one in turn is blue, a line under them
 * says what is true of it, and the row brings its window to the middle. The turn goes round by
 * itself while the part is being read. A hand on a name takes it, and a press on a name or a window
 * keeps it. They are radios, and the stylesheet follows the one that is checked, so all of it works
 * by keyboard and without scripts.
 */
export function Agents() {
  const part = useRef<HTMLElement>(null);
  const names = useRef<HTMLDivElement>(null);
  const room = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const windows = useRef<Reel>(null);
  /** The name wanted last: a picture that comes late must not move the row to it. */
  const wanted = useRef(0);
  const [turn, setTurn] = useState(0);
  const [kept, setKept] = useState(false);
  const [held, setHeld] = useState(false);
  /** The name under the hand. It is blue at once; it has its turn once the hand has rested. */
  const [aimed, setAimed] = useState(-1);
  /** Somebody goes through the names by keyboard. */
  const [keyed, setKeyed] = useState(false);
  /** When a hand last moved over the windows: the one it is on stands its whole time from then. */
  const [stirred, setStirred] = useState(0);
  const reduced = useReducedMotion();
  const calm = useRef(reduced);
  calm.current = reduced;
  const visible = usePageVisible();
  const near = useInView(part, { threshold: 0.3 });
  const soon = useInView(part, { rootMargin: "100% 0px" });

  /** Gives a name its turn: its radio, and its window once that can be drawn or is really late. */
  const choose = useCallback((index: number, itself = false) => {
    const radio = names.current?.querySelectorAll("input")[index];
    if (!radio) return;
    radio.checked = true;
    names.current?.toggleAttribute("data-turned", true);
    wanted.current = index;
    setTurn(index);
    const late = new Promise((resolve) => setTimeout(resolve, LATE_MS));
    void Promise.race([ready(row.current, index), late]).then(() => {
      if (wanted.current !== index) return;
      windows.current?.go(index, { itself });
      const tag = radio.closest(".name");
      if (tag) watch(tag, STAND_MS / 1000);
    });
  }, []);

  useEffect(() => {
    if (!names.current || !room.current || !row.current) return;
    // Somebody may have picked one before the scripts were there.
    const radios = Array.from(names.current.querySelectorAll("input"));
    const at = Math.max(
      0,
      radios.findIndex((radio) => radio.checked),
    );
    wanted.current = at;
    setTurn(at);
    const moved = reel(room.current, row.current, at, {
      calm: () => calm.current,
      held: setHeld,
      picked: (index) => {
        setKept(true);
        choose(index);
      },
    });
    windows.current = moved;
    const wide = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(moved.settle);
    wide?.observe(room.current);
    return () => {
      wide?.disconnect();
      moved.leave();
      windows.current = null;
    };
  }, [choose]);

  // By itself the turn goes on to a name only when its window can be drawn.
  const turning = near && visible && !reduced && !kept && !held && !keyed && aimed < 0;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a hand on the windows starts it anew.
  useEffect(() => {
    if (!turning) return;
    let over = false;
    const next = (turn + 1) % AGENTS.length;
    const timer = setTimeout(async () => {
      await ready(row.current, next);
      if (!over) choose(next, true);
    }, STAND_MS);
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [turning, turn, stirred, choose]);

  // A hand that rests on a name takes the turn.
  useEffect(() => {
    if (aimed < 0 || kept || aimed === turn) return;
    const timer = setTimeout(() => choose(aimed), REST_MS);
    return () => clearTimeout(timer);
  }, [aimed, kept, turn, choose]);

  /** Where the hand last was: a page that goes by under one that rests must not pick a name. */
  const hand = useRef({ x: -1, y: -1 });
  useEffect(() => {
    const at = ({ clientX, clientY }: MouseEvent) => {
      hand.current = { x: Math.floor(clientX), y: Math.floor(clientY) };
    };
    window.addEventListener("pointermove", at, { passive: true });
    window.addEventListener("wheel", at, { passive: true });
    return () => {
      window.removeEventListener("pointermove", at);
      window.removeEventListener("wheel", at);
    };
  }, []);
  const moved = ({ clientX, clientY, pointerType }: ReactPointerEvent) =>
    pointerType === "mouse" &&
    (hand.current.x !== Math.floor(clientX) || hand.current.y !== Math.floor(clientY));

  // Every window's picture is fetched and decoded before the part is read, one after another. On a
  // connection that asks to be spared each one waits for its turn.
  useEffect(() => {
    if (!soon) return;
    const device = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (device.connection?.saveData) return;
    let gone = false;
    (async () => {
      for (let index = 0; index < AGENTS.length && !gone; index += 1)
        await ready(row.current, index);
    })();
    return () => {
      gone = true;
    };
  }, [soon]);

  return (
    <section className="agents" id="agents" ref={part} aria-labelledby="agents-title">
      <div className="wrap">
        <div className="roll" data-reveal="rise">
          <h2 id="agents-title">Ghost runs the agents you already use:</h2>{" "}
          <div
            ref={names}
            className="roll-names"
            id="all-agents"
            role="radiogroup"
            aria-label="Agents Ghost runs"
            data-aimed={aimed < 0 ? undefined : ""}
            onPointerLeave={() => setAimed(-1)}
            onFocus={({ target }) => setKeyed(target.matches(":focus-visible"))}
            onBlur={() => setKeyed(false)}
          >
            {AGENTS.map(({ id }, index) => (
              <Fragment key={id}>
                <label
                  className="name"
                  data-aim={aimed === index ? "" : undefined}
                  onPointerMove={(event) => {
                    if (moved(event)) setAimed(index);
                  }}
                >
                  <input
                    className="sr-only"
                    type="radio"
                    name="agent"
                    id={`pick-${id}`}
                    value={id}
                    defaultChecked={index === 0}
                    aria-labelledby={`name-${id}`}
                    aria-describedby={`agent-${id}`}
                    // A press and the arrow keys are both a click here. A change is not always one
                    // to React: it does not hear of those that `choose` has made.
                    onClick={() => {
                      setKept(true);
                      choose(index);
                    }}
                  />
                  <span id={`name-${id}`}>
                    <span className="name-mark">
                      <AgentTile agent={id} />
                    </span>
                    {AGENT_BRANDS[id].name}
                  </span>
                  <span aria-hidden="true">{index < AGENTS.length - 1 ? "," : "."}</span>
                </label>{" "}
              </Fragment>
            ))}
          </div>
        </div>
        <div className="about" data-reveal="rise">
          {AGENTS.map(({ id, line }) => (
            <p id={`agent-${id}`} key={id}>
              <b>{entry(id)}</b> {line}
            </p>
          ))}
        </div>
      </div>
      <div
        className="reel"
        ref={room}
        data-reveal="reel"
        onPointerMove={(event) => {
          if (moved(event)) setStirred(Math.round(event.timeStamp / 500));
        }}
      >
        <div className="reel-row" ref={row}>
          {AGENTS.map(({ id, seen }) => (
            <label className="reel-window" key={id} htmlFor={`pick-${id}`}>
              <picture>
                <source
                  media="(max-width: 599px)"
                  srcSet={picturesOf(id, TALL)}
                  sizes="min(84vw, 62vh)"
                  {...TALL.size}
                />
                <img
                  src={`/product/agents/${id}-1200.webp`}
                  srcSet={picturesOf(id, WIDE)}
                  sizes="min(84vw, clamp(420px, 78vh, 600px))"
                  {...WIDE.size}
                  alt={seen}
                  loading="lazy"
                  decoding="sync"
                  draggable={false}
                />
              </picture>
            </label>
          ))}
        </div>
        <Perch className="agents-perch" />
      </div>
    </section>
  );
}
