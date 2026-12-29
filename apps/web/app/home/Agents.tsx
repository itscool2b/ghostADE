import { AGENT_BRANDS, type AgentBrandId } from "@ghost/ui";
import { Fragment, useRef } from "react";
import { useScrollEntrance } from "../motion";
import { keys } from "./Chapters";
import { AgentTile } from "./Sprite";
import { PLANS } from "./Subscriptions";

interface Shown {
  id: AgentBrandId;
  task: string;
  caption: string;
  seen: string;
}

const AGENTS: readonly Shown[] = [
  {
    id: "claude-code",
    task: "Speed up the waveform",
    caption: "Review a change right under the answer.",
    seen: "Claude Code explains how it sped up a waveform and shows the file it changed.",
  },
  {
    id: "codex",
    task: "Plan the next change",
    caption: "Edit a plan before Codex starts work.",
    seen: "Codex proposes a four-step plan to accept or change.",
  },
  {
    id: "cursor",
    task: "Review the diff",
    caption: "See each edit line by line.",
    seen: "Cursor shows the old and new lines of a file in the chat.",
  },
  {
    id: "grok",
    task: "Fix the broken links",
    caption: "Check a command before it runs.",
    seen: "Grok Build has fixed fifteen links and asks for permission to run a command.",
  },
  {
    id: "opencode",
    task: "Start a dev server",
    caption: "Keep the dev server running below the chat.",
    seen: "OpenCode built a page. Its server runs in the terminal below the conversation.",
  },
  {
    id: "antigravity",
    task: "Map the import flow",
    caption: "Read a diagram directly in the reply.",
    seen: "Antigravity uses a diagram to explain what happens on import.",
  },
  {
    id: "pi",
    task: "Draft release notes",
    caption: "Queue your next two requests while Pi writes.",
    seen: "Pi is writing release notes with two more messages in the queue.",
  },
  {
    id: "oh-my-pi",
    task: "Add a play shortcut",
    caption: "Answer a question without leaving the chat.",
    seen: "oh-my-pi offers two keyboard shortcuts for play and pause.",
  },
  {
    id: "hermes",
    task: "Summarize feedback",
    caption: "Read a week of feedback in a single table.",
    seen: "Hermes groups feedback by topic and summarizes the requests.",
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

function entry(agent: AgentBrandId) {
  const plan = PLANS.find((each) => each.agent === agent)?.name;
  if (plan) return `Use your ${plan} plan.`;
  if (agent === "hermes") return "Use your Hermes profile.";
  if (agent === "oh-my-pi") return "Use /login in oh-my-pi.";
  return "Use Pi’s configured provider.";
}

/** The checked radio reveals its next sibling. No timer can take a selection away. */
export function Agents() {
  const previews = useRef<HTMLDivElement>(null);
  useScrollEntrance(previews);
  return (
    <section className="agents wrap" id="agents" aria-labelledby="agents-title">
      <span className="chapter-anchor" id="all-agents" />
      <span className="chapter-anchor" id="handoff" />
      <span className="chapter-anchor" id="switching" />
      <h2 className="title" id="agents-title" data-reveal="rise">
        Pick up where another
        <br /> agent left off
      </h2>
      <div
        ref={previews}
        className="agents-grid"
        role="radiogroup"
        aria-label="Agents Ghost runs"
        {...keys}
      >
        <p className="agents-intro heading">
          Plan with Codex, switch to Claude Code and keep the whole conversation in Ghost.
        </p>
        {AGENTS.map(({ id, task, caption, seen }, index) => (
          <Fragment key={id}>
            <label className="agent-choice" id={`name-${id}`}>
              <input
                className="sr-only"
                id={`pick-${id}`}
                type="radio"
                name="agent"
                value={id}
                defaultChecked={index === 0}
                aria-describedby={`agent-${id}`}
              />
              <span className="name-mark">
                <AgentTile agent={id} />
              </span>
              {AGENT_BRANDS[id].name}
            </label>
            <figure className="agent-preview" id={`agent-${id}`}>
              <div className="agent-brief" aria-hidden="true">
                <svg aria-hidden="true" width="64" height="64">
                  <use href={`#agent-logo-${id}`} />
                </svg>
                <span>{AGENT_BRANDS[id].name}</span>
                <p>{task}</p>
              </div>
              <picture>
                <source
                  media="(max-width: 599px)"
                  srcSet={picturesOf(id, TALL)}
                  sizes="min(100vw - 40px, 408px)"
                  {...TALL.size}
                />
                <img
                  src={`/product/agents/${id}-1200.webp`}
                  srcSet={picturesOf(id, WIDE)}
                  sizes="(max-width: 943px) min(100vw - 48px, 600px), min(45vw, 600px)"
                  {...WIDE.size}
                  alt={seen}
                  loading="lazy"
                  decoding="sync"
                  draggable={false}
                />
              </picture>
              <figcaption>
                <b>{entry(id)}</b> {caption}
              </figcaption>
            </figure>
          </Fragment>
        ))}
      </div>
    </section>
  );
}
