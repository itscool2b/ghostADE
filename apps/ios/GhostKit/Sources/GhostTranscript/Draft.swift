/// What stays in the message box once `sent` has gone: what was written on while it was on its way. The
/// keyboard may have corrected the last word of it in between, so that word is known by its first letter.
public func remains(of text: String, after sent: String) -> String {
    let last = sent.lastIndex(where: \.isWhitespace).map(sent.index(after:)) ?? sent.startIndex
    let rest: Substring
    if text.hasPrefix(sent) {
        rest = text.dropFirst(sent.count)
    } else if text.hasPrefix(sent[..<last]) {
        let words = text.dropFirst(sent[..<last].count)
        guard let was = sent[last...].first, words.first?.lowercased() == was.lowercased() else { return text }
        rest = words.drop { !$0.isWhitespace }
    } else {
        return text
    }
    return String(rest.drop(while: \.isWhitespace))
}
