import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { useEffect, useRef, useState } from "react";
import { AGENT_NAMES } from "../agents";
import { useReducedMotion } from "../motion";
import { FREE_FOR_NOW } from "../remote-access";
import { Arrow, Disclosure } from "../ui";
import { keepSummary } from "./disclosures";
import { Sitter } from "./Sitter";
import { AGENTS, SpriteMark } from "./Sprite";
import { PLANS } from "./Subscriptions";

const list = (names: readonly string[], last: "and" | "or") =>
  `${names.slice(0, -1).join(", ")} ${last} ${names.at(-1) ?? ""}`;
const plans = list(
  PLANS.map(({ name }) => name),
  "or",
);

type Question = { question: string; answer: string; agents?: boolean };

interface Group {
  title: string;
  questions: Question[];
  /** Where there is more to read about it. */
  link?: { text: string; href: string };
}

const groups: readonly Group[] = [
  {
    title: "Getting started",
    questions: [
      {
        question: "Is Ghost free?",
        answer:
          "Yes. The desktop app is free, MIT licensed, and needs no account. Only remote access needs a free Ghost account.",
      },
      {
        question: "Can I use my own subscription?",
        answer: `Yes. Each agent signs in its own way, with the plan you already pay for: ${plans}. The desktop app adds nothing to the bill.`,
      },
      {
        question: "Is remote access free?",
        answer:
          FREE_FOR_NOW +
          " Create a free account in Settings under Remote access and confirm your email with a code. Everything else in Ghost stays free.",
      },
      {
        question: "Which systems are supported?",
        answer:
          "Windows 10 or newer on x64 and ARM64, macOS 13.3 or newer on Apple silicon and Intel, and Linux on x64: Ubuntu 22.04, Debian 12, Fedora 36 or newer.",
      },
    ],
  },
  {
    title: "Working with agents",
    questions: [
      {
        question: "Which agents does it run?",
        answer: `${list(AGENT_NAMES, "and")}, plus any agent that speaks the Agent Client Protocol. Each one runs through its own harness.`,
        agents: true,
      },
      {
        question: "Can my assistant use Ghost?",
        answer:
          "Yes. Link Grok Bot, Muse, Hermes, OpenClaw or another MCP assistant in Settings under Remote access. Ghost runs each task on its own branch, asks a second agent to review it and reports back to your assistant.",
      },
      {
        question: "Does it work offline?",
        answer:
          "Yes. Your projects and chats live on your computer. Agents may need a connection to their own services.",
      },
    ],
  },
  {
    title: "Privacy and security",
    link: { text: "Read the privacy notice", href: "/privacy" },
    questions: [
      {
        question: "Does Ghost see my agent logins?",
        answer:
          "No. Ghost never reads, stores or proxies agent credentials. Each agent signs in through its own flow and keeps its own keys.",
      },
      {
        question: "Can my agents use my project's secrets?",
        answer:
          "Yes. Ghost seals secrets locally and shares them only with chats in that project. Agents can read them even when the transcript hides them. Add only what they need.",
      },
      {
        question: "Does Ghost sync or upload my work?",
        answer:
          "No. Chats, projects and settings stay on your computer. A Ghost account holds your email address, the computers you connect and your plan, never your chats or code. Your agents still send what they need to their own services.",
      },
    ],
  },
];

/** How wide a window has room for the ghost beside an answer (faq.css). */
const BESIDE = "(min-width: 1024px)";
/** How long the ghost is on its way to an answer, in ms: from the title, and from another answer. */
const FROM_TITLE = 620;
const FROM_ANSWER = 180;
/** How long it reads, in seconds. */
const READS = 1.8;

/** The ghost beside the answer that was asked for. It pops up on the line under it, and reads. */
function Reader({ open, after }: { open: boolean; after: number }) {
  const box = useRef<HTMLSpanElement>(null);
  const ghost = useRef<GhostHandle>(null);
  useEffect(() => {
    if (!open) return;
    void ghost.current?.vanish(true);
    const timer = setTimeout(() => {
      const answer = box.current?.closest("details")?.querySelector(".faq-answer > p");
      void ghost.current?.appear();
      if (answer) ghost.current?.watch(answer, READS);
    }, after);
    return () => clearTimeout(timer);
  }, [open, after]);
  return (
    <span className="faq-reader" ref={box} aria-hidden="true">
      <Ghost ref={ghost} look />
    </span>
  );
}

export function Faq() {
  const reduced = useReducedMotion();
  /** The question somebody pressed, the one the ghost is at or on its way to, and all it has been to. */
  const pressed = useRef<string>(undefined);
  const [at, setAt] = useState<{ readonly question: string; readonly after: number }>();
  const [seen, setSeen] = useState<readonly string[]>([]);
  const turned = (question: string, open: boolean) => {
    if (!open) {
      // Another one that opened has the ghost by then, so it does not go back to the title first.
      setTimeout(() => setAt((was) => (was?.question === question ? undefined : was)), 60);
      return;
    }
    if (pressed.current !== question || reduced || !window.matchMedia(BESIDE).matches) return;
    pressed.current = undefined;
    setSeen((was) => (was.includes(question) ? was : [...was, question]));
    setAt((was) => ({ question, after: was ? FROM_ANSWER : FROM_TITLE }));
  };
  return (
    <section className="wrap faq" id="faq" aria-labelledby="faq-title">
      <div className="line-head faq-head">
        <h2 id="faq-title" className="title">
          Frequently asked questions
        </h2>
        <Sitter className="line-ghost faq-ghost" away={at !== undefined} />
      </div>
      <div className="faq-list">
        {groups.map(({ title, questions, link }, groupIndex) => (
          <div className="faq-group" key={title}>
            <h3>{title}</h3>
            <div className="faq-items">
              {questions.map((item, index) => (
                <Disclosure
                  className="faq-item"
                  name="faq"
                  key={item.question}
                  open={groupIndex === 0 && index === 0}
                  summary={
                    <>
                      <span className="faq-question">{item.question}</span>
                      {seen.includes(item.question) ? (
                        <Reader open={at?.question === item.question} after={at?.after ?? 0} />
                      ) : null}
                    </>
                  }
                  onActivate={(summary) => {
                    pressed.current = item.question;
                    keepSummary(summary);
                  }}
                  onToggle={(event) => turned(item.question, event.currentTarget.open)}
                >
                  <div className="faq-answer">
                    <p>{item.answer}</p>
                    {/* The answer names every agent; the marks beside it are decorative. */}
                    {item.agents ? (
                      <span className="faq-agents" aria-hidden="true">
                        {AGENTS.map((agent) => (
                          <SpriteMark key={agent} agent={agent} size={24} />
                        ))}
                      </span>
                    ) : null}
                  </div>
                </Disclosure>
              ))}
            </div>
            {link ? (
              <a className="text-link" href={link.href}>
                {link.text} <Arrow />
              </a>
            ) : null}
          </div>
        ))}
      </div>
    </section>
  );
}
