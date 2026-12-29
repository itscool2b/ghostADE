import { AGENT_BRANDS, type AgentBrandId } from "@ghost/ui";
import { Fragment, useRef } from "react";
import { useScrollEntrance } from "../motion";
import { keys } from "./Chapters";
import { Glyph } from "./Glyph";

/** Different continuations of one plan. Only the recipient's turn changes. */
const TURNS = {
  "claude-code": {
    ask: "Start with the keyboard shortcut.",
    answer: "I wired up the command menu on Mac and Windows.",
    file: "shortcuts.ts",
    lines: ['bind("⌘K", openMenu)', 'bind("Ctrl+K", openMenu)'],
  },
  codex: {
    ask: "Make Escape close the menu.",
    answer: "Escape now closes the menu and restores focus to the editor.",
    file: "commands.ts",
    lines: ['bind("Escape", () => {', "  closeMenu()", "  editor.focus()", "})"],
  },
  cursor: {
    ask: "Test the shortcut from the plan.",
    answer: "The new test checks that the shortcut opens the menu.",
    file: "shortcuts.test.ts",
    lines: ['await press("Meta+k")', "expect(menu).toBeVisible()"],
  },
  grok: {
    ask: "Show a hint next to the menu.",
    answer: "The hint now matches the shortcut for your platform.",
    file: "Menu.tsx",
    lines: ["const hint = isMac", '  ? "⌘K" : "Ctrl+K"', "<kbd>{hint}</kbd>"],
  },
  opencode: {
    ask: "Focus search when the menu opens.",
    answer: "You can start typing as soon as the menu opens.",
    file: "commands.ts",
    lines: ["menu.showModal()", "search.focus()"],
  },
  antigravity: {
    ask: "Add the shortcut to the help page.",
    answer: "I added both keyboard shortcuts to the guide.",
    file: "shortcuts.md",
    lines: ["## Open the command menu", "Mac: ⌘K", "Windows: Ctrl+K"],
  },
  pi: {
    ask: "Handle the shortcut on Linux too.",
    answer: "Linux now uses the same binding as Windows.",
    file: "shortcuts.ts",
    lines: ["const key = isMac", '  ? "⌘K" : "Ctrl+K"', "bind(key, openMenu)"],
  },
  "oh-my-pi": {
    ask: "Keep the shortcut out of text fields.",
    answer: "The shortcut leaves text input alone while you type.",
    file: "shortcuts.ts",
    lines: ["if (isTextInput(target)) {", "  return", "}"],
  },
  hermes: {
    ask: "Check the Windows shortcut too.",
    answer: "I added a test for opening the menu with Ctrl+K.",
    file: "shortcuts.test.ts",
    lines: ['await press("Control+k")', "expect(menu).toBeVisible()"],
  },
} as const;

const AGENTS = Object.keys(TURNS) as (keyof typeof TURNS)[];

function Mark({ id }: { id: AgentBrandId }) {
  return (
    <svg width="24" height="24" aria-hidden="true" focusable="false">
      <use href={`#agent-logo-${id}`} />
    </svg>
  );
}

function Handoff({ id }: { id: keyof typeof TURNS }) {
  const from = id === "codex" ? "claude-code" : "codex";
  const source = AGENT_BRANDS[from].name;
  const recipient = AGENT_BRANDS[id].name;
  const turn = TURNS[id];
  return (
    <figure className="agent-preview" id={`agent-${id}`}>
      <div className="handoff-plan" aria-hidden="true">
        <Mark id={from} />
        <span>{source}’s plan</span>
        <strong>Command menu</strong>
        <ul>
          <li>
            <Glyph name="command" /> Bind the shortcut
          </li>
          <li>
            <Glyph name="panel" /> Update the menu
          </li>
          <li>
            <Glyph name="terminal" /> Test both platforms
          </li>
        </ul>
      </div>
      <div className="handoff-chat" data-brand={id} aria-hidden="true">
        <div className="handoff-bar">
          <Glyph name="panel" /> Command menu <Glyph name="chevron" />
          <Glyph name="compose" />
        </div>
        <div className="handoff-context">
          <Mark id={from} /> {source} <Glyph name="right" /> <Mark id={id} /> {recipient}
        </div>
        <p className="handoff-ask">{turn.ask}</p>
        <div className="handoff-answer">
          <strong>
            <Mark id={id} /> {recipient}
          </strong>
          <p>{turn.answer}</p>
          <div className="handoff-diff">
            <span>
              <Glyph name="file" /> {turn.file}
            </span>
            {turn.lines.map((line) => (
              <code key={line}>{line}</code>
            ))}
          </div>
        </div>
        <div className="handoff-compose">
          Message {recipient}
          <Glyph name="up" />
        </div>
      </div>
      <figcaption className="sr-only">
        {recipient} picks up {source}’s command menu plan. {turn.ask} {turn.answer}
      </figcaption>
    </figure>
  );
}

/** The native radio and its matching conversation work before hydration too. */
export function Agents() {
  const previews = useRef<HTMLDivElement>(null);
  useScrollEntrance(previews);
  return (
    <section className="agents wrap" id="agents" aria-labelledby="agents-title">
      <span className="chapter-anchor" id="all-agents" />
      <span className="chapter-anchor" id="handoff" />
      <span className="chapter-anchor" id="switching" />
      <h2 className="title" id="agents-title" data-reveal="rise">
        Switch agents without
        <br /> starting over
      </h2>
      <div
        ref={previews}
        className="agents-grid"
        role="radiogroup"
        aria-label="Agents Ghost runs"
        {...keys}
      >
        <div className="agents-intro">
          <p className="heading">
            One agent planned a shortcut for the command menu. Choose who takes over.
          </p>
          <p>Continue with</p>
        </div>
        {AGENTS.map((id, index) => (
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
                <Mark id={id} />
              </span>
              {AGENT_BRANDS[id].name}
            </label>
            <Handoff id={id} />
          </Fragment>
        ))}
      </div>
    </section>
  );
}
