import GhostMarks
import GhostTranscript
import GhostWire
import SwiftUI

/// "Waiting on you": the dot in the theme's accent, the words in ink.
struct WaitingLine: View {
    @Environment(\.style) private var style
    var words = "Waiting on you"

    var body: some View {
        HStack(spacing: 8) {
            Circle().fill(style.accentLine).frame(width: 7, height: 7)
            Text(words).ghostFont(.ui(13, weight: .medium)).foregroundStyle(style.fg1)
        }
        .accessibilityElement(children: .combine)
    }
}

/// What an agent asks before a tool runs. Waiting: one raised card, "Waiting on you", all it would act
/// on, and the agent's own choices. Closed: one line that says what became of it, then what it was for.
struct PermissionCard: View {
    @Environment(AppModel.self) private var model
    @Environment(\.style) private var style
    let card: PermissionItem
    let chat: ChatStore
    @State private var answering: String?

    var body: some View {
        if let resolution = card.resolution {
            ClosedRequest(card: card, words: permissionResolutionLabel(resolution, options: card.request.options))
        } else {
            VStack(alignment: .leading, spacing: 10) {
                WaitingLine()
                AskedView(request: card.request)
                if card.request.options.isEmpty {
                    choice(nil, label: "Decline", prominent: false)
                } else {
                    VStack(spacing: 8) {
                        ForEach(card.request.options) { option in
                            // Allow once acts, as on the desktop; Always allow and the refusals are glass.
                            choice(option.optionId, label: seen(option.label), prominent: option.kind == .allowOnce)
                        }
                    }
                }
            }
            .padding(14)
            .askingCard()
            .accessibilityElement(children: .contain)
            .accessibilityLabel("The agent asks for permission")
        }
    }

    private func choice(_ option: String?, label: String, prominent: Bool) -> some View {
        Button {
            Task {
                let rejects = card.request.options.rejects(option)
                if !rejects, model.settings.faceIdToApprove, !(await Authenticator.confirm("Allow what the agent asks")) {
                    return
                }
                answering = option ?? "decline"
                await chat.permission(card.request.requestId, option: option)
                answering = nil
            }
        } label: {
            HStack {
                if answering == (option ?? "decline") { ProgressView() }
                // As long as the rule it names: read whole, over as many lines as it takes.
                Text(label).multilineTextAlignment(.center)
            }
            .ghostFont(.ui(15, weight: .medium))
            .onButton(filled: prominent)
            .frame(maxWidth: .infinity, minHeight: 28)
        }
        .answerStyle(acts: prominent)
        .answerShape()
        // Only the answers wait for the computer: what is asked can be read to its end without it.
        .disabled(answering != nil || !chat.ready)
        .sensoryFeedback(.impact(weight: .medium), trigger: answering)
    }
}

/// What an agent asks. Of several paragraphs the first is its heading, and what follows is text to read,
/// in the lines it was sent in.
private struct AskedWords: View {
    @Environment(\.style) private var style
    let words: String
    let font: GhostTextStyle
    /// What the paragraphs after the first are set in.
    var text = GhostTextStyle.prose

    var body: some View {
        let (asked, rest) = askedParts(words)
        if let rest {
            VStack(alignment: .leading, spacing: 8) {
                Text(asked).ghostFont(heading)
                Text(rest).ghostFont(text)
            }
            .foregroundStyle(style.fg1)
        } else if !asked.isEmpty {
            Text(asked).ghostFont(font).foregroundStyle(style.fg1)
        }
    }

    private var heading: GhostTextStyle {
        var heading = font
        heading.weight = .medium
        return heading
    }
}

/// What no longer waits for an answer, as one line among the steps around it: a symbol where a step has
/// its own, what became of it, then what was asked.
private struct ClosedLine: View {
    @Environment(\.style) private var style
    let symbol: String
    let words: AttributedString
    /// Whether it is open; nil where there is nothing more to it.
    var open: Bool?

    var body: some View {
        WorkLine(open: open) { Text(words) } mark: { Image(systemName: symbol) }
            .foregroundStyle(style.fg3)
    }
}

/// A request that no longer waits. It opens to all that was asked, unless its title says that.
private struct ClosedRequest: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let card: PermissionItem
    /// What became of it: the choice made, or who closed it.
    let words: String
    @Unfolds private var open

    var body: some View {
        let all = asked(card.request)
        let rows = AskedRows(card.request, all)
        // The code in the title names its own font, which redraws when the text size changes.
        let _ = dynamicTypeSize
        let line = ClosedLine(
            symbol: shield,
            words: AttributedString("\(words) · ") + titled(all.title) { $0.font = GhostFont.mono(12) },
            open: rows.isEmpty ? nil : open)
        VStack(alignment: .leading, spacing: 10) {
            if rows.isEmpty {
                line
            } else {
                Button {
                    $open.toggle()
                } label: {
                    line
                }
                .buttonStyle(.plain)
                .accessibilityHint(open ? "Hides what was asked" : "Shows what was asked")
                if open {
                    VStack(alignment: .leading, spacing: 10) { rows }.transition(.opacity)
                }
            }
        }
        .unfolds($open)
    }

    /// What became of it, where a step has its symbol.
    private var shield: String {
        switch outcome(card) {
        case .allowed: "checkmark.shield"
        case .refused: "xmark.shield"
        case .closed: "shield"
        }
    }
}

/// A question that no longer waits: its answer, or what became of it without one, then what was asked.
/// It opens to each part with the answer it got.
private struct ClosedQuestion: View {
    @Environment(\.style) private var style
    let settled: SettledQuestion
    @Unfolds private var open

    var body: some View {
        let line = ClosedLine(
            symbol: "questionmark.bubble",
            words: AttributedString(inOneLine("\(settled.words) · \(settled.title)")),
            open: isEmpty ? nil : open)
        VStack(alignment: .leading, spacing: 10) {
            if isEmpty {
                line
            } else {
                Button {
                    $open.toggle()
                } label: {
                    // An answer may be as long as a person typed it: it is read whole in what opens.
                    line.lineLimit(3)
                }
                .buttonStyle(.plain)
                .accessibilityHint(open ? "Hides what was asked" : "Shows what was asked")
                if open {
                    HStack(alignment: .top, spacing: 8) {
                        // The line's own gutter, so what opens begins under its words.
                        WorkMark { EmptyView() }
                        VStack(alignment: .leading, spacing: 10) { parts }
                    }
                    .transition(.opacity)
                }
            }
        }
        .unfolds($open)
    }

    private var isEmpty: Bool {
        settled.over == nil && settled.source == nil && settled.address == nil && settled.rows.isEmpty
    }

    @ViewBuilder private var parts: some View {
        if let over = settled.over { asked(over) }
        if let source = settled.source {
            Text("From the \(source) MCP server.").ghostFont(.meta).foregroundStyle(style.fg3)
        }
        if let address = settled.address {
            Text(address).ghostFont(.mono(12)).foregroundStyle(style.fg2).copyMenu(address)
        }
        ForEach(Array(settled.rows.enumerated()), id: \.offset) { _, row in
            // After several paragraphs the answer keeps its distance.
            VStack(alignment: .leading, spacing: askedParts(row.asked).rest == nil ? 2 : 8) {
                asked(row.asked)
                Text(row.answer ?? "No answer")
                    .ghostFont(.ui(14))
                    .foregroundStyle(row.answer == nil ? style.fg3 : style.fg2)
            }
            .accessibilityElement(children: .combine)
        }
    }

    private func asked(_ words: String) -> some View {
        AskedWords(words: words, font: .ui(14, weight: .medium), text: .ui(14))
    }
}

/// A question an agent or a tool asks: yes or no, one of several, words, or a set of questions. One that
/// only informs has nothing to answer.
struct QuestionCard: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let card: QuestionItem
    let chat: ChatStore
    @State private var text = ""
    @State private var drafts: [String: QuestionDraft] = [:]
    @State private var busy = false

    var body: some View {
        let prompt = askedPrompt(card.request.prompt)
        if case .notify(let message) = prompt {
            Text(message).ghostFont(.meta).foregroundStyle(style.fg3)
        } else if let resolution = card.resolution {
            ClosedQuestion(settled: settledQuestion(card.request.prompt, resolution))
        } else {
            VStack(alignment: .leading, spacing: 12) {
                WaitingLine()
                AskedWords(words: prompt.message, font: .prose)
                controls(prompt)
                Button {
                    send(nil)
                } label: {
                    Text("Dismiss").ghostFont(.ui(14)).foregroundStyle(style.fg3).fingerRoom()
                }
                .buttonStyle(.plain)
                .disabled(busy)
            }
            .padding(14)
            .askingCard()
            .disabled(!chat.ready)
        }
    }

    @ViewBuilder private func controls(_ prompt: UiPrompt) -> some View {
        switch prompt {
        case .confirm:
            HStack(spacing: 8) {
                answerButton("Yes", prominent: true) { send(.confirm(yes: true)) }
                answerButton("No", prominent: false) { send(.confirm(yes: false)) }
            }
        case .select(_, let options):
            VStack(spacing: 8) {
                ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                    answerButton(option, prominent: false) { send(.select(index: index)) }
                }
            }
        case .input(_, let placeholder):
            TextField(placeholder ?? "Your answer", text: $text, axis: .vertical)
                .ghostFont(.composer)
                .tint(style.accentLine)
                .padding(12)
                .background(style.control, in: .rect(cornerRadius: 14))
            answerButton("Answer", prominent: true) { send(.input(text: text)) }
                .disabled(text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        case .questions(_, let questions):
            ForEach(questions) { question in
                VStack(alignment: .leading, spacing: 8) {
                    AskedWords(words: question.question, font: .ui(15, weight: .medium))
                    ForEach(Array(question.options.enumerated()), id: \.offset) { index, option in
                        let chosen = drafts[question.id, default: emptyQuestionDraft].selected.contains(index)
                        Button {
                            drafts[question.id] = chooseQuestionOption(question, drafts[question.id, default: emptyQuestionDraft], index)
                        } label: {
                            HStack(alignment: .top, spacing: 10) {
                                Image(systemName: question.multiSelect
                                    ? (chosen ? "checkmark.square.fill" : "square")
                                    : (chosen ? "largecircle.fill.circle" : "circle"))
                                    .foregroundStyle(chosen ? style.accentLine : style.fg3)
                                    .accessibilityHidden(true)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(option.label).ghostFont(.chat).foregroundStyle(style.fg1)
                                    if !option.description.isEmpty {
                                        Text(option.description).ghostFont(.small).foregroundStyle(style.fg3)
                                    }
                                }
                            }
                            .choiceRow(chosen: chosen)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(chosen ? .isSelected : [])
                    }
                    if question.allowFreeText {
                        // Where nothing can be chosen, there is nothing else to say.
                        let hint = question.options.isEmpty
                            ? "Your answer" : dynamicTypeSize.hint("Something else", or: "Other")
                        TextField(hint, text: Binding(
                            get: { drafts[question.id, default: emptyQuestionDraft].text },
                            set: { drafts[question.id] = writeQuestionText(question, drafts[question.id, default: emptyQuestionDraft], $0) }))
                            .ghostFont(.chat)
                            .tint(style.accentLine)
                            .padding(12)
                            .background(style.control, in: .rect(cornerRadius: 14))
                    }
                }
            }
            let answer = questionsAnswer(questions, drafts)
            answerButton("Answer", prominent: true) { send(answer) }
                .disabled(answer == nil)
        case .form, .link, .unknown:
            Text("Answer this one on your computer, or dismiss it here.")
                .ghostFont(.meta)
                .foregroundStyle(style.fg3)
        case .notify:
            EmptyView()
        }
    }

    private func answerButton(_ title: String, prominent: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(title)
                .multilineTextAlignment(.center)
                .ghostFont(.ui(15, weight: .medium))
                .onButton(filled: prominent)
                .frame(maxWidth: .infinity, minHeight: 28)
        }
        .answerStyle(acts: prominent)
        .answerShape()
        .disabled(busy)
    }

    private func send(_ answer: UiAnswer?) {
        busy = true
        Task {
            await chat.answer(card.request.requestId, answer)
            busy = false
        }
    }
}
