import { AGENT_BRANDS, type AgentBrandId } from "@ghost/ui";
import { Ghost } from "@ghost/ui/graphite";
import { type PointerEvent, useRef, useState } from "react";
import { directoryId, GROUPS } from "../feature-catalog";
import { SectionLink } from "../ui";
import { Glyph, type GlyphName } from "./Glyph";
import { useNetworkMotion } from "./network-motion";
import { PLANS } from "./Subscriptions";

const SOURCES: readonly { agent: AgentBrandId; name: string }[] = [
  ...PLANS,
  { agent: "pi", name: "Provider" },
  { agent: "oh-my-pi", name: "/login" },
  { agent: "hermes", name: "Profile" },
];

const PATHS = {
  agents: ["flow", "Hand off a plan", "Pass a chat from one agent to the next."],
  projects: ["folder", "Share project context", "Keep instructions and memory across chats."],
  automation: ["fork", "Coordinate the team", "Split the work across separate branches."],
  tools: ["terminal", "Build beside the chat", "Run a server and inspect the page together."],
  review: ["changes", "Test the result", "Annotate the browser or try a mobile build."],
  remote: ["phone", "Check in from your phone", "Review a diff and answer approval requests."],
  preferences: ["sliders", "Set your defaults", "Keep your shortcuts and permission settings."],
} satisfies Record<(typeof GROUPS)[number]["id"], [GlyphName, string, string]>;

/** The paths terminate at the center of each row. Both halves reflow with the shared grid. */
function Traces({
  side,
  count,
  active,
}: {
  side: "sources" | "tools";
  count: number;
  active: number;
}) {
  return (
    <svg
      className={`network-lines ${side}`}
      viewBox="0 0 360 450"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {Array.from({ length: count }, (_, index) => {
        const y = (450 * (index + 0.5)) / count;
        const d = `M0 ${y} C 154 ${y}, 174 ${225 + (y - 225) * 0.12}, 305 ${225 + (y - 225) * 0.12} L 360 225`;
        return (
          <g key={y} className={index === active ? "current" : undefined}>
            <path d={d} />
            <path d={d} className="network-signal" pathLength="1" />
            <circle r="2.2" cx="3" cy={y} />
          </g>
        );
      })}
    </svg>
  );
}

function choose(agent: AgentBrandId) {
  document.getElementById(`pick-${agent}`)?.click();
}

export function Plans() {
  const stage = useRef<HTMLDivElement>(null);
  const replay = useNetworkMotion(stage);
  const [index, setIndex] = useState(0);
  const [route, setRoute] = useState(0);
  const touch = useRef<number | null>(null);
  const step = (delta: number) => setIndex((n) => (n + delta + SOURCES.length) % SOURCES.length);
  const start = (event: PointerEvent<HTMLDivElement>) => {
    if (
      !event.isPrimary ||
      event.pointerType === "mouse" ||
      (event.target instanceof Element && event.target.closest("button"))
    )
      return;
    touch.current = event.clientX;
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const finish = (event: PointerEvent<HTMLDivElement>) => {
    if (!event.isPrimary || touch.current === null) return;
    const distance = event.clientX - touch.current;
    touch.current = null;
    if (Math.abs(distance) > 38) step(distance > 0 ? -1 : 1);
  };
  const selected = SOURCES[index];
  if (!selected) return null;
  const { agent, name } = selected;
  const brand = AGENT_BRANDS[agent].name;
  return (
    <section className="plans" id="subscriptions" aria-labelledby="plans-title">
      <div className="wrap network" ref={stage}>
        <div className="network-header">
          <h2 className="title" id="plans-title">
            Nine agents.
            <br />
            One project.
          </h2>
          <p>
            Bring your own subscriptions. Your agents share project memory, tools and a place to
            review changes. Ghost is free and open source.
          </p>
        </div>
        <div className="network-map">
          <div className="network-sources">
            {SOURCES.map(({ agent: id, name: plan }, i) => (
              <SectionLink
                key={id}
                href="#agents"
                className={`network-agent${i === index ? " selected" : ""}`}
                onPointerEnter={(e) => {
                  if (e.pointerType === "mouse") setIndex(i);
                }}
                onFocus={() => setIndex(i)}
                onClick={() => {
                  setIndex(i);
                  choose(id);
                }}
              >
                <svg width="22" height="22" aria-hidden="true">
                  <use href={`#agent-logo-${id}`} />
                </svg>
                <span>{AGENT_BRANDS[id].name}</span>
                <span>{plan}</span>
              </SectionLink>
            ))}
          </div>
          <div
            className="network-canvas"
            data-brand={agent}
            onPointerDown={start}
            onPointerUp={finish}
            onPointerCancel={() => {
              touch.current = null;
            }}
          >
            <Traces side="sources" count={SOURCES.length} active={index} />
            <div className="network-core">
              <Ghost still />
              <button
                type="button"
                className="network-replay"
                onClick={() => replay.current()}
                aria-label="Replay the agent animation"
                title="Replay the agent animation"
              />
            </div>
            <Traces side="tools" count={GROUPS.length} active={route} />
          </div>
          <div className="network-ways">
            {GROUPS.map(({ id, entries }, i) => {
              const [icon, title, detail] = PATHS[id];
              return (
                <SectionLink
                  key={id}
                  className={`network-way${i === route ? " selected" : ""}`}
                  href={`#${directoryId(id)}`}
                  onPointerEnter={(e) => {
                    if (e.pointerType === "mouse") setRoute(i);
                  }}
                  onFocus={() => setRoute(i)}
                  onClick={() => setRoute(i)}
                >
                  <Glyph name={icon} />
                  <span>
                    <b>{title}</b>
                    <span>{detail}</span>
                  </span>
                  <span className="sr-only">{entries.length} features</span>
                  <Glyph name="right" />
                </SectionLink>
              );
            })}
          </div>
          <div className="network-selection">
            <button type="button" onClick={() => step(-1)} aria-label="Previous agent">
              <Glyph name="left" />
            </button>
            <button type="button" onClick={() => step(1)} aria-label="Next agent">
              <Glyph name="right" />
            </button>
            <span aria-live="polite" aria-atomic="true">
              <SectionLink href="#agents" onClick={() => choose(agent)}>
                <span className="network-provider">{name}</span>See {brand} in Ghost{" "}
                <Glyph name="right" />
              </SectionLink>
            </span>
          </div>
          <SectionLink href="#sections" className="network-all">
            Explore all {GROUPS.reduce((sum, group) => sum + group.entries.length, 0)} features{" "}
            <Glyph name="right" />
          </SectionLink>
        </div>
      </div>
    </section>
  );
}
