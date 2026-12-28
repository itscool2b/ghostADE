import Foundation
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

/// The card of a question, where it stands among the turn's items.
private struct Card {
    let at: Int
    /// Its first words.
    let first: Units
    let waits: Bool
    /// It was closed without an answer.
    let closed: Bool
}

/// What a call asks the person, who gets a card for it, as far as its input says it.
private struct Asking {
    let at: Int
    let id: String
    let over: Bool
    let failed: Bool
    let words: Units?
    /// The form that Oh My Pi writes, or the beginning of an input that was too long to keep.
    let page: Units?
    let cut: Bool
    /// It is Oh My Pi's, with a form of its own.
    let form: Bool
    /// It says at its end that this form was never shown.
    let unshown: Bool

    /// nil where it is no such call. The name of Claude's tool is its own. "ask" is Oh My Pi's, and may be
    /// anybody's, a server's or an extension's: its input tells, a page since version 19 and a list of
    /// questions before.
    init?(_ call: ToolItem, at: Int = 0) {
        (self.at, id, failed) = (at, call.id, call.status == .failed)
        over = failed || call.status == .completed
        let claudes = call.toolName?.same(as: "AskUserQuestion") == true
        guard claudes || call.toolName?.same(as: "ask") == true else { return nil }
        let input = call.rawInput
        cut = input?["_auracode_truncated"]?.bool == true
        page = input?[cut ? "preview" : "html"]?.string?.units
        var questions: [JSONValue]?
        if case .array(let listed)? = input?["questions"] { questions = listed }
        let written = JS.startsWith(page ?? [], #"{"html":"#.units)
        let listed = JS.startsWith(page ?? [], #"{"questions":"#.units)
        let own = cut ? written || listed : page != nil || questions != nil
        guard claudes || own else { return nil }
        // A list that is cut says its first question all the same, unless that is what was too long.
        words = questions?.first?["question"]?.string?.units ?? (cut ? keptQuestion(page ?? []) : nil)
        form = !claudes && page != nil && (!cut || written)
        unshown = form && !tellsOfForm(call.content.first)
    }

    /// How well it fits a card: 0 where that is another's.
    func fits(_ card: Card) -> Int {
        // Nothing fails of what was answered, nor while the card waits: that call has had no card.
        if failed && !card.closed { return 0 }
        let first = card.first
        if let words {
            if words == first { return 3 }
            // The core cuts a long question for its card, and says so.
            return first.last == 0x2026 && JS.startsWith(words, JS.slice(first, 0, -1)) ? 2 : 0
        }
        if let page, holds(page, first) { return 2 }
        // Where it was cut the words may stand further down.
        return page == nil || (cut && !unshown) ? 1 : 0
    }

    /// None is over while its card waits, and none runs on once that has its answer.
    func inStep(_ card: Card) -> Int { over == card.waits ? 0 : fits(card) }
}

/// What a form gave stands in its call's result as JSON, from the start of a line, and what was closed says so
/// (`/^\{|cancel|interrupt/m`). Anything else is why it was refused.
private func tellsOfForm(_ result: ToolContent?) -> Bool {
    guard case .text(let said, _)? = result else { return true }
    let text = said.units
    return text.indices.contains { text[$0] == 0x7B && ($0 == 0 || JS.isLineTerminator(text[$0 - 1])) }
        || ["cancel", "interrupt"].contains { JS.includes(text, $0.units) }
}

/// The first question that a list of them holds whole, where the list was cut
/// (`/"question":("(?:[^"\\]|\\.)*")/`).
private func keptQuestion(_ json: Units) -> Units? {
    let key = #""question":"#.units
    var at = JS.indexOf(json, key, from: 0)
    while at >= 0 {
        let from = at + key.count
        var end = from + 1
        while end < json.count, json[end] != 0x22 { end += json[end] == 0x5C ? 2 : 1 }
        if from < json.count, json[from] == 0x22, end < json.count {
            let list = "[\(String(units: Units(json[from...end])))]"
            return (try? JSONDecoder().decode([String].self, from: Data(list.utf8)))?.first?.units
        }
        at = JS.indexOf(json, key, from: at + 1)
    }
    return nil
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

/// What is read on a page: without its tags (`/<[^>]*>/`), and then without the letters it writes so.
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
    return uncoded(text)
}

/// Without each letter that a page writes by its name or its number: `f&uuml;r` (`/&#?\w+;/`).
private func uncoded(_ text: Units) -> Units {
    var words: Units = []
    var at = 0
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

/// A page without what can be chosen or written in it: a list to choose from may stand within the sentence
/// that asks, and is no part of it (`/<(select|textarea)\b[\s\S]*?<\/\1>/gi`).
private func spoken(_ page: Units) -> Units {
    let folded = page.map(JS.foldAscii)
    let fields = ["select", "textarea"].map { (opens: "<\($0)".units, closes: "</\($0)>".units) }
    var text: Units = []
    var at = 0
    while at < page.count {
        if let field = fields.first(where: { JS.matches(folded, $0.opens, at: at) }) {
            let from = at + field.opens.count
            let end = from < page.count && !JS.isWord(page[from]) ? JS.indexOf(folded, field.closes, from: from) : -1
            if end >= 0 {
                at = end + field.closes.count
                continue
            }
        }
        text.append(page[at])
        at += 1
    }
    return text
}

/// A line without the number a list gives it, which is nowhere in its page (`/^\s*\d+[.)]\s/`).
private func unnumbered(_ line: Units) -> Units {
    let number = line.drop(while: JS.isSpace), rest = number.drop(while: JS.isDigit)
    guard rest.count < number.count, rest.first == 0x2E || rest.first == 0x29, let next = rest.dropFirst().first,
        JS.isSpace(next)
    else { return line }
    return Units(rest.dropFirst(2))
}

/// Whether a page holds a card's first line: in what is read on it, or in what a field is called.
private func holds(_ page: Units, _ words: Units) -> Bool {
    let line = JS.split(words, [0x0A]).lazy.map { letters(unnumbered($0)) }.first { !$0.isEmpty } ?? []
    let places = [read(spoken(page)), page].map(letters)
    if places.contains(where: { JS.includes($0, line) }) { return true }
    // A letter it writes by its name or its number is told by those around it, where they are most of the line.
    func plain(_ text: Units) -> Units { text.filter { (0x20...0x7E).contains($0) } }
    let known = plain(line)
    return uncoded(page).count < page.count && known.count * 2 > line.count
        && places.contains { JS.includes(plain($0), known) }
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

/// The newest of those that fit best; nil where none does.
private func bestOf<One>(_ all: [One], _ fit: (One) -> Int) -> One? {
    let fits = all.map(fit)
    guard let best = fits.max(), best > 0, let at = fits.lastIndex(of: best) else { return nil }
    return all[at]
}

/// The calls among a turn's items whose card stands beside them: the question, or the plan and what
/// became of it. A line for the call as well would say it twice, once by the tool's own name.
///
/// A question does not name its call, so what they ask tells which it is: of two at once each has
/// its own, one that was refused stays a step, and an MCP server's form or link is nobody's. An agent
/// asks again where its first try was refused, so the newest call is it. Claude says its call and then
/// asks. Oh My Pi's form asks and then says its call, unless other calls of the same message come first: it
/// says all of them at once, and runs them in turn.
private func cardedCalls(_ items: some Sequence<Item>) -> ExactSet {
    var carded = ExactSet()
    var calls: [Asking] = []
    var cards: [Card] = []
    for (at, item) in items.enumerated() {
        switch item {
        case .tool(let tool):
            if let call = Asking(tool, at: at) { calls.append(call) }
        case .question(let card):
            guard let first = firstWords(card.request.prompt) else { continue }
            let resolution = card.resolution
            cards.append(Card(
                at: at, first: first, waits: resolution == nil, closed: resolution.map { $0.answer == nil } ?? false))
        case .permission(let card):
            if let call = card.request.toolCallId { carded.insert(call) }
        default: break
        }
    }
    func pair(_ call: Asking?, _ card: Card?) {
        guard let call, let card else { return }
        calls.removeAll { $0.at == call.at }
        cards.removeAll { $0.at == card.at }
        carded.insert(call.id)
    }
    // Forms first, for it may have tried a list of questions before, as it asked until version 19. A call has
    // the card that stood there when it was said, or else the one that came as its turn did.
    for call in calls where call.form && !call.unshown {
        pair(call, bestOf(cards) { $0.at < call.at ? call.inStep($0) : 0 })
    }
    for card in cards { pair(bestOf(calls) { $0.form && !$0.unshown ? $0.inStep(card) : 0 }, card) }
    for card in cards { pair(bestOf(calls) { !$0.form && $0.at < card.at ? $0.fits(card) : 0 }, card) }
    for call in calls { pair(call, bestOf(cards) { $0.at < call.at ? call.fits($0) : 0 }) }
    return carded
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
