import type { AgentBrandId } from "@ghost/ui";
import { type CSSProperties, useEffect, useRef } from "react";
import { clamp, ring, takeAt } from "../ink";
import { drawings, ONES, useInView, useReducedMotion } from "../motion";
import { Shot } from "./Shot";

/** The agents in the menu as it was photographed, and how far each name reaches, of a hundred. */
const MENU: readonly { agent: AgentBrandId; name: string; reach: number }[] = [
  { agent: "claude-code", name: "Claude Code", reach: 43 },
  { agent: "codex", name: "Codex", reach: 30 },
  { agent: "cursor", name: "Cursor", reach: 38 },
  { agent: "opencode", name: "OpenCode", reach: 38.5 },
  { agent: "pi", name: "Pi", reach: 28.5 },
];

/** The ring round a name, in a box that each row stretches to its own. */
const ringed = (drawn = 1, take = 0) => ring([60, 24], 54, 21, { width: 5, seed: 33, take, drawn });
/** How long the hand takes to draw it, in seconds. */
const RINGED = 0.45;

/**
 * A chat, and the menu that says which agent takes its next turn. Choosing one draws a ring round
 * it and hands the chat over. Once the scene is well on screen the hand does it once by itself,
 * with Codex. The menu's rows are radios over its photograph, so without scripts, or where motion
 * is not welcome, choosing works just the same and the ring is simply there.
 */
export function Handoff() {
  const scene = useRef<HTMLDivElement>(null);
  const draws = useRef<() => void>(undefined);
  const reduced = useReducedMotion();
  const near = useInView(scene, { threshold: 0.5 });

  useEffect(() => {
    const node = scene.current;
    const mark = node?.querySelector("#handoff-ring");
    if (!node || !mark || reduced || typeof IntersectionObserver === "undefined") return;
    /** Since the hand set out. It has not yet before 0. */
    let time = -1;
    const clock = drawings(node, (passed) => {
      if (time < 0) return 0;
      time += passed;
      mark.setAttribute("d", ringed(clamp(time / RINGED), takeAt(time)));
      node.setAttribute("data-live", "");
      return time < RINGED ? ONES : 0;
    });
    draws.current = () => {
      time = 0;
      clock.wake();
    };
    return () => {
      clock.stop();
      draws.current = undefined;
      mark.setAttribute("d", ringed());
    };
  }, [reduced]);

  useEffect(() => {
    if (!near || reduced) return;
    const timer = setTimeout(() => {
      if (!scene.current?.hasAttribute("data-live")) draws.current?.();
    }, 700);
    return () => clearTimeout(timer);
  }, [near, reduced]);

  return (
    <div className="story-media handoff" id="handoff" ref={scene}>
      <div className="handoff-window before-after">
        <Shot
          name="handoff"
          detail="handoff-detail"
          alt="A chat in Ghost that Claude Code has answered."
          eager
        />
        <Shot
          name="handoff-codex"
          detail="handoff-codex-detail"
          alt="The same chat with its next turn handed on. Preview the handoff or undo it before sending."
        />
        {(["cursor", "opencode", "pi"] as const).map((agent) => (
          <Shot
            key={agent}
            className="handoff-foot"
            name={`handoff-${agent}`}
            detail={`handoff-${agent}-detail`}
            alt=""
          />
        ))}
      </div>
      <div className="handoff-menu" role="radiogroup" aria-label="Who takes the next turn">
        <Shot name="picker" alt="" />
        <svg className="handoff-hand" aria-hidden="true">
          <path id="handoff-ring" d={ringed()} />
        </svg>
        {MENU.map(({ agent, name, reach }, index) => (
          <label key={agent} style={{ "--i": index, "--reach": `${reach}%` } as CSSProperties}>
            <input
              type="radio"
              name="next"
              value={agent}
              defaultChecked={agent === "codex"}
              onChange={() => draws.current?.()}
            />
            <span className="sr-only">{name}</span>
            <svg viewBox="0 0 120 48" preserveAspectRatio="none" aria-hidden="true">
              <use href="#handoff-ring" />
            </svg>
          </label>
        ))}
      </div>
    </div>
  );
}
