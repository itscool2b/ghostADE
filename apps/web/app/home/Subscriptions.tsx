import type { AgentBrandId } from "@ghost/ui";
import { type CSSProperties, useEffect, useRef, useState } from "react";
import { useInView, usePageVisible, useReducedMotion } from "../motion";
import { AgentTile } from "./Sprite";

/**
 * The plan each agent signs in with, by the name its maker sells it under. Where each maker says so
 * is in docs/design/checkpoint-2026-12-22-site.md.
 */
export const PLANS: readonly { agent: AgentBrandId; name: string }[] = [
  { agent: "claude-code", name: "Claude" },
  { agent: "codex", name: "ChatGPT" },
  { agent: "cursor", name: "Cursor" },
  { agent: "grok", name: "SuperGrok" },
  { agent: "antigravity", name: "Google AI" },
  { agent: "opencode", name: "OpenCode Go" },
];

/** How long a plan stands before the next one rolls in. */
const STAND_MS = 2600;
/** The first one waits for the opening to have come to rest. */
const FIRST_MS = 1900;
/** The slot closed: the sentence on its own. */
const CLOSED = { now: -1, past: -1 };

/**
 * "Bring your own subscription.", with a slot in it that rolls through the plans people already
 * pay for, letter by letter. It holds while the pointer rests on it, while it is offscreen and in a
 * hidden tab. Without scripts, or where motion is not welcome, the sentence stands on its own;
 * a screen reader always gets it once, with every plan named. `onRoll` hears each change, and where.
 */
export function Subscriptions({ onRoll }: { onRoll: (line: Element) => void }) {
  const line = useRef<HTMLParagraphElement>(null);
  const [rolled, setRolled] = useState(CLOSED);
  const [held, setHeld] = useState(false);
  const reduced = useReducedMotion();
  const visible = usePageVisible();
  const inView = useInView(line);
  const rolling = !reduced && visible && inView && !held;
  const { now, past } = reduced ? CLOSED : rolled;

  useEffect(() => {
    if (!rolling) return;
    const timer = setTimeout(
      () => {
        setRolled({ now: (now + 1) % PLANS.length, past: now });
        if (line.current) onRoll(line.current);
      },
      now < 0 ? FIRST_MS : STAND_MS,
    );
    return () => clearTimeout(timer);
  }, [rolling, now, onRoll]);

  // The rest of the sentence makes room for the plan. In em, so it holds when the type resizes.
  useEffect(() => {
    const node = line.current;
    if (!node) return;
    const name = node.querySelectorAll<HTMLElement>(".plan")[now];
    const size = Number.parseFloat(getComputedStyle(node).fontSize);
    const room = name ? name.offsetWidth / size : 0;
    const before = Number.parseFloat(node.style.getPropertyValue("--room")) || 0;
    node.toggleAttribute("data-closing", room < before);
    node.style.setProperty("--room", `${room.toFixed(3)}em`);
  }, [now]);

  return (
    <p
      className="byo"
      ref={line}
      onPointerEnter={(event) => setHeld(event.pointerType === "mouse")}
      onPointerLeave={() => setHeld(false)}
    >
      <span className="sr-only">
        Bring your own subscription: {PLANS.map(({ name }) => name).join(", ")}.
      </span>
      <span className="byo-lead" aria-hidden="true">
        Bring your own
      </span>
      <span className="byo-slot" aria-hidden="true">
        {PLANS.map(({ agent, name }, index) => (
          <span
            className="plan"
            key={agent}
            data-now={index === now ? "" : undefined}
            data-past={index === past ? "" : undefined}
          >
            <span className="plan-mark">
              <AgentTile agent={agent} />
            </span>
            {[...name].map((letter, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a name's letters never move.
              <span key={at} style={{ "--i": at + 1 } as CSSProperties}>
                {letter}
              </span>
            ))}
          </span>
        ))}
        <span className="byo-rest">subscription.</span>
      </span>
    </p>
  );
}
