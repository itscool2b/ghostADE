// A turn's items as they stand under one another. What the agent does between two pieces of its text, its
// calls and the reasoning among them, is one stretch: one line that opens to them.

/// An item by itself, or a stretch of the agent's work.
public struct TurnRow: Sendable, Hashable, Identifiable {
    public enum Kind: Sendable, Hashable {
        case item(RenderedItem)
        case steps([RenderedItem])
    }

    /// A stretch goes by its first item: it keeps its row, and stays open, as calls join it.
    public let id: String
    public let kind: Kind
}

/// `apart` gives every thought a row of its own, as the work of a finished turn has it once it is unfolded.
public func turnRows(_ items: some Sequence<RenderedItem>, apart: Bool = false) -> [TurnRow] {
    var rows: [TurnRow] = []
    var steps: [RenderedItem] = []
    func rest() {
        guard let first = steps.first else { return }
        // Among calls a thought without words says nothing.
        let calls = steps.contains { $0.kind == .tool }
        rows.append(TurnRow(id: "steps:" + first.key, kind: .steps(calls ? steps.filter { !$0.isWordless } : steps)))
        steps = []
    }
    var before: RenderedItem?
    for item in items {
        defer { before = item }
        if repeats(item, before) { continue }
        if item.kind == .tool || item.kind == .thought && !apart {
            steps.append(item)
        } else {
            rest()
            rows.append(TurnRow(id: item.key, kind: .item(item)))
        }
    }
    rest()
    return rows
}

/// A status may come again with every poll, and one of it is enough. A warning or an error is said each time.
private func repeats(_ item: RenderedItem, _ before: RenderedItem?) -> Bool {
    guard case .notice(let notice) = item.content, case .notice(let last)? = before?.content else { return false }
    return notice.level == .info && last.level == .info && notice.message.same(as: last.message)
}

extension ThoughtItem {
    /// Its agent keeps to itself what it thought: there is nothing to open.
    public var isWordless: Bool { text.utf16.allSatisfy(JS.isSpace) }
}

extension RenderedItem {
    /// A thought without words.
    public var isWordless: Bool { if case .thought(let thought, _) = content { thought.isWordless } else { false } }
}
