public import Foundation
public import GhostWire

// The words the chat screens use for protocol values (`present.ts`): pure, so the goldens check
// them directly.

public func statusWord(_ status: SessionStatus) -> String {
    switch status {
    case .stopped: "Stopped"
    case .starting: "Starting"
    case .ready: "Ready"
    case .running: "Working"
    case .cancelling: "Stopping the turn"
    case .stopping: "Stopping"
    case .failed: "Couldn't start"
    case .authRequired: "Sign-in needed"
    }
}

/// Nil for a folder that is fine.
public func folderStateLabel(_ state: FolderState) -> String? {
    switch state {
    case .ok: nil
    case .missing: "folder missing"
    case .notAllowed: "folder not allowed"
    }
}

public func autonomyLabel(_ autonomy: Autonomy) -> String {
    switch autonomy {
    case .fullAuto: "Full auto"
    case .autoEdit: "Auto-edit"
    case .ask: "Ask"
    }
}

public let autonomies: [Autonomy] = [.fullAuto, .autoEdit, .ask]

/// Who closed a card or question, when it was not the user's own answer.
private func closedBy(_ by: ResolvedBy) -> String? {
    switch by {
    case .user: nil
    case .auto: "Auto-approved"
    case .agent: "Withdrawn by the agent"
    case .turn: "Closed when the turn ended"
    case .system: "Closed when the agent stopped"
    case .other: "Closed"
    }
}

/// What a resolved permission card says: who closed it, or the choice the user made, as its button
/// read (Asked.swift).
public func permissionResolutionLabel(_ resolution: PermissionResolution, options: [PermissionOption]) -> String {
    let closed = closedBy(resolution.by)
    if let closed, resolution.by != .auto { return closed }
    guard case .selected(let optionId, _) = resolution.decision else { return closed ?? "Dismissed" }
    let label = seen(options.first { $0.optionId.same(as: optionId) }?.label ?? optionId)
    return closed.map { "\($0): \(label)" } ?? "You chose: \(label)"
}

/// One thing that was asked, and the answer it got; nil where it got none.
public struct Answered: Sendable, Hashable, Codable {
    public var asked: String
    public var answer: String?
}

/// A question that no longer waits, as it is read.
public struct SettledQuestion: Sendable, Hashable, Codable {
    /// What became of it: "You answered: Green", "Dismissed", "Withdrawn by the agent".
    public var words: String
    /// What it was about.
    public var title: String
    /// What stands over the parts, where they do not say it: a form's, a link's or an agent's words.
    public var over: String?
    /// The MCP server whose form or link it was.
    public var source: String?
    /// The address a link asked to open, as it is read.
    public var address: String?
    /// Each thing that was asked, with its answer.
    public var rows: [Answered]
}

/// `options[index] ?? "Choice 3"`
private func choice(_ index: Int, of options: [String]) -> String {
    options.indices.contains(index) ? options[index] : "Choice \(index + 1)"
}

/// What was picked, in a line; nil where nothing was.
private func picked(_ labels: [String]) -> String? {
    let line = labels.joined(separator: ", ")
    return line.isEmpty ? nil : line
}

/// Words as the person typed them; nil where they sent none.
private func typed(_ text: String?) -> String? {
    guard let text, !JS.trim(text.units).isEmpty else { return nil }
    return text
}

/// What one thing that was asked was given.
private enum Given {
    case words(String), nothing
    /// A newer computer's answer, of a kind this copy does not know: that there was one is all it can say.
    case unread

    init(_ words: String?) { self = words.map(Given.words) ?? .nothing }

    var words: String? { if case .words(let words) = self { words } else { nil } }
    var isUnread: Bool { if case .unread = self { true } else { false } }
}

/// A day or a moment as it is read, "Dec 26, 2026, 9:30 AM": an agent is sent "2026-12-26" and
/// "2026-12-26T14:30:00.000Z". Any other text is as it was typed.
private func dated(_ text: String, _ format: UiTextFormat?, _ timeZone: TimeZone) -> String {
    // `/^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d))?$/`
    let shape = "0000-00-00T00:00".units
    let local: Units =
        switch format {
        case .dateTime: localDateTime(text, timeZone: timeZone).units
        case .date: text.units
        default: []
        }
    guard local.count == 10 || local.count == 16,
        zip(local, shape).allSatisfy({ unit, place in place == 0x30 ? JS.isDigit(unit) : unit == place })
    else { return text }
    func number(_ at: Int) -> Int { Int(local[at] - 0x30) * 10 + Int(local[at + 1] - 0x30) }
    let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
    guard months.indices.contains(number(5) - 1) else { return text }
    let date = "\(months[number(5) - 1]) \(number(8)), \(String(units: JS.slice(local, 0, 4)))"
    if local.count == 10 { return date }
    let hour = number(11), minute = String(units: JS.slice(local, 14))
    return "\(date), \(hour % 12 == 0 ? 12 : hour % 12):\(minute) \(hour < 12 ? "AM" : "PM")"
}

/// What a form's field was sent; nil where the form was not, or nothing was for this one.
private func sent(_ field: UiField, in answer: UiAnswer?) -> JSONValue? {
    guard case .form(true, .array(let values))? = answer else { return nil }
    return values.first { $0["id"]?.string?.same(as: field.id) == true }?["value"]
}

private func given(_ field: UiField, in answer: UiAnswer?, _ timeZone: TimeZone) -> Given {
    guard let value = sent(field, in: answer) else { return .nothing }
    switch UiValue(json: value) {
    case .text(let text):
        guard case .text(let format, _, _, _) = field.kind else { return Given(typed(text)) }
        return Given(typed(dated(text, format, timeZone)))
    case .number(let number): return .words(number.map(JS.numberString) ?? "null")
    case .boolean(let flag): return .words(flag ? "Yes" : "No")
    case .choices(let selected): return Given(picked(options(field, selected)))
    case nil: return .unread
    }
}

private func options(_ field: UiField, _ selected: [Int]) -> [String] {
    var options: [String] = []
    if case .choice(let offered, _, _, _, _) = field.kind { options = offered }
    return selected.map { choice($0, of: options) }
}

/// What the fields of a form were given, where it was sent.
private func formParts(_ fields: [UiField], _ answer: UiAnswer?, _ timeZone: TimeZone)
    -> [(asked: String, given: Given)]
{
    fields.compactMap { field in
        let its = (asked: field.label, given: given(field, in: answer, timeZone))
        guard let pair = ownAnswer(fields, field.id) else { return its }
        if field.id.same(as: pair.own.id) { return nil }
        // An answer of one's own is part of the group's, in place of the choice that stands for it.
        guard case .text(let words)? = sent(pair.own, in: answer).flatMap(UiValue.init(json:)), let own = typed(words)
        else { return its }
        var selected: [Int] = []
        if case .choices(let all)? = sent(field, in: answer).flatMap(UiValue.init(json:)) { selected = all }
        return (field.label, Given(picked(options(field, selected.filter { $0 != pair.other }) + [own])))
    }
}

/// What was asked, part by part: the agent's choices as they were read, the person's own as typed.
private func answered(_ prompt: UiPrompt, _ answer: UiAnswer?, _ timeZone: TimeZone)
    -> [(asked: String, given: Given)]
{
    let parts: [(asked: String, given: Given)]
    switch prompt {
    case .notify, .link, .unknown: parts = []
    case .form(_, _, let fields):
        parts = formParts(UiField.fields(fields), answer, timeZone)
    case .questions(let message, let questions):
        // Until December 2026 one thing Oh My Pi asked had only its field's name ("value") for words.
        let nameless = questions.count == 1 && hasOwnWords(message)
        var answers: [UiQuestionAnswer] = []
        if case .questions(let all)? = answer { answers = all }
        parts = questions.map { question in
            let its = answers.first { $0.questionId.same(as: question.id) }
            let labels = question.options.map(\.label)
            var values = (its?.selected ?? []).map { choice($0, of: labels) }
            if let own = typed(its?.text) { values.append(own) }
            let words = question.question.isEmpty ? question.header : question.question
            return (nameless && question.question.same(as: question.id) ? message : words, Given(picked(values)))
        }
    case .confirm, .select, .input:
        parts = [(prompt.message, Given(answer.flatMap { plainAnswer(prompt, $0) }))]
    }
    guard case .unknown? = answer else { return parts }
    return parts.map { ($0.asked, .unread) }
}

private func plainAnswer(_ prompt: UiPrompt, _ answer: UiAnswer) -> String? {
    switch answer {
    case .confirm(let yes): return yes ? "Yes" : "No"
    case .select(let index):
        var options: [String] = []
        if case .select(_, let offered) = prompt { options = offered }
        return choice(index, of: options)
    case .input(let text): return typed(text)
    case .questions, .form, .unknown: return nil
    }
}

private func questionOutcome(_ prompt: UiPrompt, _ resolution: QuestionResolution?, _ parts: [Given]) -> String {
    guard let resolution else { return "No longer waiting for an answer" }
    guard let answer = resolution.answer else { return closedBy(resolution.by) ?? "Dismissed" }
    if case .link = prompt, case .confirm(let yes) = answer { return yes ? "Opened in the browser" : "You declined" }
    if case .form(false, _) = answer { return "You declined" }
    let given = parts.compactMap(\.words), answered = resolution.by == .user ? "You answered" : "Answered"
    if !given.isEmpty { return "\(answered): \(given.joined(separator: " · "))" }
    switch (prompt, answer) {
    case (.unknown, _), (_, .unknown): return answered
    default: break
    }
    if parts.contains(where: \.isUnread) { return answered }
    return resolution.by == .user ? "You left it empty" : "Left empty"
}

/// `/^(?:(?:\w+|Oh My Pi) needs your input|Answer \d+ questions)$/`: what stands over questions whose
/// agent says nothing over them: its driver's words, or how many they are, as Oh My Pi's were titled
/// until December 2026.
private func untitled(_ message: String) -> Bool {
    let words = message.units
    /// What stands between the two, where the message is nothing else.
    func between(_ start: String, _ end: String) -> Units? {
        let start = start.units, end = end.units
        guard words.count >= start.count + end.count, JS.startsWith(words, start), JS.endsWith(words, end) else {
            return nil
        }
        return JS.slice(words, start.count, words.count - end.count)
    }
    if let agent = between("", " needs your input") {
        return agent == "Oh My Pi".units || !agent.isEmpty && agent.allSatisfy(JS.isWord)
    }
    guard let count = between("Answer ", " questions") else { return false }
    return !count.isEmpty && count.allSatisfy(JS.isDigit)
}

private func hasOwnWords(_ message: String) -> Bool { !JS.trim(message.units).isEmpty && !untitled(message) }

/// An agent's own words over what it asks. A plain question is all there is, and so is one that begins
/// with them: nothing stands over it.
private func wordsOver(_ prompt: UiPrompt, _ rows: [Answered]) -> String? {
    switch prompt {
    case .form(let message, _, _), .link(let message, _, _): return message
    case .questions(let message, _):
        guard hasOwnWords(message) else { return nil }
        return rows.count == 1 && JS.startsWith(rows[0].asked.units, message.units) ? nil : message
    default: return nil
    }
}

/// A question once it is answered, or closed without an answer (nil where nobody knows how it went):
/// the line it leaves in the chat, and what that opens to.
public func settledQuestion(
    _ sent: UiPrompt, _ resolution: QuestionResolution?, timeZone: TimeZone = .current
) -> SettledQuestion {
    let prompt = askedPrompt(sent)
    let all = answered(prompt, resolution?.answer, timeZone)
    let rows = all.map { Answered(asked: $0.asked, answer: $0.given.isUnread ? "Answered" : $0.given.words) }
    let over = wordsOver(prompt, rows)
    var parts = "", from: String?, address: String?
    switch prompt {
    case .questions: parts = rows.map(\.asked).joined(separator: " ")
    case .form(_, let source, _): from = source
    case .link(_, let source, let url): (from, address) = (source, seen(url))
    default: break
    }
    return SettledQuestion(
        words: questionOutcome(prompt, resolution, all.map(\.given)),
        title: over ?? (parts.isEmpty ? prompt.message : parts), over: over, source: from,
        address: address, rows: rows)
}

/// The buttons an error card offers.
public struct ErrorActions: Sendable, Hashable, Codable {
    /// Start the agent again (`chat_start`), continuing its session.
    public var retry: Bool
    /// Review a visible handoff into a fresh native session when continuing the old one failed.
    public var startFresh: Bool
    /// Review recreating the chat's app-owned worktree folder, deleted outside the app.
    public var recreate: Bool
}

/// Start failures offer Retry; turn errors (the session stays ready) and internal ones do not.
public func isStartFailure(_ kind: ErrorKind) -> Bool {
    switch kind {
    case .agentUnavailable, .folderMissing, .folderNotAllowed, .spawnFailed, .startTimeout,
        .protocolMismatch, .agentExited:
        true
    case .authRequired, .usageLimit, .agentError, .protocolError, .storage, .internal, .other:
        false
    }
}

/// Only the newest error card acts, and only while the session has no process: an old card's Retry
/// would start an agent for a problem that is gone. Start fresh shows when there is an earlier
/// session that a resume may have failed to continue. Recreate folder shows when the start failed
/// because the folder is missing and that folder is the chat's own worktree, deleted by hand.
public func errorActions(
    _ kind: ErrorKind, newest: Bool, live: Bool, resumable: Bool, recreatable: Bool? = nil
) -> ErrorActions {
    let retry = isStartFailure(kind) && newest && !live
    return ErrorActions(
        retry: retry, startFresh: retry && resumable,
        recreate: retry && kind == .folderMissing && recreatable == true)
}

/// A sign-in command the agent offers (`AuthCommand`).
public struct AuthCommand: Sendable, Hashable, Codable {
    public var label: String
    public var argv: [String]
    /// Variables the method sets, as name and value.
    public var env: [[String]]

    public init(label: String, argv: [String], env: [(String, String)]) {
        self.label = label
        self.argv = argv
        self.env = env.map { [$0.0, $0.1] }
    }
}

/// `/^[A-Za-z0-9_@%+=:,./-]+$/` or single quotes: a word as a POSIX shell reads it.
private func shellWord(_ word: String) -> String {
    let plain = !word.isEmpty && word.utf16.allSatisfy { unit in
        JS.isAsciiLetter(unit) || JS.isDigit(unit) || "_@%+=:,./-".utf16.contains(unit)
    }
    if plain { return word }
    return "'" + String(units: JS.join(JS.split(word.units, [0x27]), "'\\''".units)) + "'"
}

/// A sign-in command as the user types it: its variables, then its words.
public func authCommandText(_ command: AuthCommand) -> String {
    let env = command.env.map { pair in "\(pair.first ?? "")=\(shellWord(pair.count > 1 ? pair[1] : ""))" }
    return (env + command.argv.map(shellWord)).joined(separator: " ")
}

/// "1.2k in · 300 out · 800 cached (this turn)".
public func tokensLabel(_ usage: TokenUsage) -> String {
    var parts = ["\(formatCount(usage.inputTokens)) in", "\(formatCount(usage.outputTokens)) out"]
    if let cached = usage.cacheReadTokens, cached > 0 { parts.append("\(formatCount(cached)) cached") }
    if let reasoning = usage.reasoningTokens, reasoning > 0 { parts.append("\(formatCount(reasoning)) reasoning") }
    let scope = usage.scope == .turn ? "this turn" : "this session"
    return "\(parts.joined(separator: " · ")) (\(scope))"
}

/// "Context 12k of 200k", or nil when unknown.
public func contextLabel(_ usage: UsageInfo?) -> String? {
    guard let usage, let used = usage.contextUsed else { return nil }
    let size = usage.contextSize.map { " of \(formatCount($0))" } ?? ""
    return "Context \(formatCount(used))\(size)"
}

/// The session's cost so far, or nil when unknown.
public func costLabel(_ usage: UsageInfo?) -> String? {
    guard let cost = usage?.cost else { return nil }
    return formatCost(cost.amount, cost.currency)
}

public enum ConfigCategory: String, LenientEnum {
    case model, effort, mode
    case modelConfig = "model_config"
    case other
    public static let fallback = ConfigCategory.other
}

public struct ConfigChoice: Sendable, Hashable, Codable {
    public var value: String
    public var name: String
    public var description: String?
    /// The group the agent listed it under, when its choices were grouped.
    public var group: String?

    public init(value: String, name: String, description: String? = nil, group: String? = nil) {
        self.value = value
        self.name = name
        self.description = description
        self.group = group
    }
}

public enum ConfigKind: Sendable, Hashable {
    case select(current: String, choices: [ConfigChoice])
    case toggle(current: Bool)
}

/// A value for a `ConfigOption`: a choice for a select, a flag for a toggle.
public enum ConfigValue: Sendable, Hashable {
    case choice(String)
    case toggle(Bool)
}

/// One session option the agent offers.
public struct ConfigOption: Sendable, Hashable, Identifiable {
    public var id: String
    public var name: String
    public var description: String?
    public var category: ConfigCategory
    public var kind: ConfigKind
    /// A change waiting for the turn to end.
    public var pending: ConfigValue?

    public init(
        id: String, name: String, description: String? = nil, category: ConfigCategory, kind: ConfigKind,
        pending: ConfigValue? = nil
    ) {
        self.id = id
        self.name = name
        self.description = description
        self.category = category
        self.kind = kind
        self.pending = pending
    }
}

extension ConfigValue: Codable {
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: AnyKey.self)
        if try container.decode(String.self, forKey: AnyKey("type")) == "toggle" {
            self = .toggle(try container.decode(Bool.self, forKey: AnyKey("value")))
        } else {
            self = .choice(try container.decode(String.self, forKey: AnyKey("value")))
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: AnyKey.self)
        switch self {
        case .choice(let value):
            try container.encode("choice", forKey: AnyKey("type"))
            try container.encode(value, forKey: AnyKey("value"))
        case .toggle(let value):
            try container.encode("toggle", forKey: AnyKey("type"))
            try container.encode(value, forKey: AnyKey("value"))
        }
    }
}

extension ConfigKind: Codable {
    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: AnyKey.self)
        if try container.decode(String.self, forKey: AnyKey("type")) == "toggle" {
            self = .toggle(current: try container.decode(Bool.self, forKey: AnyKey("current")))
        } else {
            self = .select(
                current: try container.decode(String.self, forKey: AnyKey("current")),
                choices: try container.decodeIfPresent([ConfigChoice].self, forKey: AnyKey("choices")) ?? [])
        }
    }

    public func encode(to encoder: any Encoder) throws {
        var container = encoder.container(keyedBy: AnyKey.self)
        switch self {
        case .select(let current, let choices):
            try container.encode("select", forKey: AnyKey("type"))
            try container.encode(current, forKey: AnyKey("current"))
            try container.encode(choices, forKey: AnyKey("choices"))
        case .toggle(let current):
            try container.encode("toggle", forKey: AnyKey("type"))
            try container.encode(current, forKey: AnyKey("current"))
        }
    }
}

extension ConfigOption: Codable {}

private let categoryOrder: [ConfigCategory] = [.model, .effort, .mode, .modelConfig, .other]

/// Options in the pickers' order: model, effort, mode, model config, other; stable within each.
public func orderedOptions(_ options: [ConfigOption]) -> [ConfigOption] {
    options.enumerated().sorted { a, b in
        let left = categoryOrder.firstIndex(of: a.element.category) ?? -1
        let right = categoryOrder.firstIndex(of: b.element.category) ?? -1
        return left != right ? left < right : a.offset < b.offset
    }.map(\.element)
}

/// Plain names for the thinking levels agents send as bare ids (`xhigh`, `low`).
private let levelNames: [String: String] = [
    "default": "Default", "auto": "Auto", "none": "None", "off": "Off", "minimal": "Minimal",
    "low": "Low", "medium": "Medium", "high": "High", "xhigh": "Extra high", "max": "Max",
]

/// Shorter names for the composer's pill at narrow widths.
private let levelShortNames: [String: String] = ["Extra high": "X-high", "Medium": "Med", "Minimal": "Min"]

/// A thinking level's name: the agent's own when it gave one, else a plain name for its id
/// ("xhigh" reads "Extra high"), else the id with a capital.
public func levelName(value: String, name: String) -> String {
    if !name.same(as: value) { return name }
    let lowered = JS.lowercased(value)
    if let known = levelNames.first(where: { $0.key.same(as: lowered) })?.value { return known }
    return JS.capitalized(name)
}

public func levelName(_ choice: Choice) -> String { levelName(value: choice.value, name: choice.name) }

/// The pill's short form of a level's name.
public func levelShortName(_ name: String) -> String {
    levelShortNames.first { $0.key.same(as: name) }?.value ?? name
}

/// A pending value in words: the choice's name, or on and off.
public func pendingLabel(_ option: ConfigOption, _ value: ConfigValue) -> String {
    switch value {
    case .toggle(let flag): return flag ? "on" : "off"
    case .choice(let chosen):
        if case .select(_, let choices) = option.kind {
            return choices.first { $0.value.same(as: chosen) }?.name ?? chosen
        }
        return chosen
    }
}

/// `/^\/(\S*)$/`: the slash commands' query after a leading "/", or nil when the menu is closed.
public func slashQuery(_ text: String) -> String? {
    let units = text.units
    guard units.first == 0x2F else { return nil }
    let rest = Array(units.dropFirst())
    return rest.contains(where: JS.isSpace) ? nil : String(units: rest)
}

/// "1 minute", "3 minutes".
public func minutesLabel(_ minutes: Int) -> String {
    minutes == 1 ? "1 minute" : "\(minutes) minutes"
}

/// A slash command the agent offers.
public struct SlashCommand: Sendable, Hashable, Codable {
    public var name: String
    public var description: String
    public var inputHint: String?

    enum CodingKeys: String, CodingKey {
        case name, description
        case inputHint = "input_hint"
    }

    public init(name: String, description: String, inputHint: String? = nil) {
        self.name = name
        self.description = description
        self.inputHint = inputHint
    }
}

/// The slash commands whose names contain `query`, those starting with it first.
public func matchingCommands(_ commands: [SlashCommand], query: String) -> [SlashCommand] {
    let needle = JS.lowercased(query).units
    let named = commands.map { (command: $0, name: JS.lowercased($0.name).units) }
    let matches = named.filter { JS.includes($0.name, needle) }
    return matches.filter { JS.startsWith($0.name, needle) }.map(\.command)
        + matches.filter { !JS.startsWith($0.name, needle) }.map(\.command)
}
