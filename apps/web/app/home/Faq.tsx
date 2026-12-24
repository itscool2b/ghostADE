import { type SyntheticEvent, useRef } from "react";
import { AGENT_NAMES } from "../agents";
import { FREE_FOR_NOW } from "../remote-access";
import { Arrow, Disclosure } from "../ui";
import { keepSummary } from "./disclosures";
import { AGENTS, SpriteMark } from "./Sprite";
import { PLANS } from "./Subscriptions";
import { hop, Perch, watch } from "./Thread";

const list = (names: readonly string[], last: "and" | "or") =>
  `${names.slice(0, -1).join(", ")} ${last} ${names.at(-1) ?? ""}`;
const plans = list(
  PLANS.map(({ name }) => name),
  "or",
);

type Question = { question: string; answer: string; agents?: boolean };

const groups: readonly { title: string; questions: Question[] }[] = [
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

/** How long the questions are still moving once one has opened and another closed, in ms. */
const SETTLES = 500;
/** How long the ghost reads the answer, in seconds. */
const READS = 1.8;

export function Faq() {
  const list = useRef<HTMLDivElement>(null);
  /** The ghost goes to the question that was opened, wherever that comes to stand, and reads. */
  const read = (event: SyntheticEvent<HTMLDetailsElement>) => {
    const item = event.currentTarget;
    const box = list.current;
    const perch = box?.querySelector("[data-perch]");
    if (!item.open || !box || !perch) return;
    const until = performance.now() + SETTLES;
    const beside = () => {
      if (!item.open) return;
      box.style.setProperty("--at", `${item.offsetTop}px`);
      if (performance.now() < until) requestAnimationFrame(beside);
    };
    beside();
    hop(perch);
    watch(item, READS);
  };
  return (
    <section className="wrap faq" id="faq" aria-labelledby="faq-title">
      <div className="faq-heading">
        <h2 id="faq-title" className="title">
          Frequently asked questions
        </h2>
        <a className="text-link" href="/privacy">
          Read the privacy notice <Arrow />
        </a>
      </div>
      <div className="faq-list" ref={list}>
        <Perch className="faq-ghost" />
        {groups.map(({ title, questions }, groupIndex) => (
          <div className="faq-group" key={title}>
            <h3 className="heading">{title}</h3>
            {questions.map((item, index) => (
              <Disclosure
                className="faq-item"
                name="faq"
                key={item.question}
                open={groupIndex === 0 && index === 0}
                summary={<span className="faq-question">{item.question}</span>}
                onActivate={keepSummary}
                onToggle={read}
              >
                <div className="faq-answer">
                  <p>{item.answer}</p>
                  {/* The answer names every agent; the marks beside it are decorative. */}
                  {item.agents ? (
                    <span className="faq-agents" aria-hidden="true">
                      {AGENTS.map((agent) => (
                        <SpriteMark key={agent} agent={agent} size={22} />
                      ))}
                    </span>
                  ) : null}
                </div>
              </Disclosure>
            ))}
          </div>
        ))}
      </div>
    </section>
  );
}
