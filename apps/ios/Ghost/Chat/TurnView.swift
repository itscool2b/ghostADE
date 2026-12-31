import GhostMarks
import GhostTranscript
import GhostWire
import SwiftUI

/// One turn: the person's message, the agent's work and its answer. A finished turn's work folds
/// under one "Worked for" row so the answer stands alone, as on the desktop (`workFold`).
struct TurnView: View {
    @Environment(\.style) private var style
    let segment: RenderedSegment
    let chat: ChatStore
    @Unfolds private var unfolded

    var body: some View {
        let fold = workFold(segment)
        VStack(alignment: .leading, spacing: 10) {
            if let fold {
                items(segment.items[..<fold.from])
                VStack(alignment: .leading, spacing: 10) {
                    WorkedRow(
                        label: workedLabel(steps: fold.steps, durationMs: segment.end?.durationMs, format: formatElapsed),
                        files: changedFiles(segment), open: unfolded
                    ) {
                        $unfolded.toggle()
                    }
                    if unfolded {
                        items(segment.items[fold.from..<fold.to])
                        // For whoever has read down to the answer: the row above may be out of view.
                        Button {
                            $unfolded.toggle(from: .bottom)
                        } label: {
                            WorkLine { Text("Fold the work") } mark: { Image(systemName: "chevron.up") }
                                .foregroundStyle(style.fg2)
                        }
                        .buttonStyle(.plain)
                    }
                }
                .unfolds($unfolded)
                items(segment.items[fold.to...])
            } else {
                items(segment.items)
            }
            if let plan = segment.plan, !plan.isEmpty, segment.end == nil {
                PlanCard(entries: plan)
            }
            if chat.computer.offersPhoneWork, let id = segment.turnId,
               let check = chat.checks.first(where: { $0.turnId == id }) {
                CheckStrip(chat: chat, check: check)
            }
            if let end = segment.end, end.stopReason != .endTurn && !(end.stopReason == .error && hasErrorCard) {
                Text(stopReasonLabel(end))
                    .ghostFont(.meta)
                    .foregroundStyle(end.stopReason == .error ? style.red : style.fg3)
            } else if let end = segment.end, let line = footer(end, segment.usage) {
                Text(line)
                    .ghostFont(.small)
                    .monospacedDigit()
                    .foregroundStyle(style.fg4)
            }
        }
    }

    private func footer(_ end: TurnEnd, _ usage: UsageInfo?) -> String? {
        var parts: [String] = []
        if let duration = end.durationMs { parts.append("Done in \(formatElapsed(Double(duration)))") }
        if let used = usage?.contextUsed, let size = usage?.contextSize, size > 0 {
            parts.append("\(Int((Double(used) / Double(size) * 100).rounded()))% context")
        }
        if let cost = usage?.cost, let amount = cost.amount, amount > 0 {
            parts.append(amount.formatted(.currency(code: cost.currency).precision(.fractionLength(2))))
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private var hasErrorCard: Bool {
        segment.items.contains { item in
            if case .error = item.content { return true }
            return false
        }
    }

    private func items(_ entries: some Sequence<RenderedItem>) -> some View {
        // Unfolding completed work restores its individually timed thought disclosures.
        ForEach(turnRows(entries, apart: unfolded)) { row in
            switch row.kind {
            case .steps(let steps): StepsGroup(steps: steps, chat: chat)
            case .item(let item):
                ItemView(item: item, chat: chat, turnId: segment.turnId, settled: segment.end != nil || !chat.live)
            }
        }
    }
}

/// "Worked for 3 min 12 s · 12 steps", and the files the turn changed; a tap unfolds the work under
/// it, and the next one folds it again.
private struct WorkedRow: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let label: String
    let files: [String]
    let open: Bool
    let toggle: () -> Void

    var body: some View {
        Button(action: toggle) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    // SwiftUI has VoiceOver say "Selected" of a check mark.
                    Image(systemName: "checkmark.circle")
                        .foregroundStyle(style.fg3)
                        .accessibilityHidden(true)
                    Text(label)
                        .ghostFont(.meta)
                        .monospacedDigit()
                        .foregroundStyle(style.fg2)
                    Chevron(open: open)
                    Spacer(minLength: 0)
                }
                if !files.isEmpty {
                    Text(files.prefix(3).map { ($0 as NSString).lastPathComponent }.joined(separator: ", ")
                        + (files.count > 3 ? " and \(files.count - 3) more" : ""))
                        .ghostFont(.small)
                        .foregroundStyle(style.fg3)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                        .multilineTextAlignment(.leading)
                }
            }
            .padding(.vertical, 9)
            .padding(.horizontal, 14)
            .card()
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint(open ? "Hides the steps" : "Shows the steps")
    }
}

/// The agent's plan for the turn, as a checklist.
struct PlanCard: View {
    @Environment(\.style) private var style
    @ScaledMetric(relativeTo: .subheadline) private var mark: CGFloat = 16
    let entries: [PlanEntry]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Plan").ghostFont(.ui(14, weight: .semibold)).foregroundStyle(style.fg1)
            ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Group {
                        switch entry.status {
                        case .completed:
                            Image(systemName: "checkmark.circle.fill").foregroundStyle(style.greenLine)
                        case .inProgress:
                            PixelLoader(size: 12, tempo: .tool)
                        case .pending:
                            Image(systemName: "circle").foregroundStyle(style.fg4)
                        }
                    }
                    .frame(width: mark)
                    Text(entry.content)
                        .ghostFont(.chat)
                        .foregroundStyle(entry.status == .completed ? style.fg3 : style.fg1)
                        .strikethrough(entry.status == .completed, color: style.fg4)
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
    }
}
