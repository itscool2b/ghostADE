import GhostTranscript
import Testing

@Suite("What stays in the message box")
struct DraftTests {
    /// What the box held from the moment the message went, one change after the other, and what stays in it.
    private static let boxes: [(String, String)] = [
        ("Add the check", ""),
        ("Add the check ", ""),
        // Written on behind it, a letter at a time, or all at once.
        ("Add the check|Add the check |Add the check a|Add the check an|Add the check and", "and"),
        ("Add the check|Add the check and a test", "and a test"),
        ("One\ntwo|One\ntwo three", "three"),
        ("yes|yeso|yesok", "ok"),
        ("yes|yes o|yes |yes|yes n", "n"),
        // The keyboard corrected its last word on the way.
        ("Add teh|Add the", ""),
        ("Add teh|Add the |Add the check", "check"),
        ("Add teh|Add teh c|Add the c|Add the check", "check"),
        ("teh|The check", "check"),
        ("Add hte|Add the.", "."),
        ("i|I", ""),
        ("dont|don\u{2019}t", ""),
        ("No, its|No, it's fine", "fine"),
        // Its writer took it out, or some of it, and wrote another: all of that stays.
        ("yes|ye|y||y|yo|you|you can also", "you can also"),
        ("yes||yes|yes please", "yes please"),
        ("yes|ye|yes|yes please", "yes please"),
        ("yes|y|yo|you can also", "you can also"),
        ("yes|you can also", "you can also"),
        ("no|o|ok", "ok"),
        ("Add the check|", ""),
        ("Add the check|Add the |Add the t|Add the test", "Add the test"),
        ("Add the check|Add the test", "Add the test"),
        ("Fix the release|Fix the regression", "Fix the regression"),
        ("Add the check|Add a check", "Add a check"),
        ("Add the check|Please add the check", "Please add the check"),
        ("Really?|Really|Really!", "Really!"),
    ]

    @Test(arguments: boxes)
    func remainsOnceSent(_ held: String, _ stays: String) {
        let box = held.split(separator: "|", omittingEmptySubsequences: false).map(String.init)
        var sent = SentWords(box[0])
        for text in box.dropFirst() { sent.change(to: text) }
        #expect(sent.remains(of: box.last ?? "") == stays)
    }
}
