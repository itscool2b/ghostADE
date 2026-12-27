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
struct AskedWords: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let words: String
    let font: GhostTextStyle
    /// What the paragraphs after the first are set in.
    var text = GhostTextStyle.prose
    /// It may be left without an answer, and says so.
    var optional = false

    var body: some View {
        let (asked, rest) = askedParts(words)
        if let rest {
            VStack(alignment: .leading, spacing: 8) {
                Text(head(asked)).ghostFont(heading)
                Text(rest).ghostFont(text)
            }
            .foregroundStyle(style.fg1)
        } else if !asked.isEmpty {
            Text(head(asked)).ghostFont(font).foregroundStyle(style.fg1)
        }
    }

    private var heading: GhostTextStyle {
        var heading = font
        heading.weight = .medium
        return heading
    }

    private func head(_ asked: String) -> AttributedString {
        // What it adds names its own font, which redraws when the text size changes.
        let _ = dynamicTypeSize
        var head = AttributedString(asked)
        guard optional else { return head }
        var may = AttributedString(" (optional)")
        may.font = GhostFont.ui(font.size, relativeTo: font.relativeTo)
        may.foregroundColor = style.fg3
        head.append(may)
        return head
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

/// A question an agent or a tool asks: yes or no, one of several, words, a set of questions or a whole form.
/// One that only informs has nothing to answer.
struct QuestionCard: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(ChatList.self) private var list: ChatList?
    let card: QuestionItem
    let chat: ChatStore
    @State private var text = ""
    @State private var drafts: [String: QuestionDraft] = [:]
    @State private var busy = false
    @State private var places = FieldPlaces()
    @FocusState private var focus: String?

    /// Only the answers wait for the computer: what is asked can be read and filled in without it, and a field
    /// that is off would give the keyboard away.
    private var resting: Bool { busy || !chat.ready }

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
                    focus = nil
                    send(nil)
                } label: {
                    Text("Dismiss").ghostFont(.ui(14)).foregroundStyle(style.fg3).fingerRoom()
                }
                .buttonStyle(.plain)
                .disabled(resting)
            }
            .padding(14)
            .askingCard()
            .fillsIn(card.request.requestId, written(prompt), $focus, places)
        }
    }

    /// What the keyboard writes into on this card, in its order; nil where there is nothing to fill in.
    private func written(_ prompt: UiPrompt) -> [String]? {
        switch prompt {
        case .input: [""]
        case .questions(_, let questions): questions.filter(\.allowFreeText).map(\.id)
        case .form(_, _, let fields): UiField.whole(fields)?.filter(\.isWritten).map(\.id)
        default: nil
        }
    }

    @ViewBuilder private func controls(_ prompt: UiPrompt) -> some View {
        switch prompt {
        case .confirm:
            HStack(spacing: 8) {
                AnswerButton(title: "Yes", acts: true) { send(.confirm(yes: true)) }
                AnswerButton(title: "No", acts: false) { send(.confirm(yes: false)) }
            }
            .disabled(resting)
        case .select(_, let options):
            VStack(spacing: 8) {
                ForEach(Array(options.enumerated()), id: \.offset) { index, option in
                    AnswerButton(title: option, acts: false) { send(.select(index: index)) }
                }
            }
            .disabled(resting)
        case .input(_, let placeholder):
            TextField(placeholder ?? "Your answer", text: $text, axis: .vertical)
                .ghostFont(.chat)
                .growingField()
                .writes("", $focus, places[""])
            AnswerButton(title: "Answer", acts: true) { $focus.leave { send(.input(text: text)) } }
                .disabled(resting || text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        case .questions(_, let questions):
            ForEach(questions) { asked($0) }
            AnswerButton(title: "Answer", acts: true) {
                $focus.leave { if let answer = questionsAnswer(questions, drafts) { send(answer) } }
            }
            .disabled(resting || questionsAnswer(questions, drafts) == nil)
        case .form(_, let source, let json):
            if let fields = UiField.whole(json) {
                FormFields(
                    source: source, filled: chat.draft.form(card.request.requestId, fields), resting: resting,
                    focus: $focus, places: places) { send($0) }
            } else {
                elsewhere
            }
        case .link, .unknown:
            elsewhere
        case .notify:
            EmptyView()
        }
    }

    private var elsewhere: some View {
        Text("Answer this one on your computer, or dismiss it here.").ghostFont(.meta).foregroundStyle(style.fg3)
    }

    private func asked(_ question: UiQuestion) -> some View {
        let draft = drafts[question.id, default: emptyQuestionDraft]
        return VStack(alignment: .leading, spacing: 8) {
            AskedWords(words: question.question, font: .ui(15, weight: .medium))
            ForEach(Array(question.options.enumerated()), id: \.offset) { index, option in
                AnswerChoice(
                    several: question.multiSelect, chosen: draft.selected.contains(index), about: option.description
                ) {
                    drafts[question.id] = chooseQuestionOption(question, draft, index)
                } words: {
                    Text(option.label)
                }
            }
            if question.allowFreeText {
                // Where nothing can be chosen, there is nothing else to say.
                let hint = question.options.isEmpty ? "Your answer" : dynamicTypeSize.hint("Something else", or: "Other")
                TextField(hint, text: Binding(
                    get: { drafts[question.id, default: emptyQuestionDraft].text },
                    set: { drafts[question.id] = writeQuestionText(question, drafts[question.id, default: emptyQuestionDraft], $0) }))
                    .ghostFont(.chat)
                    .writes(question.id, $focus, places[question.id])
            }
        }
        .part(of: places[question.id])
    }

    private func send(_ answer: UiAnswer?) {
        busy = true
        Task {
            let went = await chat.answer(card.request.requestId, answer)
            busy = false
            // Why it was refused is said at the chat's end.
            if !went { withAnimation(ChatList.glide) { list?.toEnd() } }
        }
    }
}
