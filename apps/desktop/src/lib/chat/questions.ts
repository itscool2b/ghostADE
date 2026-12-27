import type { UiAnswer, UiQuestion, UiQuestionAnswer } from "../../bindings";

/** Unsubmitted input stays local to the question card. No option is selected by default. */
export interface QuestionDraft {
  readonly selected: readonly number[];
  readonly text: string;
}

export type QuestionDrafts = ReadonlyMap<string, QuestionDraft>;

export const EMPTY_QUESTION_DRAFT: QuestionDraft = { selected: [], text: "" };

/**
 * Whether a choice says that none of the others is meant: Ghost's own, "None of these", and what
 * agents call theirs. "none-ls" and "None of the tests may fail" are choices like any other.
 */
export function saysNone(label: string): boolean {
  const none =
    /^(none|neither)( at all| for now| of (these|those|them|the above))?\.?( \(recommended\))?$/i;
  return none.test(label.trim());
}

/** What is chosen of several once one is picked, or let go. "None of these" stands by itself. */
export function toggled(
  labels: readonly string[],
  selected: readonly number[],
  index: number,
): number[] {
  if (selected.includes(index)) return selected.filter((one) => one !== index);
  const none = (one: number) => saysNone(labels[one] ?? "");
  return none(index) ? [index] : [...selected.filter((one) => !none(one)), index];
}

/** Radio choices replace free text; checkbox choices preserve the other selected answers. */
export function chooseQuestionOption(
  question: UiQuestion,
  draft: QuestionDraft,
  index: number,
): QuestionDraft {
  if (!Number.isInteger(index) || index < 0 || index >= question.options.length) return draft;
  if (!question.multi_select) return { selected: [index], text: "" };
  const labels = question.options.map(({ label }) => label);
  const selected = toggled(labels, draft.selected, index).sort((a, b) => a - b);
  const none = selected.includes(index) && saysNone(labels[index] ?? "");
  return { selected, text: none ? "" : draft.text };
}

/** A single-select free-text answer replaces its radio choice, and any replaces "None of these". */
export function writeQuestionText(
  question: UiQuestion,
  draft: QuestionDraft,
  text: string,
): QuestionDraft {
  if (!question.allow_free_text) return draft;
  if (!question.multi_select) return { selected: [], text };
  const others = draft.selected.filter((one) => !saysNone(question.options[one]?.label ?? ""));
  return { selected: text.trim() === "" ? draft.selected : others, text };
}

/** Form validation only; Rust validates the submitted answer against the pending request too. */
export function questionsAnswer(
  questions: readonly UiQuestion[],
  drafts: QuestionDrafts,
): Extract<UiAnswer, { type: "questions" }> | null {
  if (
    questions.length === 0 ||
    new Set(questions.map((question) => question.id)).size !== questions.length
  ) {
    return null;
  }
  const answers: UiQuestionAnswer[] = [];
  for (const question of questions) {
    if (question.id.length === 0) return null;
    const draft = drafts.get(question.id) ?? EMPTY_QUESTION_DRAFT;
    const text = draft.text.trim().length === 0 ? null : draft.text;
    if (text !== null && !question.allow_free_text) return null;
    if (new Set(draft.selected).size !== draft.selected.length) return null;
    if (
      draft.selected.some(
        (index) => !Number.isInteger(index) || index < 0 || index >= question.options.length,
      )
    ) {
      return null;
    }
    const count = draft.selected.length + Number(text !== null);
    if (count === 0 || (!question.multi_select && count !== 1)) return null;
    answers.push({
      question_id: question.id,
      selected: [...draft.selected].sort((a, b) => a - b),
      text,
    });
  }
  return { type: "questions", answers };
}
