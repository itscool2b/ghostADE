import GhostMarks
import GhostWire
import SwiftUI

/// How a chat's state reads, in the same words as the browser remote (`remote.tsx` 330-365).
struct StatusWords {
    enum Tone { case plain, attention, failure }
    let words: String
    let tone: Tone
    let mark: AgentState

    init(_ chat: ChatSummary) {
        if chat.needsAttention {
            (words, tone, mark) = ("Needs you", .attention, .waiting)
            return
        }
        switch chat.status {
        case .running: (words, tone, mark) = ("Working", .plain, .tool)
        case .starting: (words, tone, mark) = ("Starting", .plain, .thinking)
        case .cancelling, .stopping: (words, tone, mark) = ("Stopping", .plain, .tool)
        case .ready: (words, tone, mark) = ("Idle", .plain, .idle)
        case .stopped: (words, tone, mark) = ("Stopped", .plain, .idle)
        case .failed: (words, tone, mark) = ("Failed", .failure, .error)
        case .authRequired: (words, tone, mark) = ("Needs sign-in on the computer", .failure, .error)
        }
    }

    /// The words' colour. A chat that needs the person reads in ink: the colour is the dot its
    /// mark already draws, never the words (the desktop's state, `.g-state`, does the same).
    func color(_ style: GhostStyle) -> Color {
        switch tone {
        case .plain: style.fg3
        case .attention: style.fg1
        case .failure: style.red
        }
    }
}

/// A line that may hold `code` in backticks, as agents and Ghost write step lines: the code in Geist
/// Mono, the rest as it is.
func inline(_ text: String, code: Color) -> AttributedString {
    let options = AttributedString.MarkdownParsingOptions(interpretedSyntax: .inlineOnlyPreservingWhitespace)
    guard var parsed = try? AttributedString(markdown: text, options: options) else { return AttributedString(text) }
    for run in parsed.runs where run.inlinePresentationIntent?.contains(.code) == true {
        parsed[run.range].font = GhostFont.mono(12)
        parsed[run.range].foregroundColor = code
    }
    for run in parsed.runs where run.link != nil {
        parsed[run.range].link = nil
    }
    return parsed
}

/// Beside the words of a line that opens something: up while it is open.
struct Chevron: View {
    @Environment(\.style) private var style
    let open: Bool

    var body: some View {
        Image(systemName: open ? "chevron.up" : "chevron.down")
            .font(.caption2.weight(.semibold))
            .foregroundStyle(style.fg4)
            .accessibilityHidden(true)
    }
}

/// The mark of a line of a chat's work, in the gutter all of them share: at every text size as wide as
/// the widest of their symbols, so the words beside them begin under one another.
struct WorkMark<Mark: View>: View {
    @ViewBuilder var mark: Mark

    var body: some View {
        ZStack {
            Image(systemName: "brain").hidden()
            mark
        }
        .font(.footnote)
        .accessibilityHidden(true)
    }
}

/// A line of a chat's work: a thought, a stretch of steps, an answered request, the way back up. Its mark
/// stands in the gutter, its words take as many lines as they need, and the chevron of a line that opens
/// comes right after them.
struct WorkLine<Words: View, Mark: View>: View {
    /// Whether it is open; nil where there is nothing to open.
    var open: Bool?
    @ViewBuilder var words: Words
    @ViewBuilder var mark: Mark

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            WorkMark { mark }
            words
                .ghostFont(.meta)
                .multilineTextAlignment(.leading)
            if let open { Chevron(open: open) }
            Spacer(minLength: 0)
        }
        .frame(minHeight: 44)
        .contentShape(.rect)
    }
}

extension View {
    /// Small words that are pressed keep their own height among what stands around them. What a finger
    /// hits reaches past them, to the 44 points it needs.
    func fingerRoom() -> some View { contentShape(Rectangle().inset(by: -13)) }
}

/// Things beside one another that stand under one another in large text, where they have no room.
struct Beside<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    var stackedSpacing: CGFloat = 0
    @ViewBuilder var content: Content

    var body: some View {
        let layout = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: stackedSpacing))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))
        layout { content }
    }
}

/// "now", "4m", "3h", "2d", or a date a month back.
struct Ago: View {
    let millis: Int64
    var body: some View {
        TimelineView(.periodic(from: .now, by: 30)) { context in
            Text(Self.words(millis, now: context.date)).monospacedDigit()
        }
    }

    static func words(_ millis: Int64, now: Date = .now) -> String {
        let seconds = max(0, now.timeIntervalSince1970 - Double(millis) / 1000)
        switch seconds {
        case ..<60: return "now"
        case ..<3600: return "\(Int(seconds / 60))m"
        case ..<86_400: return "\(Int(seconds / 3600))h"
        case ..<(30 * 86_400): return "\(Int(seconds / 86_400))d"
        default:
            return Date(timeIntervalSince1970: Double(millis) / 1000)
                .formatted(.dateTime.month(.abbreviated).day())
        }
    }
}

/// "12s", "4m 2s", "1h 3m".
func elapsedWords(_ milliseconds: Int64) -> String {
    let seconds = max(0, Int(milliseconds / 1000))
    if seconds < 60 { return "\(seconds)s" }
    if seconds < 3600 { return "\(seconds / 60)m \(seconds % 60)s" }
    return "\(seconds / 3600)h \(seconds % 3600 / 60)m"
}

/// A chat in a list: its agent's mark, its title, who and how, when.
struct ChatRow: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let chat: WorkspaceChat
    var project: String?
    /// A live line under it: the step in progress, or how the last turn ended.
    var line: String?
    /// How the last turn ended, in numbers: "Done in 12m · 6 files · +120 −8".
    var outcome: String?
    /// The chat's pull request: its number and its checks.
    var pullRequest: InboxSnapshot.Recent.PullRequest?
    /// The room over and under it: a list's rows stand apart by it, and a card has its own.
    var inset: CGFloat = 10

    var body: some View {
        let status = StatusWords(chat.chat)
        HStack(alignment: .top, spacing: 12) {
            AgentMark(agent: chat.chat.agentId, state: status.mark, size: 30)
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline) {
                    Text(chat.chat.title ?? "Untitled chat")
                        .ghostFont(.rowTitle)
                        .foregroundStyle(style.fg1)
                        .lineLimit(2)
                    Spacer(minLength: 8)
                    Ago(millis: chat.chat.updatedAt)
                        .ghostFont(.time)
                        .foregroundStyle(style.fg3)
                }
                (Text(chat.chat.agentName) + Text(" · ")
                    + Text(status.words).foregroundStyle(status.color(style))
                    + Text(project.map { " · \($0)" } ?? ""))
                    .ghostFont(.meta)
                    .foregroundStyle(style.fg3)
                if let line, !line.isEmpty {
                    Text(inline(line, code: style.fg1))
                        .ghostFont(.meta)
                        .foregroundStyle(style.fg2)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? 4 : 2)
                }
                if outcome != nil || pullRequest != nil {
                    HStack(spacing: 8) {
                        if let outcome {
                            Text(outcome).monospacedDigit().foregroundStyle(style.fg3)
                        }
                        if let pullRequest {
                            pullState(pullRequest)
                        }
                    }
                    .ghostFont(.small)
                }
            }
        }
        .padding(.vertical, inset)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

extension ChatRow {
    /// "#12 checks passed": the checks' colour is a dot, and the words say it in ink.
    private func pullState(_ pull: InboxSnapshot.Recent.PullRequest) -> some View {
        let (words, dot): (String, Color) =
            switch pull.checks {
            case "passed": ("checks passed", style.greenLine)
            case "failed": ("checks failed", style.redLine)
            case "pending": ("checks running", style.amberLine)
            default: (pull.state == "merged" ? "merged" : "open", style.fg4)
            }
        return HStack(spacing: 5) {
            Circle().fill(dot).frame(width: 6, height: 6)
            Text("#\(pull.number) \(words)").monospacedDigit().foregroundStyle(style.fg2)
        }
    }
}

/// A plain heading over a group of rows, as Ghost writes them: in ink, on its own, with how many
/// there are after it. No small caps and no label above it.
struct GroupTitle: View {
    @Environment(\.style) private var style
    let title: String
    var count: Int?
    var body: some View {
        HStack(spacing: 6) {
            Text(title)
                .ghostFont(.ui(14, weight: .semibold, relativeTo: .subheadline))
                .foregroundStyle(style.fg1)
            if let count {
                Text("\(count)")
                    .ghostFont(.ui(14, relativeTo: .subheadline))
                    .monospacedDigit()
                    .foregroundStyle(style.fg3)
            }
        }
        .padding(.top, 16)
        .padding(.bottom, 2)
    }
}

/// An empty list or screen, as the desktop's `.g-empty`: one of the desktop's drawings with the
/// ghost at home in it, a heading, at most one line and at most one action (glass: an empty screen
/// asks nothing of the person).
struct EmptyState: View {
    @Environment(\.style) private var style
    let drawing: GhostDrawing
    let title: String
    var line: String?
    var actionTitle: String?
    var actionImage = "plus"
    /// Words alone, where there is no room for more.
    var bare = false
    var action: () -> Void = {}

    var body: some View {
        VStack(spacing: 6) {
            if !bare {
                HandDrawing(drawing)
                    .frame(width: GhostDrawing.width)
                    .padding(.bottom, 12)
            }
            Text(title)
                .ghostFont(.ui(15, weight: .medium, relativeTo: .subheadline))
                .foregroundStyle(style.fg1)
                .multilineTextAlignment(.center)
                // The stack shares its height out evenly, and cuts what needs more than its share.
                .fixedSize(horizontal: false, vertical: true)
            if let line, !line.isEmpty {
                Text(line)
                    .ghostFont(.meta)
                    .foregroundStyle(style.fg3)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            if let actionTitle {
                Button(action: action) { PillLabel(title: actionTitle, systemImage: actionImage) }
                    .buttonStyle(.glass)
                    .padding(.top, 12)
            }
        }
        .frame(maxWidth: .infinity)
        .padding(.vertical, 40)
        .padding(.horizontal, 24)
    }
}

extension DynamicTypeSize {
    /// What an empty field asks for. It shows one line of it, and from here on that is a word.
    func hint(_ words: String, or word: String) -> String { isVast ? word : words }

    /// From here on a line holds a word or two: icons that say nothing the words do not leave them the room.
    var isVast: Bool { self >= .accessibility3 }
}

/// A card on the pane, as the desktop's: a breath of ink and no line around it. What went wrong stands
/// on the same one, beside its red sign (`FailureWords`). The padding is the content's own.
private struct Card: ViewModifier {
    @Environment(\.style) private var style
    let radius: CGFloat

    func body(content: Content) -> some View {
        content.background(style.card, in: .rect(cornerRadius: radius))
    }
}

/// What waits for the person, and the message they write: raised off the pane inside a hairline, as the
/// desktop's message box is. No shadow.
private struct RaisedCard: ViewModifier {
    @Environment(\.style) private var style

    func body(content: Content) -> some View {
        content
            .background(style.raised, in: .rect(cornerRadius: 20))
            .overlay {
                RoundedRectangle(cornerRadius: 20)
                    .strokeBorder(style.rim, lineWidth: 1)
                    .allowsHitTesting(false)
            }
    }
}

/// What a person writes in, or opens to choose: the pane's own ground inside the strong rim, which is red
/// where what it holds cannot go as it is.
private struct FieldGround: ViewModifier {
    @Environment(\.style) private var style
    let wrong: Bool

    func body(content: Content) -> some View {
        content
            .background(style.pane, in: .rect(cornerRadius: 10))
            .overlay {
                RoundedRectangle(cornerRadius: 10)
                    .strokeBorder(wrong ? style.redLine : style.rimStrong, lineWidth: 1)
                    .allowsHitTesting(false)
            }
            .contentShape(.rect)
    }
}

extension View {
    /// Draws a card as `Card` does.
    func card(radius: CGFloat = 14) -> some View { modifier(Card(radius: radius)) }

    /// Draws what waits for the person as `RaisedCard` does.
    func raisedCard() -> some View { modifier(RaisedCard()) }

    /// Draws what holds words or a choice of the person's as `FieldGround` does.
    func fieldGround(wrong: Bool = false) -> some View { modifier(FieldGround(wrong: wrong)) }
}

/// What went wrong, in ink beside its red sign, which is all the colour there is.
struct FailureWords: View {
    @Environment(\.style) private var style
    let words: String

    var body: some View {
        Label {
            Text(words).foregroundStyle(style.fg1)
        } icon: {
            Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(style.redLine)
        }
    }
}

/// One of several to choose from, as a row of its own: the chosen one stands on a grey, the others on
/// what they lie on.
private struct ChoiceRow: ViewModifier {
    @Environment(\.style) private var style
    let chosen: Bool

    func body(content: Content) -> some View {
        content
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .background(chosen ? style.chosen : .clear, in: .rect(cornerRadius: 10))
            .contentShape(.rect)
    }
}

extension View {
    /// Draws a choice among several as a row, marked when it is the chosen one.
    func choiceRow(chosen: Bool) -> some View { modifier(ChoiceRow(chosen: chosen)) }
}

/// One of what a question offers: a ring where one of them is chosen, a box where several can be, then its
/// words and what is said about it.
struct AnswerChoice<Words: View>: View {
    @Environment(\.style) private var style
    let several: Bool
    let chosen: Bool
    var about = ""
    let choose: () -> Void
    @ViewBuilder let words: Words

    var body: some View {
        Button(action: choose) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: mark)
                    .foregroundStyle(chosen ? style.fg1 : style.fg3)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    words.ghostFont(.chat).foregroundStyle(style.fg1)
                    if !about.isEmpty { Text(about).ghostFont(.small).foregroundStyle(style.fg3) }
                }
                .multilineTextAlignment(.leading)
            }
            .choiceRow(chosen: chosen)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(chosen ? .isSelected : [])
    }

    private var mark: String {
        several ? (chosen ? "checkmark.square.fill" : "square") : (chosen ? "largecircle.fill.circle" : "circle")
    }
}

/// What a person writes an answer in, or opens to choose one: a field as high as a choice.
private struct AnswerField: ViewModifier {
    @Environment(\.style) private var style
    /// A line of words. An empty field is less high than one with words in it, and must not grow with the first.
    @ScaledMetric(relativeTo: .subheadline) private var line: CGFloat = 24
    let wrong: Bool

    func body(content: Content) -> some View {
        content
            .tint(style.accentLine)
            .frame(maxWidth: .infinity, minHeight: line, alignment: .leading)
            .padding(.horizontal, 12)
            .padding(.vertical, 10)
            .fieldGround(wrong: wrong)
    }
}

extension View {
    /// Draws what holds an answer as `AnswerField` does.
    func answerField(wrong: Bool = false) -> some View { modifier(AnswerField(wrong: wrong)) }
}

/// A field that grows with its lines. SwiftUI leaves one as high as it was at a larger text size, so at each size
/// it is a new one.
private struct GrowingField: ViewModifier {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func body(content: Content) -> some View { content.id(dynamicTypeSize) }
}

extension View {
    /// What a text field of several lines wears: it is as high as its words at every text size.
    func growingField() -> some View { modifier(GrowingField()) }
}

/// The words and the loader on a button: ink, or the filled one's own colour. The system takes the
/// fill away from a button that is off, so its words turn grey with it: in light they were white on
/// white.
private struct OnButton: ViewModifier {
    @Environment(\.isEnabled) private var enabled
    @Environment(\.style) private var style
    let filled: Bool

    func body(content: Content) -> some View {
        let ink = !enabled ? style.fg3 : filled ? style.onPrimary : style.fg1
        content.foregroundStyle(ink).tint(ink)
    }
}

extension View {
    /// Colours what stands on a button, `filled` when it is the one that acts.
    func onButton(filled: Bool) -> some View { modifier(OnButton(filled: filled)) }
}

/// An icon and words in a small glass button. They are set here and not by `Button(_:systemImage:)`,
/// which takes its font from outside: at the accessibility sizes iOS then measures the words smaller
/// than it draws them, and "Queue a task" read "Queue a".
struct PillLabel: View {
    let title: String
    let systemImage: String

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: systemImage).accessibilityHidden(true)
            Text(title)
        }
        .ghostFont(.ui(14, weight: .medium))
    }
}

/// The icon of a row in a list, in the column all of them share, so the words after them line up.
struct RowIcon: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .body) private var column: CGFloat = 26
    let systemImage: String

    var body: some View {
        if !dynamicTypeSize.isVast {
            Image(systemName: systemImage)
                .foregroundStyle(style.fg2)
                .frame(width: column)
                .accessibilityHidden(true)
        }
    }
}

/// An action that is a row of a list: its icon in the rows' column, its words wrapping as the text
/// size asks (see `PillLabel`).
struct RowLabel: View {
    let title: String
    let systemImage: String
    let ink: Color
    var font: GhostTextStyle = .ui(16)

    var body: some View {
        HStack(spacing: 12) {
            RowIcon(systemImage: systemImage)
            Text(title).foregroundStyle(ink).multilineTextAlignment(.leading)
        }
        .ghostFont(font)
    }
}

/// A view's one action, in glass tinted with the ink.
struct ProminentButton: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let title: String
    var systemImage: String?
    var busy = false
    var role: ButtonRole?
    let action: () -> Void

    var body: some View {
        Button(role: role, action: action) {
            HStack(spacing: 8) {
                if busy { ProgressView() }
                if let systemImage, !busy, !dynamicTypeSize.isVast { Image(systemName: systemImage) }
                Text(title)
            }
            .ghostFont(.ui(16, weight: .medium, relativeTo: .body))
            .onButton(filled: true)
            .frame(maxWidth: .infinity, minHeight: 30)
        }
        .buttonStyle(.glassProminent)
        .tint(style.primary)
        .controlSize(.large)
        .disabled(busy)
    }
}

/// An answer among several (a request's choices, a question's): the one that acts is filled in
/// ink, the rest are glass, so a card has one filled button as a view does.
struct AnswerStyle: ViewModifier {
    @Environment(\.style) private var style
    let acts: Bool

    @ViewBuilder
    func body(content: Content) -> some View {
        if acts {
            content.buttonStyle(.glassProminent).tint(style.primary)
        } else {
            content.buttonStyle(.glass)
        }
    }
}

/// An answer in its agent's own words, which may run over several lines. One line is a pill, and a
/// longer answer keeps the pill's corners.
struct AnswerShape: ViewModifier {
    @ScaledMetric(relativeTo: .body) private var corner: CGFloat = 24

    func body(content: Content) -> some View {
        content.buttonBorderShape(.roundedRectangle(radius: corner))
    }
}

extension View {
    /// Draws a choice as `AnswerStyle` does: filled when it is the one that acts, else glass.
    func answerStyle(acts: Bool) -> some View { modifier(AnswerStyle(acts: acts)) }
    /// Rounds an answer of any length as `AnswerShape` does.
    func answerShape() -> some View { modifier(AnswerShape()) }
}

/// An answer to press, its words read whole over as many lines as they take.
struct AnswerButton: View {
    let title: String
    let acts: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(title)
                .multilineTextAlignment(.center)
                .ghostFont(.ui(15, weight: .medium))
                .onButton(filled: acts)
                .frame(maxWidth: .infinity, minHeight: 28)
        }
        .answerStyle(acts: acts)
        .answerShape()
    }
}

/// A quiet action beside a prominent one.
struct QuietButton: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let title: String
    var systemImage: String?
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                if let systemImage, !dynamicTypeSize.isVast { Image(systemName: systemImage) }
                Text(title)
            }
            .ghostFont(.ui(16, weight: .medium, relativeTo: .body))
            .onButton(filled: false)
            .frame(maxWidth: .infinity, minHeight: 30)
        }
        .buttonStyle(.glass)
        .controlSize(.large)
    }
}

/// The computer's link, in a few words and a dot.
struct ConnectionLine: View {
    @Environment(\.style) private var style
    let phase: GhostClient.ConnectionPhase

    var body: some View {
        HStack(spacing: 6) {
            switch phase {
            case .ready:
                Circle().fill(style.greenLine).frame(width: 7, height: 7)
                Text("Connected")
            case .away:
                Circle().fill(style.amberLine).frame(width: 7, height: 7)
                Text("Computer is away")
            case .connecting:
                PixelLoader(size: 12, tempo: .thinking)
                Text("Connecting")
            case .ended:
                Circle().fill(style.redLine).frame(width: 7, height: 7)
                Text("Not paired")
            }
        }
        .ghostFont(.meta)
        .foregroundStyle(style.fg3)
        .accessibilityElement(children: .combine)
    }
}

import GhostClient
