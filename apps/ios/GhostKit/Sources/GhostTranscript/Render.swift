public import GhostWire

// The transcript as the screen shows it (`transcript.ts`, from `hasProcess` on), as plain data.

/// Whether a session in this status has an agent process.
public func hasProcess(_ status: SessionStatus) -> Bool {
    switch status {
    case .starting, .ready, .running, .cancelling, .stopping: true
    case .stopped, .failed, .authRequired: false
    }
}

/// What a tool's status mark shows: its own status, `stopped` when nothing will finish it, or
/// `declined` when the person refused it.
public enum ToolDisplayStatus: String, Sendable, Hashable, Codable, CaseIterable {
    case pending
    case inProgress = "in_progress"
    case completed, failed, stopped, declined

    public init(_ status: ToolStatus) {
        switch status {
        case .pending: self = .pending
        case .inProgress: self = .inProgress
        case .completed: self = .completed
        case .failed: self = .failed
        }
    }
}

/// A tool still pending or running shows as stopped when its turn ended cancelled, interrupted or
/// failed, or when the session has no process; otherwise it keeps what the agent reported (a
/// background task may still update it).
public func toolDisplayStatus(_ tool: ToolItem, end: TurnEnd?, live: Bool) -> ToolDisplayStatus {
    if tool.status != .pending && tool.status != .inProgress { return ToolDisplayStatus(tool.status) }
    if !live { return .stopped }
    switch end?.stopReason {
    case .cancelled, .interrupted, .error: return .stopped
    default: return ToolDisplayStatus(tool.status)
    }
}

/// What became of a closed request: the agent may go on, it was refused, or neither.
public enum PermissionOutcome: String, Sendable, Hashable, Codable, CaseIterable {
    case allowed, refused, closed
}

public func outcome(_ card: PermissionItem) -> PermissionOutcome {
    guard let resolution = card.resolution, [.user, .auto].contains(resolution.by) else { return .closed }
    guard case .selected(let optionId, _) = resolution.decision else {
        return resolution.by == .user ? .refused : .closed
    }
    switch card.request.options.first(where: { $0.optionId.same(as: optionId) })?.kind {
    case .allowOnce, .allowAlways: return .allowed
    case .rejectOnce, .rejectAlways: return .refused
    case .other, nil: return .closed
    }
}

/// The calls among a turn's items that the person refused. Their agents report them as failed, and
/// nothing failed. A call may ask more than once: its last answer is what became of it.
private func refusedCalls(_ items: some Sequence<Item>) -> ExactSet {
    var calls = ExactSet()
    for case .permission(let card) in items {
        guard let resolution = card.resolution, let call = card.request.toolCallId else { continue }
        if resolution.by == .user && outcome(card) == .refused { calls.insert(call) } else { calls.remove(call) }
    }
    return calls
}

/// What Claude asks its questions with, and Oh My Pi.
private let asksWith = ["AskUserQuestion", "ask"]

/// Each of these gets a card of its own, as the plan does that Claude hands in.
private let carded = ExactSet(asksWith + ["ExitPlanMode"])

/// Whether the first thing a call asks is `words`; nil is a call whose input is not here, or does not
/// say it: Oh My Pi writes its form as a page.
private func asks(_ call: ToolItem, _ words: String?) -> Bool {
    var first: JSONValue?
    if case .array(let questions)? = call.rawInput?["questions"] { first = questions.first?["question"] }
    guard let first, !first.isNull else { return words == nil }
    guard let words else { return false }
    return first.string?.same(as: words) == true
}

/// Whether `words` are the beginning of the first thing a call asks: the core cuts a long question for
/// its card, and says so.
private func asks(_ call: ToolItem, beginningWith words: String?) -> Bool {
    guard let words, words.utf16.last == 0x2026, case .array(let questions)? = call.rawInput?["questions"],
        let whole = questions.first?["question"]?.string
    else { return false }
    return JS.startsWith(whole.units, JS.slice(words.units, 0, -1))
}

/// The calls among a turn's items whose card stands beside them: the question, or the plan and what
/// became of it. A line for the call as well would say it twice, once by the tool's own name.
///
/// A question does not name its call, so what they ask tells which it is: of two at once each has
/// its own, one that was refused stays a step, and an MCP server's form or link is nobody's. An agent
/// asks again where its first try was refused, so the newest call is it.
private func cardedCalls(_ items: some Sequence<Item>) -> ExactSet {
    var calls = ExactSet()
    var asking: [ToolItem] = []
    for item in items {
        switch item {
        case .tool(let tool) where asksWith.contains { tool.toolName?.same(as: $0) == true }: asking.append(tool)
        case .question(let card):
            // The first question a call can have asked for; nil where the card goes by no words of its own.
            let first: String?
            switch card.request.prompt {
            case .questions(_, let questions): first = questions.first?.question
            // Oh My Pi's form, when it is one field to write in, or all of them at once. An MCP server's
            // says whose it is.
            case .input, .form(_, nil, _): first = nil
            default: continue
            }
            let left = asking.filter { !calls.contains($0.id) }
            let call =
                left.last { asks($0, first) } ?? left.last { asks($0, beginningWith: first) }
                ?? left.last { asks($0, nil) }
            if let call { calls.insert(call.id) }
        case .permission(let card):
            if let call = card.request.toolCallId { calls.insert(call) }
        default: break
        }
    }
    return calls
}

/// Why a turn ended, as its footer says it.
public func stopReasonLabel(_ end: TurnEnd) -> String {
    switch end.stopReason {
    case .endTurn: "Done"
    case .maxTokens: "Stopped at the output limit"
    case .maxTurnRequests: "Stopped at the step limit"
    case .refusal: "The agent declined"
    case .cancelled: "Stopped"
    case .interrupted: end.recovered ? "Interrupted when Ghost closed" : "Interrupted"
    case .error: "Failed"
    case .other: "Ended"
    }
}

/// A thought shorter than this, with no words, is not worth a row.
private let quietThoughtMs: Int64 = 1000

/// Whether a thought gets a row: while the agent thinks it, or once done when it has words or took
/// a second or more. One with neither (an agent that keeps its reasoning to itself, a blink) stays
/// in the model only.
public func shownThought(_ thought: ThoughtItem, thinking: Bool) -> Bool {
    thinking || !JS.trim(thought.text.units).isEmpty || (thought.durationMs ?? 0) >= quietThoughtMs
}

/// A thought is being thought while it is not done in a turn still running on a live session.
func thinkingNow(_ thought: ThoughtItem, end: TurnEnd?, live: Bool) -> Bool {
    !thought.completed && end == nil && live
}

/// An item as the transcript shows it: tools carry the status their mark shows, and thoughts
/// whether the agent is thinking them now.
public struct RenderedItem: Sendable, Hashable, Identifiable {
    public enum Content: Sendable, Hashable {
        case user(UserItem)
        case message(MessageItem)
        case thought(ThoughtItem, thinking: Bool)
        case tool(ToolItem, display: ToolDisplayStatus)
        case permission(PermissionItem)
        case question(QuestionItem)
        case notice(NoticeItem)
        case error(ErrorItem)
        case gap(GapItem)
    }

    public var content: Content
    /// The item's revision in the transcript: unchanged while the reducer has not touched it.
    public var revision: UInt64

    public init(_ content: Content, revision: UInt64 = 0) {
        self.content = content
        self.revision = revision
    }

    /// The model item this shows.
    public var item: Item {
        switch content {
        case .user(let item): .user(item)
        case .message(let item): .message(item)
        case .thought(let item, _): .thought(item)
        case .tool(let item, _): .tool(item)
        case .permission(let item): .permission(item)
        case .question(let item): .question(item)
        case .notice(let item): .notice(item)
        case .error(let item): .error(item)
        case .gap(let item): .gap(item)
        }
    }

    public var key: String { item.key }
    public var kind: ItemKind { item.kind }
    public var id: String { key }

    /// What a tool's mark shows; nil for every other kind.
    public var display: ToolDisplayStatus? {
        if case .tool(_, let display) = content { return display }
        return nil
    }

    /// Whether the agent thinks a thought now; nil for every other kind.
    public var thinking: Bool? {
        if case .thought(_, let thinking) = content { return thinking }
        return nil
    }
}

extension RenderedItem: Codable {
    /// The item's own fields, with `display` for a tool and `thinking` for a thought.
    public init(from decoder: any Decoder) throws {
        let item = try Item(from: decoder)
        let container = try decoder.container(keyedBy: AnyKey.self)
        switch item {
        case .user(let item): content = .user(item)
        case .message(let item): content = .message(item)
        case .thought(let item):
            content = .thought(item, thinking: try container.decodeIfPresent(Bool.self, forKey: AnyKey("thinking")) ?? false)
        case .tool(let item):
            let display = try container.decodeIfPresent(ToolDisplayStatus.self, forKey: AnyKey("display"))
            content = .tool(item, display: display ?? ToolDisplayStatus(item.status))
        case .permission(let item): content = .permission(item)
        case .question(let item): content = .question(item)
        case .notice(let item): content = .notice(item)
        case .error(let item): content = .error(item)
        case .gap(let item): content = .gap(item)
        }
        revision = 0
    }

    public func encode(to encoder: any Encoder) throws {
        try item.encode(to: encoder)
        var container = encoder.container(keyedBy: AnyKey.self)
        switch content {
        case .tool(_, let display): try container.encode(display, forKey: AnyKey("display"))
        case .thought(_, let thinking): try container.encode(thinking, forKey: AnyKey("thinking"))
        default: break
        }
    }
}

public struct RenderedSegment: Sendable, Hashable, Identifiable {
    public var key: String
    public var turnId: String?
    public var partial: Bool
    public var items: [RenderedItem]
    public var plan: [PlanEntry]?
    public var usage: UsageInfo?
    public var end: TurnEnd?
    /// Changes whenever anything this segment shows may have: the segment, any of its items, or
    /// whether the session is live. Equal revisions mean an equal rendering, so a turn's view can
    /// skip redrawing. A hidden thought's change also gives a new one, which only costs a redraw.
    public var revision: UInt64

    public var id: String { key }

    public init(
        key: String, turnId: String?, partial: Bool, items: [RenderedItem], plan: [PlanEntry]? = nil,
        usage: UsageInfo? = nil, end: TurnEnd? = nil, revision: UInt64 = 0
    ) {
        self.key = key
        self.turnId = turnId
        self.partial = partial
        self.items = items
        self.plan = plan
        self.usage = usage
        self.end = end
        self.revision = revision
    }
}

extension RenderedSegment: Codable {
    enum CodingKeys: String, CodingKey {
        case key, turnId, partial, items, plan, usage, end
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        key = try container.decode(String.self, forKey: .key)
        turnId = try container.decodeIfPresent(String.self, forKey: .turnId)
        partial = try container.decodeIfPresent(Bool.self, forKey: .partial) ?? false
        items = try container.decodeIfPresent([RenderedItem].self, forKey: .items) ?? []
        plan = try container.decodeIfPresent([PlanEntry].self, forKey: .plan)
        usage = try container.decodeIfPresent(UsageInfo.self, forKey: .usage)
        end = try container.decodeIfPresent(TurnEnd.self, forKey: .end)
        revision = 0
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: CodingKeys.self)
        try container.encode(key, forKey: .key)
        try container.encode(turnId, forKey: .turnId)
        try container.encode(partial, forKey: .partial)
        try container.encode(items, forKey: .items)
        try container.encode(plan, forKey: .plan)
        try container.encode(usage, forKey: .usage)
        try container.encode(end, forKey: .end)
    }
}

extension Transcript {
    /// A segment's items the screen shows, in order: every kind, thoughts only where they say
    /// something.
    fileprivate func shownItems(_ segment: Segment, live: Bool) -> [(Item, UInt64)] {
        segment.itemKeys.compactMap { key in
            guard let item = items[key] else { return nil }
            if case .thought(let thought) = item,
                !shownThought(thought, thinking: thinkingNow(thought, end: segment.end, live: live))
            {
                return nil
            }
            return (item, revision(ofItem: key))
        }
    }

    /// The revision the segment at `index` renders with: the newest of its own and its items',
    /// with whether the session is live in the lowest bit.
    func renderRevision(_ index: Int, live: Bool) -> UInt64 {
        var newest = revision(ofSegment: index)
        for key in segments[index].itemKeys { newest = Swift.max(newest, revision(ofItem: key)) }
        return newest << 1 | (live ? 1 : 0)
    }

    func renderSegment(_ index: Int, live: Bool) -> RenderedSegment {
        let segment = segments[index]
        let shown = shownItems(segment, live: live)
        let refused = refusedCalls(shown.lazy.map { $0.0 })
        let cards = cardedCalls(shown.lazy.map { $0.0 })
        let rendered = shown.compactMap { item, revision -> RenderedItem? in
            let content: RenderedItem.Content
            switch item {
            case .user(let item): content = .user(item)
            case .message(let item): content = .message(item)
            case .thought(let thought):
                content = .thought(thought, thinking: thinkingNow(thought, end: segment.end, live: live))
            case .tool(let tool):
                let display: ToolDisplayStatus =
                    tool.status == .failed && refused.contains(tool.id)
                    ? .declined : toolDisplayStatus(tool, end: segment.end, live: live)
                // While such a call runs its card is on its way, and the working line is there.
                let running = display == .pending || display == .inProgress
                if carded.contains(tool.toolName ?? ""), running || cards.contains(tool.id) { return nil }
                content = .tool(tool, display: display)
            case .permission(let item): content = .permission(item)
            case .question(let item): content = .question(item)
            case .notice(let item): content = .notice(item)
            case .error(let item): content = .error(item)
            case .gap(let item): content = .gap(item)
            }
            return RenderedItem(content, revision: revision)
        }
        return RenderedSegment(
            key: segment.key, turnId: segment.turnId, partial: segment.partial, items: rendered,
            plan: segment.plan, usage: segment.usage, end: segment.end,
            revision: renderRevision(index, live: live))
    }
}

/// The transcript as the screen shows it, as plain data: what "compacted history and live stream
/// render the same" compares. `live`: the session has a process.
public func renderTranscript(_ model: Transcript, live: Bool) -> [RenderedSegment] {
    model.segments.indices.map { model.renderSegment($0, live: live) }
}

/// `renderTranscript` that reuses each rendered segment whose revision did not change, so a frame
/// rebuilds only the turn it touched (`renderCache` on the desktop).
public struct RenderCache: Sendable {
    private var previous: [ExactKey: RenderedSegment] = [:]

    public init() {}

    public mutating func render(_ model: Transcript, live: Bool) -> [RenderedSegment] {
        var next: [ExactKey: RenderedSegment] = [:]
        let rendered = model.segments.indices.map { index in
            let key = ExactKey(model.segments[index].key)
            let segment: RenderedSegment
            if let cached = previous[key], cached.revision == model.renderRevision(index, live: live) {
                segment = cached
            } else {
                segment = model.renderSegment(index, live: live)
            }
            next[key] = segment
            return segment
        }
        previous = next
        return rendered
    }
}

/// The newest error card in the transcript, whose actions are the ones that still apply.
public func lastErrorKey(_ model: Transcript) -> String? {
    for segment in model.segments.reversed() {
        for key in segment.itemKeys.reversed() {
            if case .error = model.items[key] { return key }
        }
    }
    return nil
}

/// Whether the transcript holds a turn, so a start can resume an earlier session.
public func hasTurns(_ model: Transcript) -> Bool {
    model.segments.contains { $0.turnId != nil }
}

extension Transcript {
    public var lastErrorKey: String? { GhostTranscript.lastErrorKey(self) }
    public var hasTurns: Bool { GhostTranscript.hasTurns(self) }
}
