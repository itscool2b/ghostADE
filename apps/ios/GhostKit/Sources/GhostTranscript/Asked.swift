public import GhostWire

// What a request says, and everything it would act on (`asked.ts`). A person allows what they read,
// so what they read is what will be done: no mark leaves a command, nothing is cut without saying
// how much there is, and a character nobody would see is written out.

/// A stretch of a request's title: words, or the code its agent wrote between backticks.
public struct TitlePart: Sendable, Hashable, Codable {
    public var text: String
    public var code: Bool

    fileprivate init(_ text: Units, code: Bool) {
        self.text = seen(String(units: text))
        self.code = code
    }
}

/// One thing a request holds, by the name its agent gives it.
public struct AskedRow: Sendable, Hashable, Codable {
    public var key: String
    public var text: String
    /// The words of the button that opens a long text; nil for one that shows whole.
    public var more: String?
    /// The title says it already, character for character.
    public var said: Bool
    /// Its lines are a change's: `+`, `-`, a space or `⋯` stands before each.
    public var change: Bool
}

public struct Asked: Sendable, Hashable, Codable {
    public var title: [TitlePart]
    public var rows: [AskedRow]
    /// The input's size in bytes, where only its beginning came along.
    public var cut: Int?
}

/// A longer text stands folded: at twelve lines, or at about as much in one line.
private let foldLines = 12
private let foldChars = 1000
/// A title longer than this is no title: the row below it holds the command.
private let titleChars = 240
/// More inputs than this are set out as the one text they came in.
private let maxRows = 12

// MARK: Characters nobody would see

/// A text with every character that would go unseen written as its number: `<U+202E>` turns what
/// follows it around, so `cat \u{202E}txt.sh` would read as another file. Line breaks and tabs stay,
/// and so does what an emoji, or a word in Arabic or one of India's scripts, is built with: one of
/// them to a sign that is seen, or a whole text could hide behind one.
public func seen(_ text: String) -> String {
    let scalars = Array(text.unicodeScalars)
    func at(_ index: Int) -> UInt32 { index < scalars.count ? scalars[index].value : 0 }
    var out = String.UnicodeScalarView()
    var index = 0
    while index < scalars.count {
        let scalar = scalars[index]
        // How many characters from here on belong together and stay as they are.
        var kept = 0
        if isPicture(scalar) {
            kept = 1
            while true {
                if isSelector(at(index + kept)) { kept += 1 }
                if isTone(at(index + kept)) {
                    kept += 1
                    continue
                }
                guard at(index + kept) == 0x200D, index + kept + 1 < scalars.count,
                    isPicture(scalars[index + kept + 1])
                else { break }
                kept += 2
            }
        } else if isKey(scalar.value), at(index + 1) == 0xFE0F, at(index + 2) == 0x20E3 {
            kept = 3
        } else if joins(scalar.value), [0x200C, 0x200D].contains(at(index + 1)), joins(at(index + 2)) {
            kept = 2
        }
        if kept > 0 {
            out.append(contentsOf: scalars[index..<(index + kept)])
            index += kept
            continue
        }
        if scalar.value == 0x0D, at(index + 1) == 0x0A {
            // The line break alone, from the next turn on.
        } else if isUnseen(scalar) {
            let number = String(scalar.value, radix: 16, uppercase: true)
            out.append(contentsOf: "<U+\(String(repeating: "0", count: max(0, 4 - number.count)))\(number)>".unicodeScalars)
        } else {
            out.append(scalar)
        }
        index += 1
    }
    return String(out)
}

/// `\p{Extended_Pictographic}`, what an emoji is built on. Swift has no name for it, but it makes one
/// sign of an emoji, a joiner and such a character, and two of a letter and the same one.
private func isPicture(_ scalar: Unicode.Scalar) -> Bool {
    scalar.value > 0x7F && "\u{1F469}\u{200D}\(scalar)".count == 1 && "a\(scalar)".count == 2
}

/// What an emoji wears.
private func isSelector(_ value: UInt32) -> Bool { [0xFE0E, 0xFE0F].contains(value) }
private func isTone(_ value: UInt32) -> Bool { (0x1F3FB...0x1F3FF).contains(value) }

/// What a keycap is built on: `[0-9#*]`.
private func isKey(_ value: UInt32) -> Bool { (0x30...0x39).contains(value) || [0x23, 0x2A].contains(value) }

/// The scripts whose letters a joiner shapes; U+061C among them is a mark that nobody sees.
private func joins(_ value: UInt32) -> Bool {
    value != 0x061C
        && ((0x0600...0x06FF).contains(value) || (0x0750...0x077F).contains(value) || (0x0870...0x0DFF).contains(value))
}

/// What draws nothing, or turns the letters after it around.
private func isUnseen(_ scalar: Unicode.Scalar) -> Bool {
    switch scalar.value {
    case 0x09, 0x0A, 0x20...0x7E: return false
    case 0x2800, 0xFFF9...0xFFFB: return true
    default: break
    }
    switch scalar.properties.generalCategory {
    case .control, .lineSeparator, .paragraphSeparator: return true
    default: return scalar.properties.isDefaultIgnorableCodePoint
    }
}

// MARK: The title

/// Work that only names a file or a pattern. Anything else may run what its title says.
private let namingKinds: Set<ToolKind> = [.read, .edit, .delete, .move, .search, .fetch, .think, .switchMode]

/// `/[\s([{"'“‘«]$/` and `/^[\s)\]}"'”’».,;:!?…]/`: what may stand before and after a name.
private let opening = Set("([{\"'“‘«".units)
private let closing = Set(")]}\"'”’».,;:!?…".units)

/// A sentence that names things between backticks ("Move `a.ts` to `b.ts`"), as its words and its
/// code; nil when a mark in it could mean anything else, and then every one of them stays.
private func naming(_ words: Units) -> [TitlePart]? {
    // `/^\p{Lu}\p{Ll}*\s/u`
    let scalars = String(units: words).unicodeScalars
    guard scalars.first?.properties.generalCategory == .uppercaseLetter,
        let next = scalars.dropFirst().first(where: { $0.properties.generalCategory != .lowercaseLetter }),
        next.value <= 0xFFFF, JS.isSpace(UInt16(next.value))
    else { return nil }
    let pieces = marked(words)
    var parts: [TitlePart] = []
    for (at, piece) in pieces.enumerated() {
        if at % 2 == 0 {
            if piece.contains(0x60) { return nil }
            if !piece.isEmpty { parts.append(TitlePart(piece, code: false)) }
            continue
        }
        let code = unescaped(JS.slice(piece, 1, -1))
        let opens = pieces[at - 1].last.map { JS.isSpace($0) || opening.contains($0) } ?? (at == 1)
        let closes = pieces[at + 1].first.map { JS.isSpace($0) || closing.contains($0) } ?? (at == pieces.count - 2)
        if !opens || !closes || code != JS.trim(code) { return nil }
        parts.append(TitlePart(code, code: true))
    }
    return parts
}

/// ``words.split(/(`(?:\\`|[^`])+`)/)``: words and what stands between two backticks, by turns.
private func marked(_ words: Units) -> [Units] {
    var pieces: [Units] = []
    var from = 0
    var open = JS.indexOf(words, [0x60])
    while open >= 0 {
        var close = open + 1
        while close < words.count, words[close] != 0x60 {
            close += JS.matches(words, [0x5C, 0x60], at: close) ? 2 : 1
        }
        // Where only marked ones follow, the last of them closes it, as the expression falls back.
        if close >= words.count { close = JS.lastIndexOf(words, [0x60]) }
        if close > open + 1 {
            pieces += [JS.slice(words, from, open), JS.slice(words, open, close + 1)]
            from = close + 1
        }
        open = JS.indexOf(words, [0x60], from: max(from, open + 1))
    }
    return pieces + [JS.slice(words, from)]
}

/// A request's title, character for character. Its agent's backticks say where a command begins and
/// ends, and are left out only where they can mean nothing else: one pair around everything after
/// the verb. A command holds backticks of its own (`` rm -rf `pwd` `` is not `rm -rf pwd`), so any
/// other title of something to be run keeps every one of them.
public func titleParts(_ title: String, kind: ToolKind?, command: String? = nil) -> [TitlePart] {
    let words = JS.trim(title.units)
    if !words.isEmpty, let whole = command.map({ JS.trim($0.units) }) {
        // `words.replace(/\s*…$/, "")`
        let start = words.last == 0x2026 ? JS.trimEnd(JS.slice(words, 0, -1)) : words
        if JS.startsWith(whole, start) {
            // The command itself, or only its beginning: then the row below says all of it.
            return words != whole || words.contains(0x0A) || words.count > titleChars
                ? [TitlePart("Run this command".units, code: false)] : [TitlePart(words, code: true)]
        }
    }
    let rest = leading(words).rest
    if let held = paired(rest), !JS.trim(held).isEmpty {
        let code = TitlePart(held == command?.units ? held : unescaped(held), code: true)
        let before = JS.slice(words, 0, words.count - rest.count)
        return before.isEmpty ? [code] : [TitlePart(before, code: false), code]
    }
    let names = command == nil && kind.map(namingKinds.contains) == true
    return (names ? naming(words) : nil) ?? [TitlePart(words, code: false)]
}

// MARK: What it holds

private func row(_ key: String, _ text: Units, saying: ExactSet = ExactSet(), change: Bool = false) -> AskedRow {
    let shown = seen(String(units: text))
    let words = shown.units
    let lines = JS.trimEnd(words).count { $0 == 0x0A } + 1
    let more =
        lines > foldLines
        ? "Show all \(grouped(lines)) lines"
        : words.count > foldChars ? "Show all \(grouped(words.count)) characters" : nil
    return AskedRow(
        key: seen(key), text: shown, more: more, said: saying.contains(String(units: JS.trim(words))), change: change)
}

/// `number.toLocaleString()` in the English the app is written in: 1,204.
private func grouped(_ number: Int) -> String {
    let digits = String(number)
    var out = ""
    for (at, digit) in digits.enumerated() {
        if at > 0 && (digits.count - at) % 3 == 0 { out.append(",") }
        out.append(digit)
    }
    return out
}

/// Beside a command: what its agent files the request under, and the answers drawn as buttons.
private let filed = ExactSet(
    ["thread", "turn", "item", "call", "request", "session", "approval"].flatMap { ["\($0)id", "\($0)_id"] }
        + ["uuid", "startedatms", "availabledecisions", "commandactions", "proposedexecpolicyamendment"])

private func written(_ value: JSValue) -> Units {
    if case .string(let text) = value { return text.isEmpty ? "\"\"".units : text }
    let line = value.stringified()
    return line.count > titleChars ? value.stringified(indent: 2) : line
}

/// An input too long to travel comes as its beginning, under three names of Ghost's own
/// (crates/ghost-core/src/session/normalize.rs). With another beside them it is the agent's own
/// input, and nothing of it may hide behind the mark.
private func beginning(_ held: JSObject) -> (preview: String, bytes: Double)? {
    guard held["_auracode_truncated".units] == .bool(true), let preview = held["preview".units]?.stringValue,
        case .number(let bytes) = held["bytes".units], held.entries.count == 3
    else { return nil }
    return (preview, bytes)
}

/// What a request says it would do, and its whole input by the agent's own names, a command first.
public func asked(_ request: PermissionRequest) -> Asked {
    let input = request.rawInput.map(JSValue.init) ?? .null
    let command = input["command"]?.stringValue
    let title = titleParts(request.title, kind: request.kind, command: command)
    if input == .null { return Asked(title: title, rows: [], cut: nil) }
    guard case .object(let held) = input else {
        return Asked(title: title, rows: [row("input", written(input))], cut: nil)
    }
    if let cut = beginning(held) {
        return Asked(title: title, rows: [row("input", cut.preview.units + "…".units)], cut: Int(exactly: cut.bytes))
    }
    let saying = ExactSet([title.map(\.text).joined()] + title.filter(\.code).map(\.text))
    // What the agent says beside its input, and the file it would change, stand below the rows.
    var beside = ExactSet()
    var changes = false
    for entry in request.content {
        switch entry {
        case .text(let text, _): beside.insert(String(units: JS.trim(text.units)))
        case .diff(let path, _, _, _):
            beside.insert(path)
            changes = true
        case .terminal, .unknown: break
        }
    }
    let runs = "command".units
    let entries = held.entries.filter { key, value in
        if value == .null { return false }
        if key == runs { return true }
        let name = String(units: key)
        if held[runs] != nil && filed.contains(String(units: key.map(JS.foldAscii))) { return false }
        if changes && inTheDiff.contains(name) { return false }
        let text = written(value)
        return !beside.contains(String(units: JS.trim(text))) && !beside.contains("\(name): \(String(units: text))")
    }
    let ordered = entries.filter { $0.key == runs } + entries.filter { $0.key != runs }
    if ordered.count > maxRows {
        var all = JSObject()
        for (key, value) in ordered { all.set(key, value) }
        return Asked(title: title, rows: [row("input", JSValue.object(all).stringified(indent: 2))], cut: nil)
    }
    return Asked(title: title, rows: ordered.map { row(String(units: $0.key), written($0.value), saying: saying) }, cut: nil)
}

/// A change as its lines, each behind its sign, with three around it.
private func changed(_ before: String?, _ after: String) -> String {
    let diff = diffLines(before, after)
    let rows = numberLines(diff.lines)
    var out = changeParts(rows, context: 3).flatMap { part in
        switch part {
        case .fold(let from, let to): ["⋯ \(to - from) lines as they are"]
        case .change(let from, let to, _, _, _):
            rows[from..<to].map { "\($0.op == .add ? "+" : $0.op == .remove ? "-" : " ") \($0.text)" }
        }
    }
    if diff.truncated { out.append("⋯ and more than can be shown here") }
    return out.joined(separator: "\n")
}

/// What the agent sent along to be read: its words, a terminal's output and a change's lines.
public func askedContent(_ request: PermissionRequest) -> [AskedRow] {
    let saying = ExactSet([seen(String(units: JS.trim(request.title.units)))])
    func whole(_ text: String, _ truncated: Truncation?) -> Units {
        text.units + (truncated.map { "\n⋯ cut here, \(grouped(Int($0.totalBytes))) bytes in all" } ?? "").units
    }
    return request.content.compactMap { entry in
        switch entry {
        case .diff(let path, let before, let after, let truncated):
            return row(path, whole(changed(before, after), truncated), change: true)
        case .text(let text, let truncated), .terminal(let text, _, let truncated):
            return JS.trim(text.units).isEmpty ? nil : row("note", whole(text, truncated), saying: saying)
        case .unknown(let raw):
            // What a newer computer sends and this copy has no words for, as it came.
            return row("note", written(JSValue(raw)))
        }
    }
}
