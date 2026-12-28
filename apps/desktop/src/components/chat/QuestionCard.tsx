import { MessageCircleQuestionMark } from "lucide-react";
import { type ReactNode, useId, useMemo, useState } from "react";
import type { UiAnswer } from "../../bindings";
import { askedPrompt } from "../../lib/chat/asked";
import type { RequestState } from "../../lib/chat/chatStore";
import { type SettledQuestion, settledQuestion } from "../../lib/chat/present";
import type { QuestionItem } from "../../lib/chat/transcript";
import { AskedWords } from "./AskedWords";
import { FormAnswers, LinkAnswers, Source } from "./FormAnswers";
import { QuestionGroup } from "./QuestionGroup";
import { SettledRow } from "./SettledRow";

/**
 * An answer as `data-test-answer` carries it: `confirm:yes`, `confirm:no`, `select:<index>`,
 * `input:<text>`, `questions:<JSON answers>`, `form:<JSON values>` or `form:declined`, or
 * `dismissed` for none.
 */
export function answerMark(answer: UiAnswer | null): string {
  if (answer === null) return "dismissed";
  switch (answer.type) {
    case "confirm":
      return answer.yes ? "confirm:yes" : "confirm:no";
    case "select":
      return `select:${answer.index}`;
    case "input":
      return `input:${answer.text}`;
    case "questions":
      return `questions:${JSON.stringify(answer.answers)}`;
    case "form":
      return answer.accept ? `form:${JSON.stringify(answer.values)}` : "form:declined";
  }
}

/**
 * The agent asks the user something: Yes and No, one button per choice, or a text field and
 * Submit, with Dismiss. Never answered automatically. Once it is answered, or nobody waits for it
 * any more, it is one line that says so and opens to each question with its answer. One that only
 * informs (`notify`) has nothing to answer.
 */
export function QuestionCard({
  item,
  request,
  onRespond,
}: {
  readonly item: QuestionItem;
  readonly request: RequestState | undefined;
  /** `null` dismisses the question. */
  readonly onRespond: (answer: UiAnswer | null) => void;
}) {
  const prompt = useMemo(() => askedPrompt(item.request.prompt), [item.request.prompt]);
  const closed = item.resolution !== null || request?.gone === true;
  const busy = request?.busy === true;
  const marks = {
    "data-kind": "question",
    "data-resolved": closed,
    "data-testid": "item",
    "data-test-kind": "question",
    "data-test-request-id": item.request.request_id,
    "data-test-resolved-by": item.resolution?.by ?? "",
    "data-test-answer": item.resolution === null ? "" : answerMark(item.resolution.answer),
    "data-test-gone": String(request?.gone === true),
  };
  if (closed && prompt.type !== "notify") {
    const settled = settledQuestion(item.request.prompt, item.resolution);
    return (
      <div className="chat-settled" {...marks}>
        <SettledRow
          id={item.request.request_id}
          kind="question"
          icon={MessageCircleQuestionMark}
          words={settled.words}
          title={settled.title}
        >
          <Answered {...settled} />
        </SettledRow>
      </div>
    );
  }
  return (
    <div className="chat-block" data-notify={prompt.type === "notify" ? "" : undefined} {...marks}>
      <div className="chat-block-head">
        <span className="chat-block-title" data-testid="question-prompt">
          {prompt.type === "notify" ? prompt.message : <AskedWords words={prompt.message} />}
        </span>
      </div>
      {prompt.type === "notify" ? null : (
        <Answers
          key={item.request.request_id}
          prompt={prompt}
          busy={busy}
          failure={
            request?.error ? (
              <span role="alert" className="ui-error" data-testid="question-error">
                {request.error}
              </span>
            ) : null
          }
          onRespond={onRespond}
        />
      )}
    </div>
  );
}

/** All that was asked, each part with its answer. */
function Answered({ over, source, address, rows }: SettledQuestion) {
  return (
    <>
      {over === null ? null : (
        <p className="chat-block-title">
          <AskedWords words={over} />
        </p>
      )}
      <Source source={source} />
      {address === null ? null : <p className="chat-resolution ui-mono">{address}</p>}
      {rows.length > 0 ? (
        <dl className="chat-answered" data-testid="question-answers">
          {rows.map((row, at) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a question's parts are positional.
            <div key={at}>
              <dt>
                <AskedWords words={row.asked} />
              </dt>
              <dd data-none={row.answer === null ? "" : undefined}>{row.answer ?? "No answer"}</dd>
            </div>
          ))}
        </dl>
      ) : null}
    </>
  );
}

function Answers({
  prompt,
  busy,
  failure,
  onRespond,
}: {
  readonly prompt: Exclude<QuestionItem["request"]["prompt"], { type: "notify" }>;
  readonly busy: boolean;
  /** The last answer did not get through: said over the answers, where they are held in view. */
  readonly failure: ReactNode;
  readonly onRespond: (answer: UiAnswer | null) => void;
}) {
  const [text, setText] = useState("");
  const inputId = useId();
  const dismiss = (
    <button
      type="button"
      className="g-button g-button-ghost"
      data-testid="question-dismiss"
      disabled={busy}
      onClick={() => onRespond(null)}
    >
      Dismiss
    </button>
  );
  switch (prompt.type) {
    case "questions":
      return (
        <QuestionGroup
          questions={prompt.questions}
          busy={busy}
          failure={failure}
          onRespond={onRespond}
        />
      );
    case "form":
      return (
        <FormAnswers
          source={prompt.source}
          fields={prompt.fields}
          busy={busy}
          failure={failure}
          onRespond={onRespond}
        />
      );
    case "link":
      return (
        <LinkAnswers
          source={prompt.source}
          url={prompt.url}
          busy={busy}
          failure={failure}
          onRespond={onRespond}
        />
      );
    case "confirm":
      return (
        <div className="ui-row chat-answers">
          {failure}
          <button
            type="button"
            className="g-button g-button-primary"
            data-testid="question-yes"
            disabled={busy}
            onClick={() => onRespond({ type: "confirm", yes: true })}
          >
            Yes
          </button>
          <button
            type="button"
            className="g-button"
            data-testid="question-no"
            disabled={busy}
            onClick={() => onRespond({ type: "confirm", yes: false })}
          >
            No
          </button>
          {dismiss}
        </div>
      );
    case "select":
      return (
        <div className="ui-row chat-answers">
          {failure}
          {prompt.options.map((option, index) => (
            <button
              // biome-ignore lint/suspicious/noArrayIndexKey: the answer is the choice's index.
              key={index}
              type="button"
              className="g-button"
              data-testid="question-choice"
              data-test-index={index}
              disabled={busy}
              onClick={() => onRespond({ type: "select", index })}
            >
              {option}
            </button>
          ))}
          {dismiss}
        </div>
      );
    case "input":
      return (
        <form
          className="ui-row chat-answers"
          onSubmit={(event) => {
            event.preventDefault();
            if (!busy) onRespond({ type: "input", text });
          }}
        >
          {failure}
          <label htmlFor={inputId} className="sr-only">
            Your answer
          </label>
          <input
            id={inputId}
            className="g-input"
            data-testid="question-input"
            value={text}
            placeholder={prompt.placeholder ?? ""}
            disabled={busy}
            onChange={(event) => setText(event.currentTarget.value)}
          />
          <button
            type="submit"
            className="g-button g-button-primary"
            data-testid="question-submit"
            disabled={busy}
          >
            Submit
          </button>
          {dismiss}
        </form>
      );
  }
}
