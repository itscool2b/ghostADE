import GhostMarks
import GhostTranscript
import GhostWire
import SwiftUI

/// One turn: the person's message, the agent's work and its answer. A finished turn's work folds
/// under one "Worked for" row so the answer stands alone, as on the desktop (`workFold`).
struct TurnView: View {
    @Environment(\.style) private var style
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let segment: RenderedSegment
    let chat: ChatStore
    @State private var unfolded = false

    var body: some View {
        let fold = workFold(segment)
        VStack(alignment: .leading, spacing: 10) {
            if let fold {
                items(Array(segment.items[..<fold.from]))
                if unfolded {
                    items(Array(segment.items[fold.from..<fold.to]))
                    // Stay next to the answer when expansion pushes the prompt behind the branch bar.
                    Button {
                        withAnimation(reduceMotion ? nil : .smooth) { unfolded = false }
                    } label: {
                        Label("Fold the work", systemImage: "chevron.up")
                            .ghostFont(.meta)
                            .foregroundStyle(style.fg2)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                } else {
                    WorkedRow(
                        label: workedLabel(steps: fold.steps, durationMs: segment.end?.durationMs, format: formatElapsed),
                        files: changedFiles(segment)
                    ) {
                        withAnimation(reduceMotion ? nil : .smooth) { unfolded = true }
                    }
                }
                items(Array(segment.items[fold.to...]))
            } else {
                items(segment.items)
            }
            if let plan = segment.plan, !plan.isEmpty, segment.end == nil {
                PlanCard(entries: plan)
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

    private func items(_ entries: [RenderedItem]) -> some View {
        ForEach(runs(entries)) { run in RunView(run: run, chat: chat, turnId: segment.turnId) }
    }

    /// Items in order, with each stretch of tool calls gathered into one run, as the desktop
    /// gathers them under one header.
    private func runs(_ items: [RenderedItem]) -> [Run] {
        var runs: [Run] = []
        for item in items {
            switch item.content {
            // Unfolding completed work restores its individually timed thought disclosures.
            case .thought where unfolded:
                runs.append(Run(kind: .item(item)))
            case .tool, .thought:
                if case .tools(var steps) = runs.last?.kind {
                    steps.append(item)
                    runs[runs.count - 1] = Run(kind: .tools(steps))
                } else {
                    runs.append(Run(kind: .tools([item])))
                }
            default:
                runs.append(Run(kind: .item(item)))
            }
        }
        return runs
    }
}

struct Run: Identifiable {
    enum Kind {
        case item(RenderedItem)
        case tools([RenderedItem])
    }
    let kind: Kind
    var id: String {
        switch kind {
        case .item(let item): item.key
        case .tools(let tools): "tools:" + (tools.first?.key ?? "")
        }
    }
}

private struct RunView: View {
    let run: Run
    let chat: ChatStore
    let turnId: String?

    var body: some View {
        switch run.kind {
        case .tools(let tools): StepsGroup(tools: tools, chat: chat)
        case .item(let item): ItemView(item: item, chat: chat, turnId: turnId)
        }
    }
}

/// "Worked for 3 min 12 s · 12 steps", and the files the turn changed; a tap unfolds the work.
private struct WorkedRow: View {
    @Environment(\.style) private var style
    let label: String
    let files: [String]
    let open: () -> Void

    var body: some View {
        Button(action: open) {
            VStack(alignment: .leading, spacing: 6) {
                HStack(spacing: 8) {
                    Image(systemName: "checkmark.circle")
                        .foregroundStyle(style.fg3)
                    Text(label)
                        .ghostFont(.meta)
                        .monospacedDigit()
                        .foregroundStyle(style.fg2)
                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(style.fg4)
                    Spacer(minLength: 0)
                }
                if !files.isEmpty {
                    Text(files.prefix(3).map { ($0 as NSString).lastPathComponent }.joined(separator: ", ")
                        + (files.count > 3 ? " and \(files.count - 3) more" : ""))
                        .ghostFont(.small)
                        .foregroundStyle(style.fg3)
                        .lineLimit(1)
                }
            }
            .padding(.vertical, 8)
            .padding(.horizontal, 12)
            .background(style.card, in: .rect(cornerRadius: 12))
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows the steps")
    }
}

/// The agent's plan for the turn, as a checklist.
struct PlanCard: View {
    @Environment(\.style) private var style
    @ScaledMetric(relativeTo: .subheadline) private var mark: CGFloat = 16
    let entries: [PlanEntry]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Plan").ghostFont(.ui(13, weight: .medium)).foregroundStyle(style.fg2)
            ForEach(Array(entries.enumerated()), id: \.offset) { _, entry in
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Group {
                        switch entry.status {
                        case .completed:
                            Image(systemName: "checkmark.circle.fill").foregroundStyle(style.green)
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
        .background(style.card, in: .rect(cornerRadius: 16))
    }
}
