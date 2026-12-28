/// A message on its way, and how much of the message box is still it. The box can be written in meanwhile:
/// what comes behind the message is the next one, and so is all of the box once its writer has changed the
/// message or taken it out.
public struct SentWords: Sendable {
    /// What the box begins with of the message; nil once that is gone.
    private var head: String?

    public init(_ sent: String) { head = sent }

    /// The box holds something else than it did.
    public mutating func change(to text: String) {
        guard let head, !text.hasPrefix(head) else { return }
        // The keyboard corrects the last word when it is over.
        let word = head.reversed().prefix(while: Self.isLetter).count, before = head.dropLast(word)
        self.head = nil
        guard text.hasPrefix(before) else { return }
        let new = text.dropFirst(before.count).prefix(while: Self.isLetter)
        if Self.corrects(head.suffix(word), to: new) { self.head = String(before + new) }
    }

    /// What stays in the box as the message has arrived.
    public func remains(of text: String) -> String {
        guard let head else { return text }
        return String(text.dropFirst(head.count).drop(while: \.isWhitespace))
    }

    private static func isLetter(_ character: Character) -> Bool {
        character.isLetter || character.isNumber || character == "'" || character == "\u{2019}"
    }

    /// Whether the keyboard may have made one word of the other: another case, an apostrophe, or a letter or
    /// two that were wrong. A word that only became shorter was taken out by hand, a letter at a time.
    private static func corrects(_ old: Substring, to new: Substring) -> Bool {
        let old = Array(old.lowercased()), new = Array(new.lowercased())
        guard old != new else { return true }
        let changes = new.difference(from: old)
        return changes.count <= 2 && old.count - changes.removals.count >= 2 && !old.starts(with: new)
    }
}
