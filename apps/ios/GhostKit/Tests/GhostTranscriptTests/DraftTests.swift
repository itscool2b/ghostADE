import GhostTranscript
import Testing

@Suite("What stays in the message box")
struct DraftTests {
    @Test(arguments: [
        ("Add the check", "Add the check", ""),
        ("Add the check and a test", "Add the check", "and a test"),
        ("One\ntwo three", "One\ntwo", "three"),
        ("Add the check ", "Add the check ", ""),
        // The keyboard corrected its last word on the way.
        ("Add the", "Add teh", ""),
        ("Add the check", "Add teh", "check"),
        ("The check", "teh", "check"),
        // Its writer changed it, or took it out.
        ("Wait", "Add the check", "Wait"),
        ("Add a test", "Add the check", "Add a test"),
        ("Add the test", "Add the check", "Add the test"),
        ("", "Add the check", ""),
    ])
    func remainsOnceSent(_ text: String, _ sent: String, _ stays: String) {
        #expect(remains(of: text, after: sent) == stays)
    }
}
