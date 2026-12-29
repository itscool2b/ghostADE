import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { type QuitChannel, type QuitQuestion, QuitQuestions } from "../lib/quitQuestion";
import { QuitQuestionContents, QuitQuestionHost } from "./QuitQuestionDialog";

const QUESTION: QuitQuestion = {
  token: "t1",
  title: "Quit Ghost?",
  message:
    "“Docs” is working. Quitting stops it.\n\nA terminal of yours is open. Quitting closes it and ends what runs in it.",
  quit: "Quit",
  keep: "Keep Ghost open",
};

/** A channel that records what the window tells Rust. */
function fakeChannel() {
  const sent: string[] = [];
  let ask: (question: QuitQuestion) => void = () => {};
  let done: (token: string) => void = () => {};
  const channel: QuitChannel = {
    listen: (asked, over) => {
      ask = asked;
      done = over;
      return () => {};
    },
    shown: (token) => sent.push(`shown:${token}`),
    answer: (token, quit) => sent.push(`answer:${token}:${quit}`),
  };
  return {
    channel,
    sent,
    ask: (question: QuitQuestion) => ask(question),
    done: (token: string) => done(token),
  };
}

describe("the quit question", () => {
  it("lists the facts, then Keep open first and the red explicit choice", () => {
    const html = renderToStaticMarkup(
      <QuitQuestionContents question={QUESTION} onAnswer={() => {}} />,
    );
    expect(html).toContain("<p>“Docs” is working. Quitting stops it.</p>");
    expect(html).toContain("<p>A terminal of yours is open. Quitting closes it");
    const keep = html.indexOf('data-testid="quit-keep"');
    const confirm = html.indexOf('data-testid="quit-confirm"');
    expect(keep).toBeGreaterThan(-1);
    expect(confirm).toBeGreaterThan(keep);
    expect(html).toMatch(/class="g-button g-button-danger" data-testid="quit-confirm">Quit</);
    expect(html).toMatch(/class="g-button" data-testid="quit-keep">Keep Ghost open</);
  });

  it("offers nothing that could be hurried where nothing can", () => {
    const html = renderToStaticMarkup(
      <QuitQuestionContents question={{ ...QUESTION, quit: null }} onAnswer={() => {}} />,
    );
    expect(html).toContain('data-testid="quit-keep"');
    expect(html).not.toContain("quit-confirm");
  });

  it("tells Rust it shows the question, then the one choice, once", () => {
    const fake = fakeChannel();
    const questions = new QuitQuestions(fake.channel);
    questions.start();
    expect(questions.getSnapshot()).toBeNull();
    questions.answer("t1", true);
    expect(fake.sent).toEqual([]);
    fake.ask(QUESTION);
    expect(questions.getSnapshot()).toEqual(QUESTION);
    questions.shown("other");
    questions.shown("t1");
    questions.answer("other", true);
    questions.answer("t1", false);
    questions.answer("t1", true);
    expect(fake.sent).toEqual(["shown:t1", "answer:t1:false"]);
    expect(questions.getSnapshot()).toBeNull();
  });

  it("lets a newer question replace an older one", () => {
    const fake = fakeChannel();
    const questions = new QuitQuestions(fake.channel);
    questions.start();
    fake.ask(QUESTION);
    fake.ask({ ...QUESTION, token: "t2" });
    questions.answer("t1", true);
    questions.answer("t2", true);
    expect(fake.sent).toEqual(["answer:t2:true"]);
  });

  it("takes new words where it stands, and goes once nobody waits for the answer", () => {
    const fake = fakeChannel();
    const questions = new QuitQuestions(fake.channel);
    questions.start();
    fake.ask(QUESTION);
    fake.ask({ ...QUESTION, message: "“Docs” is waiting for your answer." });
    expect(questions.getSnapshot()?.message).toBe("“Docs” is waiting for your answer.");
    fake.done("other");
    expect(questions.getSnapshot()).not.toBeNull();
    fake.done("t1");
    expect(questions.getSnapshot()).toBeNull();
    expect(fake.sent).toEqual([]);
  });

  it("does not come back with words that crossed the answer on their way", () => {
    const fake = fakeChannel();
    const questions = new QuitQuestions(fake.channel);
    questions.start();
    fake.ask(QUESTION);
    questions.answer("t1", false);
    fake.ask({ ...QUESTION, message: "“Docs” is waiting for your answer." });
    expect(questions.getSnapshot()).toBeNull();
    fake.ask({ ...QUESTION, token: "t2" });
    expect(questions.getSnapshot()?.token).toBe("t2");
  });

  it("shows nothing while no question is open", () => {
    const questions = new QuitQuestions(fakeChannel().channel);
    expect(renderToStaticMarkup(<QuitQuestionHost questions={questions} />)).toBe("");
  });
});
