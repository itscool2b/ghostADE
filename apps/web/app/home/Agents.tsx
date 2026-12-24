import type { AgentBrandId } from "@ghost/ui";
import { type CSSProperties, useCallback, useEffect, useRef, useState } from "react";
import { useInView, usePageVisible, useReducedMotion } from "../motion";
import { AGENT_OPTIONS, AgentTile } from "./Sprite";
import { PLANS } from "./Subscriptions";
import { Perch, watch } from "./Thread";

/** As people would say them, the ones most of them have first. */
const ORDER: readonly AgentBrandId[] = [
  "claude-code",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "antigravity",
  "pi",
  "oh-my-pi",
  "hermes",
  "generic",
];
const NAMES = ORDER.flatMap((id) => AGENT_OPTIONS.filter((option) => option.id === id));

/**
 * Three photographs of the app in each agent's theme (scripts/product-images.mjs), back to front.
 * They are taken at two pixels to a point of a window this large and shown smaller than that.
 */
const VIEWS = ["changes", "terminal", "chat"] as const;
const WINDOW = { width: 900, height: 640 };
const pictureOf = (agent: AgentBrandId, view: string) => `/product/agents/${agent}-${view}.webp`;

/** What is true of each: how it signs in, and that the app wears its colours. */
function note(agent: AgentBrandId, name: string): string {
  if (agent === "generic")
    return "Whatever speaks the Agent Client Protocol runs beside the others, through its own harness.";
  const plan = PLANS.find((each) => each.agent === agent)?.name;
  return `${name} signs in ${plan ? `with your ${plan} plan` : "its own way"} and runs through its own harness. Ghost can wear its colors, too.`;
}

/** How long a name stands before the next one takes its turn. */
const STAND_MS = 2800;

/**
 * Every agent, set as one sentence in the page's largest letters. The one whose turn it is stands in
 * ink with its mark, and three views of the app in its theme fan out at the foot. The turn goes
 * round by itself while the part is being read; pointing at a name takes it, and a press keeps it
 * until another is pressed. They are radios, so all of it works by keyboard and without scripts.
 */
export function Agents() {
  const part = useRef<HTMLElement>(null);
  const names = useRef<HTMLDivElement>(null);
  /** Where the hand last was: a page that goes by under one that rests must not pick a name. */
  const hand = useRef({ x: -1, y: -1 });
  const [kept, setKept] = useState(false);
  const [held, setHeld] = useState(false);
  const [turn, setTurn] = useState(0);
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const near = useInView(part, { threshold: 0.3 });

  /** The names after the one in turn, on its line, move along to let its mark in. */
  const makeRoom = useCallback(() => {
    const all = Array.from(names.current?.querySelectorAll<HTMLElement>(".name-tag") ?? []);
    const index = all.findIndex((tag) => tag.parentElement?.hasAttribute("data-on"));
    for (const [i, tag] of all.entries())
      tag.parentElement?.toggleAttribute(
        "data-pushed",
        index >= 0 && i > index && tag.offsetTop === all[index]?.offsetTop,
      );
  }, []);

  /** Gives a name its turn: its radio, room for its mark, and the last one out. */
  const choose = useCallback(
    (index: number) => {
      const all = Array.from(names.current?.querySelectorAll<HTMLElement>(".name") ?? []);
      const before = all.findIndex((name) => name.hasAttribute("data-on"));
      const radio = all[index]?.querySelector("input");
      const tag = radio?.closest<HTMLElement>(".name-tag");
      if (!radio || !tag) return;
      radio.checked = true;
      for (const [i, name] of all.entries()) {
        name.toggleAttribute("data-on", i === index);
        name.toggleAttribute("data-past", i === before && before !== index);
      }
      makeRoom();
      watch(tag, STAND_MS / 1000);
      setTurn(index);
    },
    [makeRoom],
  );

  useEffect(() => {
    const all = names.current?.querySelectorAll("input");
    choose(
      Math.max(
        0,
        Array.from(all ?? []).findIndex((radio) => radio.checked),
      ),
    );
    // The lines break elsewhere in another window, or once the letters are in.
    if (!names.current || typeof ResizeObserver === "undefined") return;
    const resized = new ResizeObserver(makeRoom);
    const box = names.current.closest(".roll");
    if (box) resized.observe(box);
    return () => resized.disconnect();
  }, [choose, makeRoom]);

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

  const turning = near && visible && !reduced && !kept && !held;
  useEffect(() => {
    if (!turning) return;
    const timer = setTimeout(() => choose((turn + 1) % NAMES.length), STAND_MS);
    return () => clearTimeout(timer);
  }, [turning, turn, choose]);

  // The other agents' pictures come one after another once the part is being read, so a name that is
  // pointed at has its own at once. Not on a connection that asks to be spared.
  useEffect(() => {
    if (!near) return;
    const device = navigator as Navigator & { connection?: { saveData?: boolean } };
    if (device.connection?.saveData) return;
    let gone = false;
    (async () => {
      for (const { id } of NAMES)
        for (const view of VIEWS) {
          if (gone) return;
          await new Promise((done) => {
            const image = new Image();
            image.onload = image.onerror = done;
            image.src = pictureOf(id, view);
          });
        }
    })();
    return () => {
      gone = true;
    };
  }, [near]);

  return (
    <section className="agents" id="agents" ref={part} aria-labelledby="agents-title" data-zone="">
      <div className="wrap agents-in">
        <div className="roll" data-reveal="rise">
          <h2 id="agents-title">Ghost runs the agents you already use:</h2>{" "}
          <div
            ref={names}
            className="roll-names"
            id="all-agents"
            role="radiogroup"
            aria-label="Agents Ghost runs"
            data-held={held ? "" : undefined}
            onPointerLeave={() => setHeld(false)}
          >
            {NAMES.map(({ id, label }, index) => (
              <div className="name" key={id}>
                <label
                  className="name-tag"
                  onPointerMove={({ clientX, clientY, pointerType }) => {
                    const { x, y } = hand.current;
                    const rests = x === Math.floor(clientX) && y === Math.floor(clientY);
                    if (pointerType !== "mouse" || rests || kept) return;
                    setHeld(true);
                    if (index !== turn) choose(index);
                  }}
                >
                  <input
                    className="sr-only"
                    type="radio"
                    name="agent"
                    value={id}
                    defaultChecked={index === 0}
                    aria-describedby={`agent-${id}`}
                    // A hand on a name has picked it already, so a press on it changes nothing.
                    onClick={() => {
                      setKept(true);
                      setHeld(false);
                    }}
                    onChange={() => choose(index)}
                  />
                  <span className="name-mark">
                    <AgentTile agent={id} />
                  </span>
                  <span className="name-word">
                    {id === "generic" ? "any agent that speaks ACP" : label}
                    <span aria-hidden="true">{index < NAMES.length - 1 ? "," : "."}</span>
                  </span>
                </label>{" "}
                <div className="name-more">
                  <p id={`agent-${id}`}>{note(id, label)}</p>
                  <div className="fan">
                    {VIEWS.map((view, place) => (
                      <figure className="shot" key={view} style={{ "--i": place } as CSSProperties}>
                        <img
                          src={pictureOf(id, view)}
                          {...WINDOW}
                          alt={
                            view === "chat"
                              ? id === "generic"
                                ? "Settings lists the agents on this computer, those installed first."
                                : `A chat with ${label} in Ghost, in ${label}’s own theme.`
                              : ""
                          }
                          loading="lazy"
                          decoding="async"
                        />
                      </figure>
                    ))}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
        <Perch className="agents-perch" />
      </div>
    </section>
  );
}
