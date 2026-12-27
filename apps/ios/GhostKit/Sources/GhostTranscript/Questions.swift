public import GhostWire

// A question card's grouped questions while they are answered (`questions.ts`). Unsubmitted input
// stays local to the card. No option is selected by default.

public struct QuestionDraft: Sendable, Hashable, Codable {
    public var selected: [Int]
    public var text: String

    public init(selected: [Int] = [], text: String = "") {
        self.selected = selected
        self.text = text
    }
}

public let emptyQuestionDraft = QuestionDraft()

/// Whether a choice says that none of the others is meant: Ghost's own, "None of these", and what agents
/// call theirs. "none-ls" and "None of the tests may fail" are choices like any other.
func saysNone(_ label: String) -> Bool {
    // `/^(none|neither)( at all| for now| of (these|those|them|the above))?\.?( \(recommended\))?$/i`
    var rest = JS.trim(label.units).map(JS.foldAscii)[...]
    func takes(_ words: [String]) -> Bool {
        guard let word = words.first(where: { rest.starts(with: $0.units) }) else { return false }
        rest = rest.dropFirst(word.utf16.count)
        return true
    }
    guard takes(["none", "neither"]) else { return false }
    _ = takes([" at all", " for now", " of these", " of those", " of them", " of the above"])
    _ = takes(["."])
    _ = takes([" (recommended)"])
    return rest.isEmpty
}

/// What is chosen of several once one is picked, or let go. "None of these" stands by itself.
func toggled(_ labels: [String], _ selected: [Int], _ index: Int) -> [Int] {
    if selected.contains(index) { return selected.filter { $0 != index } }
    func none(_ one: Int) -> Bool { labels.indices.contains(one) && saysNone(labels[one]) }
    return none(index) ? [index] : selected.filter { !none($0) } + [index]
}

/// Radio choices replace free text; checkbox choices preserve the other selected answers.
public func chooseQuestionOption(_ question: UiQuestion, _ draft: QuestionDraft, _ index: Int) -> QuestionDraft {
    if index < 0 || index >= question.options.count { return draft }
    if !question.multiSelect { return QuestionDraft(selected: [index], text: "") }
    let labels = question.options.map(\.label)
    let selected = toggled(labels, draft.selected, index).sorted()
    let none = selected.contains(index) && saysNone(labels[index])
    return QuestionDraft(selected: selected, text: none ? "" : draft.text)
}

/// A single-select free-text answer replaces its radio choice, and any replaces "None of these".
public func writeQuestionText(_ question: UiQuestion, _ draft: QuestionDraft, _ text: String) -> QuestionDraft {
    if !question.allowFreeText { return draft }
    if !question.multiSelect { return QuestionDraft(selected: [], text: text) }
    if JS.trim(text.units).isEmpty { return QuestionDraft(selected: draft.selected, text: text) }
    let labels = question.options.map(\.label)
    let others = draft.selected.filter { !labels.indices.contains($0) || !saysNone(labels[$0]) }
    return QuestionDraft(selected: others, text: text)
}

/// Form validation only; Rust validates the submitted answer against the pending request too.
/// Drafts are looked up by question id.
public func questionsAnswer(_ questions: [UiQuestion], _ drafts: [String: QuestionDraft]) -> UiAnswer? {
    if questions.isEmpty || ExactSet(questions.map(\.id)).count != questions.count { return nil }
    var answers: [UiQuestionAnswer] = []
    for question in questions {
        if question.id.isEmpty { return nil }
        let draft = drafts[question.id] ?? emptyQuestionDraft
        let text: String? = JS.trim(draft.text.units).isEmpty ? nil : draft.text
        if text != nil && !question.allowFreeText { return nil }
        if Set(draft.selected).count != draft.selected.count { return nil }
        if draft.selected.contains(where: { $0 < 0 || $0 >= question.options.count }) { return nil }
        let count = draft.selected.count + (text == nil ? 0 : 1)
        if count == 0 || (!question.multiSelect && count != 1) { return nil }
        answers.append(UiQuestionAnswer(questionId: question.id, selected: draft.selected.sorted(), text: text))
    }
    return .questions(answers: answers)
}
