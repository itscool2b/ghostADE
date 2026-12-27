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

/// What a call asks the person, who gets a card for it, as far as its input says it.
private struct Asking {
    let words: Units?
    /// Oh My Pi writes its form as a page.
    let page: Units?
    /// The input was too long to keep: the page is its beginning.
    let cut: Bool

    /// nil where it is no such call. The name of Claude's tool is its own. "ask" is Oh My Pi's, and may be
    /// anybody's, a server's or an extension's: its input tells, a page since version 19 and a list of
    /// questions before.
    init?(_ call: ToolItem) {
        let claudes = call.toolName?.same(as: "AskUserQuestion") == true
        guard claudes || call.toolName?.same(as: "ask") == true else { return nil }
        let input = call.rawInput
        cut = input?["_auracode_truncated"]?.bool == true
        page = input?[cut ? "preview" : "html"]?.string?.units
        var questions: [JSONValue]?
        if case .array(let listed)? = input?["questions"] { questions = listed }
        words = questions?.first?["question"]?.string?.units
        let begins = [#"{"html":"#, #"{"questions":"#]
        let own = cut ? begins.contains { JS.startsWith(page ?? [], $0.units) } : page != nil || questions != nil
        guard claudes || own else { return nil }
    }

    /// How well a card that begins with `first` fits the call: 0 where it is another's.
    func fits(_ first: Units) -> Int {
        if let words {
            if words == first { return 3 }
            // The core cuts a long question for its card, and says so.
            return first.last == 0x2026 && JS.startsWith(words, JS.slice(first, 0, -1)) ? 2 : 0
        }
        if let page, holds(page, first) { return 2 }
        return page == nil || cut ? 1 : 0
    }
}

/// The letters and digits of a text (`[\p{L}\p{N}]`): a page writes the rest of it in many ways.
private func letters(_ text: Units) -> Units {
    var kept = String.UnicodeScalarView()
    for scalar in String(units: text).unicodeScalars {
        if scalar.isASCII {
            let unit = UInt16(scalar.value)
            if JS.isAsciiLetter(unit) || JS.isDigit(unit) { kept.append(scalar) }
            continue
        }
        switch scalar.properties.generalCategory {
        case .uppercaseLetter, .lowercaseLetter, .titlecaseLetter, .modifierLetter, .otherLetter,
            .decimalNumber, .letterNumber, .otherNumber:
            kept.append(scalar)
        default: break
        }
    }
    return String(kept).units
}

/// What is read on a page: without its tags (`/<[^>]*>/`), and then without what it writes by a name or a
/// number (`/&#?\w+;/`).
private func read(_ page: Units) -> Units {
    var text: Units = []
    let last = page.lastIndex(of: 0x3E) ?? 0
    var at = 0
    while at < page.count {
        if page[at] == 0x3C, at < last {
            while page[at] != 0x3E { at += 1 }
        } else {
            text.append(page[at])
        }
        at += 1
    }
    var words: Units = []
    at = 0
    while at < text.count {
        if text[at] == 0x26 {
            let from = at + 1 < text.count && text[at + 1] == 0x23 ? at + 2 : at + 1
            var end = from
            while end < text.count, JS.isWord(text[end]) { end += 1 }
            if end > from, end < text.count, text[end] == 0x3B {
                at = end + 1
                continue
            }
        }
        words.append(text[at])
        at += 1
    }
    return words
}

/// Whether a page holds a card's first line: in what is read on it, or in what a field is called.
private func holds(_ page: Units, _ words: Units) -> Bool {
    let line = JS.split(words, [0x0A]).lazy.map(letters).first { !$0.isEmpty } ?? []
    return JS.includes(letters(read(page)), line) || JS.includes(letters(page), line)
}

/// The first words of a card that a call can have asked for; nil where it is nobody's call.
private func firstWords(_ prompt: UiPrompt) -> Units? {
    switch prompt {
    case .questions(_, let questions): return questions.first?.question.units ?? []
    // Oh My Pi's form, when it is one field to write in, or all of them at once.
    case .input(let message, _): return message.units
    // An MCP server's says whose it is.
    case .form(_, nil, .array(let fields)): return fields.first?["label"]?.string?.units ?? []
    default: return nil
    }
}

/// Takes the newest of those that fit best out of them; nil where none does.
private func takeBest<One>(_ all: inout [One], _ fit: (One) -> Int) -> One? {
    let fits = all.map(fit)
    guard let best = fits.max(), best > 0, let at = fits.lastIndex(of: best) else { return nil }
    return all.remove(at: at)
}

/// The calls among a turn's items whose card stands beside them: the question, or the plan and what
/// became of it. A line for the call as well would say it twice, once by the tool's own name.
///
/// A question does not name its call, so what they ask tells which it is: of two at once each has
/// its own, one that was refused stays a step, and an MCP server's form or link is nobody's. An agent
/// asks again where its first try was refused, so the newest call is it. Claude says its call and then
/// asks; Oh My Pi asks and then says its call.
private func cardedCalls(_ items: some Sequence<Item>) -> ExactSet {
    var calls = ExactSet()
    var asking: [(id: String, call: Asking)] = []
    var cards: [Units] = []
    for item in items {
        switch item {
        case .tool(let tool):
            guard let call = Asking(tool) else { continue }
            if takeBest(&cards, call.fits) == nil {
                asking.append((tool.id, call))
            } else {
                calls.insert(tool.id)
            }
        case .question(let card):
            guard let first = firstWords(card.request.prompt) else { continue }
            if let asked = takeBest(&asking, { $0.call.fits(first) }) {
                calls.insert(asked.id)
            } else {
                cards.append(first)
            }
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
                // It gets a card of its own, as the plan does that Claude hands in. While such a call runs
                // its card is on its way, and the working line is there.
                let running = display == .pending || display == .inProgress
                if running || cards.contains(tool.id),
                    tool.toolName?.same(as: "ExitPlanMode") == true || Asking(tool) != nil
                {
                    return nil
                }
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
