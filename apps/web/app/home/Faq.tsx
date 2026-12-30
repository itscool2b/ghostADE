import { AGENT_NAMES } from "../agents";
import { FREE_FOR_NOW } from "../remote-access";
import { Arrow, Disclosure } from "../ui";
import { keepSummary } from "./disclosures";
import { PLANS } from "./Subscriptions";

const list = (names: readonly string[], last: "and" | "or") =>
  `${names.slice(0, -1).join(", ")} ${last} ${names.at(-1) ?? ""}`;
const plans = list(
  PLANS.map(({ name }) => name),
  "or",
);

type Question = { question: string; answer: string };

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
          "Yes. The desktop app is free and MIT licensed. You only need a Ghost account for remote access.",
      },
      {
        question: "Can I use my own subscription?",
        answer: `Yes. Sign in through your agent to use an existing ${plans} plan.`,
      },
      {
        question: "Is remote access free?",
        answer: `${FREE_FOR_NOW} Create a free account in Settings under Remote access.`,
      },
      {
        question: "Do I have to choose a folder first?",
        answer:
          "No. Start a chat and Ghost gives it a folder of its own. Move it into a project whenever you want.",
      },
      {
        question: "Can I bring my old chats with me?",
        answer:
          "Open Settings, then Chats and Import chats. Choose which conversations to bring in from agents on this computer. Your originals stay where they are.",
      },
      {
        question: "Which systems are supported?",
        answer:
          "Windows 10 or newer on x64 and ARM64, macOS 13.3 or newer on Apple silicon and Intel, and x64 Linux (Ubuntu 22.04, Debian 12, Fedora 36 or newer).",
      },
    ],
  },
  {
    title: "Working with agents",
    questions: [
      {
        question: "Which agents can I use?",
        answer: `${list(AGENT_NAMES, "and")}. Each one runs through its own harness.`,
      },
      {
        question: "Can my assistant use Ghost?",
        answer:
          "Yes. In Settings, open Remote access and choose Bots. Pick Grok Bot, Muse, Instinct, Hermes or OpenClaw and copy the instructions on the card. Choose the projects and actions it can use. You can pause or remove the link at any time.",
      },
      {
        question: "Does Fast mode cost more?",
        answer:
          "It can. The agent and model determine the price. When a faster speed is available, open the model menu to check what changes before you switch.",
      },
      {
        question: "Can I ask a question without steering the agent?",
        answer:
          "Open Side chat. It reads the conversation and answers with the model you choose. It can’t edit files. You decide whether to send anything back to the main chat.",
      },
      {
        question: "Can I work offline?",
        answer:
          "You can open local projects and chats offline. Agents may need a connection to their own services.",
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
          "Each agent handles its own sign-in. If you add another Claude account, Ghost stores its token in your operating system’s secure storage and passes it to Claude Code when you use that account.",
      },
      {
        question: "What can agents do in my project?",
        answer:
          "Allow or deny commands from your computer or phone. Full access skips approval. Ghost seals project secrets locally, but agents in that project can read them even when the transcript hides them. Add only what they need.",
      },
      {
        question: "Does Ghost sync or upload my work?",
        answer:
          "Projects and chats stay on your computer. Your Ghost account holds your email, connected computers and plan. Remote sessions use end-to-end encryption between paired devices. The relay can read assistant calls that pass through it. Agents still send requests to their own services.",
      },
    ],
  },
];

export function Faq() {
  return (
    <section className="wrap faq" id="faq" aria-labelledby="faq-title">
      <h2 id="faq-title" className="title">
        Frequently asked questions
      </h2>
      <div className="faq-list">
        {groups.map(({ title, questions, link }, groupIndex) => (
          <div className="faq-group" id={link ? "trust" : undefined} key={title}>
            <div className="faq-subhead">
              <h3>{title}</h3>
              {link ? (
                <a className="text-link" href={link.href}>
                  {link.text} <Arrow />
                </a>
              ) : null}
            </div>
            <div className="faq-items">
              {questions.map(({ question, answer }, index) => (
                <Disclosure
                  className="faq-item"
                  name="faq"
                  key={question}
                  open={groupIndex === 0 && index === 0}
                  summary={<span className="faq-question">{question}</span>}
                  onActivate={keepSummary}
                >
                  <p className="faq-answer">{answer}</p>
                </Disclosure>
              ))}
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}
