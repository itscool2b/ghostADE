/**
 * What the window asks before Ghost closes, over a preview (`&quit`, `&quit=<case>`): synthetic, so
 * no native shell is asked anything.
 *
 * - `&quit`: two chats work, a terminal is open and a dev server runs.
 * - `&quit=finishing`: Ghost waits for a commit.
 * - `&quit=saving`: an update waits until everything is saved, which nothing can hurry.
 *
 * `window.quitPreview.say(question)` gives the question that stands new words, `done()` takes it
 * off the screen as Rust does once nobody waits for the answer, and `calls()` lists what the page
 * told Rust.
 */
import { createRoot } from "react-dom/client";
import { QuitQuestionHost } from "../components/QuitQuestionDialog";
import { type QuitQuestion, QuitQuestions } from "../lib/quitQuestion";

const KEEP = { token: "preview", keep: "Keep Ghost open" };
const CASES: Record<string, QuitQuestion> = {
  finishing: {
    ...KEEP,
    title: "Closing Ghost",
    message:
      "Finishing a commit in “Site”. Ghost closes as soon as it is done.\n\nIf you quit now, it may be left half done.",
    quit: "Quit now",
  },
  saving: {
    ...KEEP,
    title: "Restarting Ghost",
    message: "Your latest messages are not saved yet. Ghost restarts as soon as they are.",
    quit: null,
  },
};
const QUESTION: QuitQuestion = {
  ...KEEP,
  title: "Quit Ghost?",
  message:
    "2 chats are working: “Fix the login flow” and “Docs”. Quitting stops them. What they wrote is kept; send a message to go on.\n\nA terminal of yours is open. Quitting closes it and ends what runs in it.\n\nA command an agent left running ends too: pnpm dev",
  quit: "Quit",
};

export function mountQuitPreview(): void {
  const first = CASES[new URLSearchParams(location.search).get("quit") ?? ""] ?? QUESTION;
  const calls: string[] = [];
  let ask: (question: QuitQuestion) => void = () => {};
  let done: (token: string) => void = () => {};
  const questions = new QuitQuestions({
    listen: (asked, over) => {
      ask = asked;
      done = over;
      const timer = setTimeout(() => ask(first), 0);
      return () => clearTimeout(timer);
    },
    shown: (token) => calls.push(`shown:${token}`),
    answer: (token, quit) => calls.push(`answer:${token}:${quit}`),
  });
  Object.assign(window, {
    quitPreview: {
      calls: () => [...calls],
      say: (question: Partial<QuitQuestion>) => ask({ ...first, ...question }),
      done: (token = first.token) => done(token),
    },
  });
  questions.start();
  const node = document.createElement("div");
  document.body.append(node);
  createRoot(node).render(<QuitQuestionHost questions={questions} />);
}
