public import GhostWire

// What a request says, and everything it would act on (`asked.ts`). A person allows what they read,
// so what they read is what will be done: no mark leaves a command, nothing is cut without saying
// how much there is, a character nobody would see is written out, and a value stays away only where
// what stands beside it says it in full.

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
/// A command longer than about a line is no title: the row below it holds it.
private let commandChars = 80
/// A value that is no text stands on one line up to here, and set out over several beyond.
private let lineChars = 240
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
    let below = [TitlePart("Run this command".units, code: false)]
    func long(_ text: Units) -> Bool { text.contains(0x0A) || text.count > commandChars }
    if !words.isEmpty, let whole = command.map({ JS.trim($0.units) }) {
        // `words.replace(/\s*…$/, "")`
        let start = words.last == 0x2026 ? JS.trimEnd(JS.slice(words, 0, -1)) : words
        if JS.startsWith(whole, start) {
            // The command itself, or only its beginning: then the row below says all of it.
            return words != whole || long(words) ? below : [TitlePart(words, code: true)]
        }
    }
    let rest = leading(words).rest
    if let held = paired(rest), !JS.trim(held).isEmpty {
        let text = held == command?.units ? held : unescaped(held)
        let before = JS.slice(words, 0, words.count - rest.count)
        if text == command?.units, long(text), [[], "Run".units].contains(JS.trim(before)) { return below }
        let code = TitlePart(text, code: true)
        return before.isEmpty ? [code] : [TitlePart(before, code: false), code]
    }
    let names = command == nil && kind.map(namingKinds.contains) == true
    return (names ? naming(words) : nil) ?? [TitlePart(words, code: false)]
}

// MARK: What it holds

private func row(
    _ key: String, _ text: Units, change: Bool = false, said: (String) -> Bool = { _ in false }
) -> AskedRow {
    let shown = seen(String(units: text))
    let words = shown.units
    let lines = JS.trimEnd(words).count { $0 == 0x0A } + 1
    let more =
        lines > foldLines
        ? "Show all \(grouped(lines)) lines"
        : words.count > foldChars ? "Show all \(grouped(words.count)) characters" : nil
    return AskedRow(key: seen(key), text: shown, more: more, said: said(String(units: JS.trim(words))), change: change)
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

private func trimmed(_ text: String) -> String { String(units: JS.trim(text.units)) }

/// A name without its underscores and in lower case: `file_path` and `filePath` are one.
private func plain(_ name: Units) -> String { JS.lowercased(String(units: name.filter { $0 != 0x5F })) }

/// How agents name the file they would edit, and its texts, as `plain` writes them.
private let files = [
    "path", "file", "filename", "filepath", "notebookpath", "abspath", "absolutepath", "targetfile",
]
private let fileNames = ExactSet(files)
private let oldNames = ExactSet(["oldstring", "oldtext", "oldstr"])
private let newNames = ExactSet(["newstring", "newtext", "newstr"])
/// How they name their own words for a command, which they title its request with too.
private let wordNames = ExactSet(["description", "explanation", "reason", "justification", "title", "summary"])
/// Names that say no more than that the thing is meant, so a title that has it has all of it.
/// Another could turn that round: `keep` under "Delete `a.txt`".
private let thingNames = ExactSet(files + ["url", "uri", "query", "pattern", "glob", "prompt", "skill"])

/// Whether `old` replaced by `next`, once or everywhere, is what makes a text another.
private func makes(_ before: Units, _ after: Units, _ old: Units, _ next: Units) -> Bool {
    if old.isEmpty { return before.isEmpty && after == next }
    let at = JS.indexOf(before, old)
    return at >= 0
        && (JS.slice(before, 0, at) + next + JS.slice(before, at + old.count) == after
            || JS.join(JS.split(before, old), next) == after)
}

/// A text of an input, by its name and by what `plain` makes of that.
private typealias NamedText = (name: String, value: Units, called: String)

/// The texts of an input by their names, and the two of them that make an edit.
private func textsOf(_ held: JSObject) -> (texts: [NamedText], old: NamedText?, next: NamedText?) {
    let texts = held.entries.compactMap { key, value -> NamedText? in
        guard case .string(let text) = value else { return nil }
        return (String(units: key), text, plain(key))
    }
    let old = texts.first { oldNames.contains($0.called) }
    let next = texts.first { newNames.contains($0.called) }
    return (texts, old, next)
}

/// The names of an input whose values a change below it says in full: its file, the whole text it
/// leaves there, and the two that make it. A change too long to travel comes without its texts and
/// says neither of them, nor does one that shows as no change or is too long to be set out in lines.
private func inTheChange(_ held: JSObject, _ content: [ToolContent]) -> ExactSet {
    let (texts, old, next) = textsOf(held)
    var names = ExactSet()
    for case .diff(let path, let before, let after, let truncated) in content {
        for text in texts where text.value == path.units && fileNames.contains(text.called) { names.insert(text.name) }
        let diff = diffLines(before, after)
        if truncated != nil || diff.truncated || diff.added + diff.removed == 0 { continue }
        if held["content".units] == .string(after.units) { names.insert("content") }
        if let old, let next, makes((before ?? "").units, after.units, old.value, next.value) {
            names.insert(old.name)
            names.insert(next.name)
        }
    }
    return names
}

/// What nobody sees in the two texts of an edit that stand by their names, said in words: they read
/// the same there, and only a change below them could say how they differ.
private func unseenIn(_ held: JSObject, _ drawn: ExactSet, _ content: [ToolContent]) -> [AskedRow] {
    let (_, old, next) = textsOf(held)
    guard let old, let next, !drawn.contains(old.name), !drawn.contains(next.name),
        let unseen = unseenChange(String(units: old.value), String(units: next.value))
    else { return [] }
    let below = content.contains { entry in
        guard case .diff(_, let before, let after, nil) = entry else { return false }
        return unseenChange(before, after) != nil
    }
    return below ? [] : [row("note", "Only \(unseen).".units)]
}

private func written(_ value: JSValue) -> Units {
    if case .string(let text) = value { return text.isEmpty ? "\"\"".units : text }
    let line = value.stringified()
    return line.count > lineChars ? value.stringified(indent: 2) : line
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
    let runs = "command".units
    let drawn = inTheChange(held, request.content)
    let given = held.entries.filter { $0.value != .null }
    let entries = given.filter { !drawn.contains(String(units: $0.key)) }
    let ordered = entries.filter { $0.key == runs } + entries.filter { $0.key != runs }
    if ordered.count > maxRows {
        var all = JSObject()
        for (key, value) in ordered { all.set(key, value) }
        return Asked(title: title, rows: [row("input", JSValue.object(all).stringified(indent: 2))], cut: nil)
    }
    let words = title.map(\.text).joined()
    let codes = title.filter(\.code)
    let verb = trimmed(title.filter { !$0.code }.map(\.text).joined())
    let described = held[runs] != nil && command.map { words.same(as: seen(trimmed($0))) } != true
    // A title stands for a row by the row's name, never because the two read alike: what is called
    // "true" says nothing of `dangerouslyDisableSandbox`. It says a command where it says that it is
    // run, the agent's words for one, or the only value there is: of several nobody could tell which
    // it names ("Move `a` to `b`").
    func said(_ key: Units, _ text: String) -> Bool {
        let isCode = codes.count == 1 && text.same(as: codes[0].text)
        if key == runs { return isCode && ["", "Run"].contains(verb) }
        if given.count == 1 { return thingNames.contains(plain(key)) && (isCode || text.same(as: words)) }
        return described && wordNames.contains(plain(key)) && text.same(as: words)
    }
    let rows = ordered.map { key, value in row(String(units: key), written(value)) { said(key, $0) } }
    return Asked(title: title, rows: rows + unseenIn(held, drawn, request.content), cut: nil)
}

/// How a change's lines are read. The `\r` before every line end of a Windows file is none of its
/// words, but where one line has it and another has not, the change may be nothing else.
private func changedLine(_ before: String?, _ after: String) -> (String) -> String {
    let texts = [before ?? "", after].map(\.units).filter { !$0.isEmpty }
    let windows =
        texts.allSatisfy { text in
            JS.includes(text, [0x0D, 0x0A])
                && text.indices.allSatisfy { text[$0] != 0x0A || ($0 > 0 && text[$0 - 1] == 0x0D) }
        } && Set(texts.map { $0.last == 0x0A }).count == 1
    return { line in
        let units = line.units
        return seen(windows && units.last == 0x0D ? String(units: units.dropLast()) : line)
    }
}

/// A change as its lines, each behind its sign, with three around it. Where nobody would see what
/// changes, words before them say it.
private func changed(_ before: String?, _ after: String) -> String {
    let read = changedLine(before, after)
    let unseen = unseenChange(before, after)
    let diff = diffLines(before, after)
    let rows = numberLines(diff.lines)
    let parts = unseen != nil && diff.added + diff.removed == 0 ? [] : changeParts(rows, context: 3)
    var out = unseen.map { ["⋯ only \($0)"] } ?? []
    out += parts.flatMap { part in
        switch part {
        case .fold(let from, let to): ["⋯ \(to - from) lines as they are"]
        case .change(let from, let to, _, _, _):
            rows[from..<to].map { "\($0.op == .add ? "+" : $0.op == .remove ? "-" : " ") \(read($0.text))" }
        }
    }
    if diff.truncated { out.append("⋯ and more than can be shown here") }
    return out.joined(separator: "\n")
}

/// Whether a note that came along says nothing, or only again what stands above it: the title, or a
/// value beside its name (Codex sends `reason: …` with an input that holds the reason).
private func repeated(_ request: PermissionRequest) -> (ToolContent) -> Bool {
    let values = asked(request).rows.flatMap { row in
        let value = trimmed(row.text)
        return [value, "\(row.key): \(value)"]
    }
    let above = ExactSet(["", seen(trimmed(request.title))] + values)
    return { entry in
        switch entry {
        case .text(let text, nil), .terminal(let text, _, nil): above.contains(seen(trimmed(text)))
        default: false
        }
    }
}

/// Whether a text names the place at `path`: all of it, and not as a part of a longer one.
private func placed(_ text: String, _ path: String) -> Bool {
    func slashed(_ text: String) -> Units { seen(text).units.map { $0 == 0x5C ? 0x2F : $0 } }
    // `[\p{Alphabetic}\p{N}/_.~-]`
    func goesOn(_ scalar: Unicode.Scalar?) -> Bool {
        guard let scalar else { return false }
        switch scalar.properties.generalCategory {
        case .decimalNumber, .letterNumber, .otherNumber: return true
        default: return scalar.properties.isAlphabetic || "/_.~-".unicodeScalars.contains(scalar)
        }
    }
    let words = slashed(text)
    let place = slashed(path)
    var at = JS.indexOf(words, place)
    while at >= 0 {
        let before = String(units: JS.slice(words, 0, at)).unicodeScalars.last
        let after = String(units: JS.slice(words, at + place.count)).unicodeScalars.first
        if !goesOn(before) && !goesOn(after) { return true }
        at = JS.indexOf(words, place, from: at + 1)
    }
    return false
}

/// What the agent sent along to be read: its notes, a change's lines, and the places it names that
/// nothing else does.
public func askedContent(_ request: PermissionRequest) -> [AskedRow] {
    let again = repeated(request)
    func whole(_ text: String, _ truncated: Truncation?) -> Units {
        let cut = truncated.map { "⋯ cut here, \(grouped(Int($0.totalBytes))) bytes in all" }
        return [trimmed(text).isEmpty ? nil : text, cut].compactMap { $0 }.joined(separator: "\n").units
    }
    var rows = request.content.compactMap { entry -> AskedRow? in
        switch entry {
        case .diff(let path, let before, let after, let truncated):
            return row(path, whole(changed(before, after), truncated), change: true)
        case .text(let text, let truncated), .terminal(let text, _, let truncated):
            let words = whole(text, truncated)
            return words.isEmpty ? nil : row("note", words) { _ in again(entry) }
        case .unknown(let raw):
            // What a newer computer sends and this copy has no words for, as it came.
            return row("note", written(JSValue(raw)))
        }
    }
    let above = asked(request).rows
    for place in request.locations where !place.path.isEmpty {
        let told = [request.title] + (above + rows).flatMap { [$0.key, $0.text] }
        if !told.contains(where: { placed($0, place.path) }) {
            rows.append(row("path", (place.path + (place.line.map { ":\($0)" } ?? "")).units))
        }
    }
    return rows
}

/// What a request in the Inbox holds beside its title and its command, and what its card says where
/// only the chat has that. The computer sends all of it, or says that there is more. One before 0.30
/// says neither, not even that a command stands behind a title: then there may be more.
public func askedRest(_ ask: InboxSnapshot.Request) -> (rows: [AskedRow], missing: String?) {
    let rows = (ask.rest ?? []).map { row($0.name, $0.text.units) }
    guard rows.isEmpty, ask.partial != false else { return (rows, nil) }
    return (rows, ask.partial == nil ? "There may be more to it." : "This is not all of it.")
}

/// A question's first paragraph, and what follows it. Agents put a heading, an empty line and what it is
/// about (a plan, a file) into one text: the first is what is asked, the rest is read under it. Empty
/// lines around either say nothing and go.
public func askedParts(_ words: String) -> (asked: String, rest: String?) {
    let lines = JS.split(JS.trimEnd(words.units), [0x0A])
    func empty(_ line: Units) -> Bool { line.allSatisfy(JS.isSpace) }
    func text(_ lines: ArraySlice<Units>) -> String { String(units: JS.join(Array(lines), [0x0A])) }
    guard let start = lines.firstIndex(where: { !empty($0) }) else { return ("", nil) }
    guard let end = lines[start...].firstIndex(where: empty) else { return (text(lines[start...]), nil) }
    // The last line holds something, so there is one.
    let next = lines[end...].firstIndex { !empty($0) } ?? lines.endIndex
    return (text(lines[start..<end]), text(lines[next...]))
}

/// Words that stand in one line with others: a line break in them is a space.
public func inOneLine(_ words: String) -> String {
    words.split(whereSeparator: \.isWhitespace).joined(separator: " ")
}

/// A question as it is read, every character nobody would see written out. What its answer goes by
/// (ids, positions, a field's limits and its first value) stays as it came.
public func askedPrompt(_ prompt: UiPrompt) -> UiPrompt {
    switch prompt {
    case .confirm(let message): return .confirm(message: seen(message))
    case .notify(let message): return .notify(message: seen(message))
    case .select(let message, let options): return .select(message: seen(message), options: options.map(seen))
    case .input(let message, let placeholder): return .input(message: seen(message), placeholder: placeholder.map(seen))
    case .link(let message, let source, let url): return .link(message: seen(message), source: source.map(seen), url: url)
    case .questions(let message, let questions):
        let read = questions.map { question in
            var read = question
            read.header = seen(question.header)
            read.question = seen(question.question)
            read.options = question.options.map {
                UiQuestionOption(label: seen($0.label), description: seen($0.description))
            }
            return read
        }
        return .questions(message: seen(message), questions: read)
    case .form(let message, let source, let fields):
        return .form(message: seen(message), source: source.map(seen), fields: askedFields(fields))
    case .unknown: return prompt
    }
}

/// A form's fields, which are kept as they came: their words, and the choices they offer.
private func askedFields(_ fields: JSONValue) -> JSONValue {
    func read(_ value: JSONValue?) -> JSONValue? {
        if case .string(let words) = value { return .string(seen(words)) }
        return value
    }
    guard case .array(let all) = fields else { return fields }
    return .array(
        all.map { field in
            guard case .object(var parts) = field else { return field }
            parts["label"] = read(parts["label"])
            parts["description"] = read(parts["description"])
            if case .object(var kind) = parts["kind"], case .array(let options) = kind["options"] {
                kind["options"] = .array(options.compactMap(read))
                parts["kind"] = .object(kind)
            }
            return .object(parts)
        })
}
