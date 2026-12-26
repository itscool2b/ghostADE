import GhostMarks
import GhostTranscript
import GhostWire
import SwiftUI

extension EnvironmentValues {
    /// Called as a long text opens. Whoever opens it reads on where they stopped, so a view that holds
    /// its end in sight lets go of it.
    @Entry var readsOn: () -> Void = {}
}

/// What a request says and all it would act on, to the last character: its title in its agent's own
/// words, then each thing it holds under the agent's name for it. A person allows what they read, so
/// nothing here is cut without saying how much there is, and what never came says where it is.
struct AskedView: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let request: PermissionRequest
    /// In the Inbox, which has only the title and the command as a request: what the computer sends
    /// beside them, or that the chat has it (`askedRest`).
    var rest: [AskedRow] = []
    var missing: String?

    var body: some View {
        let all = asked(request)
        let rows = (all.rows + askedContent(request)).filter { !$0.said } + rest
        // The code in the title names its own font, which redraws when the text size changes.
        let _ = dynamicTypeSize
        VStack(alignment: .leading, spacing: 10) {
            Text(titled(all.title) { code in
                code.font = GhostFont.code
                code.foregroundColor = style.codeText
                code.backgroundColor = style.codeBackground
            })
            .ghostFont(.prose)
            .foregroundStyle(style.fg1)
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in AskedText(row: row) }
            if missing != nil || all.cut != nil || request.truncated != nil {
                let cut = all.cut.map { "This is only the beginning of \($0.formatted()) bytes." }
                let place = missing == nil ? "Read the rest on your computer." : "Open the chat to read the rest."
                Text("\(cut ?? missing ?? "This is not all of it.") \(place)")
                    .ghostFont(.meta)
                    .foregroundStyle(style.fg2)
            }
        }
    }
}

/// A request's title as one text, what its agent marked as code drawn as `set` says.
func titled(_ parts: [TitlePart], set: (inout AttributedString) -> Void) -> AttributedString {
    parts.reduce(into: AttributedString()) { title, part in
        var words = AttributedString(part.text)
        if part.code { set(&words) }
        title.append(words)
    }
}

/// One thing a request holds, set as code. A long one stands folded over the button that opens it.
private struct AskedText: View {
    @Environment(\.style) private var style
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.readsOn) private var readsOn
    let row: AskedRow
    @State private var open = false

    var body: some View {
        let folded = row.more != nil && !open
        VStack(alignment: .leading, spacing: 4) {
            Text(row.key).ghostFont(.small).foregroundStyle(style.fg3)
            Group {
                if row.change {
                    ChangedLines(text: row.text, folded: folded)
                } else {
                    Text(row.text).lineLimit(folded ? 12 : nil).padding(.horizontal, 10)
                }
            }
            .ghostFont(.code)
            .foregroundStyle(style.codeText)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(style.codeBackground, in: .rect(cornerRadius: 10))
            .copyMenu(row.text)
            if let more = row.more {
                Button {
                    if !open { readsOn() }
                    withAnimation(reduceMotion ? nil : .snappy) { open.toggle() }
                } label: {
                    Text(open ? "Show less" : more)
                        .ghostFont(.small)
                        .foregroundStyle(style.fg2)
                        .frame(minHeight: 44)
                        .contentShape(.rect)
                }
                .buttonStyle(.plain)
                // The 44 points are the finger's: they reach into the space around the words.
                .padding(.vertical, -10)
            }
        }
    }
}

/// A change line by line, each behind its sign and on its colour, and spoken as the diffs are; what
/// wraps hangs beside the sign.
private struct ChangedLines: View {
    @Environment(\.style) private var style
    let text: String
    let folded: Bool

    var body: some View {
        let lines = text.components(separatedBy: "\n")
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(lines.prefix(folded ? 12 : lines.count).enumerated()), id: \.offset) { _, line in
                let sign = line.prefix(1)
                let words = String(line.unicodeScalars.dropFirst(2))
                let ink = sign == "+" ? style.green : sign == "-" ? style.red : style.fg3
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(sign).foregroundStyle(ink)
                    Text(words).foregroundStyle(sign == "⋯" ? ink : style.codeText).lineLimit(folded ? 3 : nil)
                }
                .padding(.horizontal, 10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(sign == "+" || sign == "-" ? ink.opacity(0.13) : .clear)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(sign == "+" ? "Added: \(words)" : sign == "-" ? "Removed: \(words)" : words)
            }
        }
    }
}
