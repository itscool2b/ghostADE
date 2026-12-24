import type { AgentBrandId } from "@ghost/ui";
import { Fragment, useCallback, useEffect, useRef, useState } from "react";
import { useInView, usePageVisible, useReducedMotion } from "../motion";
import { type Reel, reel } from "./reel";
import { AGENT_OPTIONS, AgentTile } from "./Sprite";
import { PLANS } from "./Subscriptions";
import { Perch, watch } from "./Thread";

/** As people would say them, the ones most of them have first, and what is seen in each one's window. */
const SHOWN: readonly (readonly [AgentBrandId, string])[] = [
  [
    "claude-code",
    "Claude Code says how it made a waveform faster, with the code and the file it changed.",
  ],
  ["codex", "Codex has a plan of four steps, to accept or to change."],
  ["cursor", "Cursor has edited a file. The new lines stand under the old ones."],
  ["grok", "Grok Build has fixed fifteen links and asks before it runs a command."],
  ["opencode", "OpenCode has built a page. Its server runs in the terminal under the chat."],
  ["antigravity", "Antigravity explains what an import does with a diagram."],
  ["pi", "Pi is writing the release notes, and two more messages wait in line for it."],
  ["oh-my-pi", "oh-my-pi asks which key should play and pause, with two answers to choose from."],
  ["hermes", "Hermes has read a week of feedback and sums it up in a table."],
  ["generic", "The menu that hands a chat from one agent to another, with all that are installed."],
];
const NAMES = SHOWN.flatMap(([id, shown]) =>
  AGENT_OPTIONS.filter((option) => option.id === id).map((option) => ({ ...option, shown })),
);

/** A name as the statement says it: the word its mark stands with, and the rest. */
function said(agent: AgentBrandId, name: string): [string, string] {
  const words = agent === "generic" ? "any agent that speaks ACP" : name;
  const [first = "", ...rest] = words.split(" ");
  return [first, rest.map((word) => ` ${word}`).join("")];
}

/** The app with each agent, in that agent's theme (scripts/product-images.mjs), at two densities. */
const WINDOW = { width: 900, height: 640 };
const pictureOf = (agent: AgentBrandId, width: number) => `/product/agents/${agent}-${width}.webp`;

/** What is true of each: how it signs in, and that the app wears its colors. */
function note(agent: AgentBrandId, name: string): string {
  if (agent === "generic")
    return "Whatever speaks the Agent Client Protocol runs beside the others, through its own harness.";
  const plan = PLANS.find((each) => each.agent === agent)?.name;
  return `${name} signs in ${plan ? `with your ${plan} plan` : "its own way"} and runs through its own harness. Ghost can wear its colors, too.`;
}

/** How long a name stands before the next one takes its turn, in ms. */
const STAND_MS = 3400;
/** How long a hand rests on a name before it has picked it: one that passes over has not. */
const REST_MS = 110;

/** Has a picture ready to be drawn, whether it was wanted yet or not. */
const ready = (picture: HTMLImageElement | undefined) => {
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
  const reduced = useReducedMotion();
  const calm = useRef(reduced);
  calm.current = reduced;
  const visible = usePageVisible();
  const near = useInView(part, { threshold: 0.3 });
  const soon = useInView(part, { rootMargin: "100% 0px" });

  /** Gives a name its turn: its radio, and its window once that can be drawn. */
  const choose = useCallback((index: number, itself = false) => {
    const radio = names.current?.querySelectorAll("input")[index];
    if (!radio) return;
    radio.checked = true;
    wanted.current = index;
    setTurn(index);
    const pictures = row.current?.querySelectorAll("img");
    void ready(pictures?.[index]).then(() => {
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

  const turning = near && visible && !reduced && !kept && !held && aimed < 0;
  useEffect(() => {
    if (!turning) return;
    const timer = setTimeout(() => choose((turn + 1) % NAMES.length, true), STAND_MS);
    return () => clearTimeout(timer);
  }, [turning, turn, choose]);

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

  // Every window's picture is fetched and decoded before the part is read, one after another. On a
  // connection that asks to be spared each one waits for its turn.
  useEffect(() => {
    if (!soon) return;
    const device = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (device.connection?.saveData) return;
    let gone = false;
    (async () => {
      for (const picture of row.current?.querySelectorAll("img") ?? []) {
        if (gone) return;
        await ready(picture);
      }
    })();
    return () => {
      gone = true;
    };
  }, [soon]);

  return (
    <section className="agents" id="agents" ref={part} aria-labelledby="agents-title" data-zone="">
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
          >
            {NAMES.map(({ id, label }, index) => {
              const [first, rest] = said(id, label);
              return (
                <Fragment key={id}>
                  <label
                    className="name"
                    data-aim={aimed === index ? "" : undefined}
                    onPointerMove={({ clientX, clientY, pointerType }) => {
                      const { x, y } = hand.current;
                      const rests = x === Math.floor(clientX) && y === Math.floor(clientY);
                      if (pointerType === "mouse" && !rests) setAimed(index);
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
                      // A hand on a name has picked it already, so a press on it changes nothing.
                      onClick={() => setKept(true)}
                      onChange={() => choose(index)}
                    />
                    <span id={`name-${id}`}>
                      <span className="name-head">
                        <span className="name-mark">
                          <AgentTile agent={id} />
                        </span>
                        {first}
                      </span>
                      {rest}
                    </span>
                    <span aria-hidden="true">{index < NAMES.length - 1 ? "," : "."}</span>
                  </label>{" "}
                </Fragment>
              );
            })}
          </div>
        </div>
        <div className="about">
          {NAMES.map(({ id, label }) => (
            <p id={`agent-${id}`} key={id}>
              {note(id, label)}
            </p>
          ))}
        </div>
      </div>
      <div className="reel" ref={room} data-reveal="reel">
        <div className="reel-row" ref={row}>
          {NAMES.map(({ id, shown }) => (
            <label className="reel-window" key={id} htmlFor={`pick-${id}`}>
              <img
                src={pictureOf(id, 1350)}
                srcSet={`${pictureOf(id, 1350)} 1350w, ${pictureOf(id, 1800)} 1800w`}
                sizes="min(900px, 84vw, 78.7vh)"
                {...WINDOW}
                alt={shown}
                loading="lazy"
                decoding="sync"
                draggable={false}
              />
            </label>
          ))}
        </div>
        <Perch className="agents-perch" />
      </div>
    </section>
  );
}
