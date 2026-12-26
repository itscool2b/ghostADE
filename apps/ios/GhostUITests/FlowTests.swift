import UIKit
import UniformTypeIdentifiers
import XCTest

/// The app's main flows against the computer in a box (`-GhostBackend mock`): real sealing, a scripted
/// agent, no network.
final class FlowTests: XCTestCase {
    override func setUp() {
        continueAfterFailure = false
    }

    private func launch(paired: Bool) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchArguments = ["-GhostBackend", "mock"] + (paired ? ["-GhostMockPaired"] : [])
        app.launch()
        return app
    }

    func testPairingWithTheDemoComputerAsksFirstThenPairs() {
        let app = launch(paired: false)
        XCTAssertTrue(app.staticTexts["Ghost on your iPhone"].waitForExistence(timeout: 10))
        app.buttons["Use the demo computer"].tap()
        XCTAssertTrue(app.staticTexts["Pair with this computer?"].waitForExistence(timeout: 5))
        app.buttons["Pair"].tap()
        XCTAssertTrue(app.staticTexts["Paired with Studio"].waitForExistence(timeout: 10))
        // Notifications are offered once, right after the first pairing.
        if app.buttons["Not now"].exists {
            app.buttons["Not now"].tap()
        } else {
            app.buttons["Open Studio"].tap()
        }
        XCTAssertTrue(app.navigationBars["Studio"].waitForExistence(timeout: 10))
    }

    /// The welcome's Paste takes a copied link at a tap, without iOS asking first. The text is not a
    /// pairing link, so the app says so: that it says anything proves the paste arrived. The
    /// control once reported itself on while it was drawn off and pasted nothing.
    func testPastesACopiedLinkAtATap() {
        MainActor.assumeIsolated { UIPasteboard.general.string = "https://onghost.dev/pair" }
        let app = launch(paired: false)
        paste(app)
        XCTAssertTrue(app.alerts["Not a Ghost code"].waitForExistence(timeout: 10))
    }

    /// The same with a link copied as an address alone, with no text beside it.
    func testPastesALinkCopiedAsAnAddress() throws {
        let address = try XCTUnwrap(URL(string: "https://onghost.dev/pair"))
        MainActor.assumeIsolated { UIPasteboard.general.setItems([[UTType.url.identifier: address]]) }
        let app = launch(paired: false)
        paste(app)
        XCTAssertTrue(app.alerts["Not a Ghost code"].waitForExistence(timeout: 10))
    }

    /// The system measures its paste control a moment after the welcome is drawn. The button once had
    /// no size from then on: there for VoiceOver, and for nobody's eye or finger.
    private func paste(_ app: XCUIApplication) {
        XCTAssertTrue(app.staticTexts["Ghost on your iPhone"].waitForExistence(timeout: 10))
        let paste = app.buttons["Paste"]
        XCTAssertTrue(paste.waitForExistence(timeout: 5))
        XCTAssertGreaterThanOrEqual(paste.frame.width, 44)
        XCTAssertGreaterThanOrEqual(paste.frame.height, 44)
        sleep(1)
        XCTAssertGreaterThan(paste.frame.width, 60)
        keep(app, "The welcome with Paste")
        paste.tap()
    }

    func testAnswersAPermissionFromTheInbox() {
        let app = launch(paired: true)
        XCTAssertTrue(app.staticTexts["Needs you"].waitForExistence(timeout: 10))
        XCTAssertTrue(app.staticTexts["Tidy the changelog"].waitForExistence(timeout: 5))
        let allow = app.buttons["Allow once"].firstMatch
        XCTAssertTrue(allow.waitForExistence(timeout: 5))
        allow.tap()
    }

    func testOpensAChatAndSendsAMessage() {
        let app = launch(paired: true)
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Fix the login form'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        // The row starts under the strip above the tabs; the list scrolls it clear.
        app.swipeUp()
        row.tap()
        XCTAssertTrue(app.chatTitle("Fix the login form").waitForExistence(timeout: 5))
        XCTAssertTrue(app.staticTexts["Why does the login form submit empty emails?"].waitForExistence(timeout: 10))
        let box = app.textViews["Message"].exists ? app.textViews["Message"] : app.textFields["Message"]
        box.tap()
        box.typeText("Add the check and run the tests")
        let keyboard = app.keyboards.firstMatch.exists
        app.buttons["Send"].tap()
        XCTAssertTrue(app.staticTexts["Add the check and run the tests"].waitForExistence(timeout: 10))
        endsInView(app)
        // The box and the keyboard are ready for the next message. Sent while the keyboard would still
        // correct its last word, nothing of that one stays in the box either.
        XCTAssertEqual(app.keyboards.firstMatch.exists, keyboard)
        box.typeText("Then tell me about teh")
        app.buttons["Queue"].tap()
        let next = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Then tell me about'")).firstMatch
        XCTAssertTrue(next.waitForExistence(timeout: 10))
        sleep(1)
        XCTAssertTrue(["", "Add to the queue"].contains(box.value as? String ?? ""), "In the box: \(box.value ?? "")")
    }

    /// An agent asks in its own words: the command itself stands below them, a long one folded over
    /// the button that opens it to its end, with the answers still under it, each read whole. The
    /// Inbox's card says as much, to the last value beside the command. The pictures are kept.
    func testReadsAllOfALongCommandBeforeAnswering() {
        let app = launch(paired: true)
        let work = app.buttons["New work"].firstMatch
        XCTAssertTrue(work.waitForExistence(timeout: 10))
        work.tap()
        app.start("Refuse an empty email")
        XCTAssertTrue(app.staticTexts["Test the email check and run the suite"].firstMatch.waitForExistence(timeout: 15))
        let show = app.buttons["Show all 17 lines"]
        XCTAssertTrue(show.waitForExistence(timeout: 5))
        let command = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH 'npm test'")).firstMatch
        let folded = command.frame.height
        keep(app, "A long command, folded")
        let always = app.buttons["Always allow Bash(cat:*), Bash(npm test:*) in this project"].firstMatch
        XCTAssertTrue(always.exists)
        XCTAssertGreaterThan(always.frame.height, app.buttons["Allow once"].firstMatch.frame.height)
        let top = command.frame.minY
        show.tap()
        let less = app.buttons["Show less"]
        XCTAssertTrue(less.waitForExistence(timeout: 5))
        sleep(1)
        XCTAssertGreaterThan(command.frame.height, folded)
        // It opens downwards: whoever read its first lines reads on where they stopped.
        XCTAssertEqual(command.frame.minY, top, accuracy: 1)
        XCTAssertTrue(app.buttons["Allow once"].firstMatch.exists)
        keep(app, "A long command, open")
        less.tap()
        XCTAssertTrue(show.waitForExistence(timeout: 5))
        sleep(1)
        XCTAssertEqual(command.frame.minY, top, accuracy: 1)
        let pill = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Model and agent:'")).firstMatch
        app.navigationBars.buttons.firstMatch.tap()
        XCTAssertTrue(pill.waitForNonExistence(timeout: 5))
        XCTAssertTrue(show.waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Allow once"].firstMatch.exists)
        XCTAssertTrue(app.staticTexts["timeout"].firstMatch.exists)
        let rest = app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'Open the chat to read the rest.'"))
        XCTAssertFalse(rest.firstMatch.exists)
        keep(app, "A long command in the Inbox")
    }

    /// A chat opens at its end, and its end stays above the message box as the box grows: with the
    /// keyboard, and with a longer message. At large text, where this chat is longer than the
    /// screen, its last line once stood under the box every other time.
    func testKeepsTheEndOfAChatAboveTheMessageBox() {
        let app = XCUIApplication()
        app.launchArguments = [
            "-GhostBackend", "mock", "-GhostMockPaired",
            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityL",
        ]
        app.launch()
        XCTAssertTrue(app.staticTexts["Needs you"].waitForExistence(timeout: 10))
        // The row stands below the screen here, and a list has no row it never showed.
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Fix the login form'")).firstMatch
        app.swipeUp()
        for _ in 1...3 where !row.exists { app.swipeUp() }
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        let last = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Done in 3 min'")).firstMatch
        let pill = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Model and agent:'")).firstMatch
        var covered: [String] = []
        func look(_ when: String) {
            // The pill's button reaches 8 points above its glass, for the finger.
            let room = pill.frame.minY + 8 - last.frame.maxY
            if room < 0 { covered.append("\(when): \(Int(-room)) points under the box") }
        }
        for opening in 1...6 {
            row.tap()
            XCTAssertTrue(last.waitForExistence(timeout: 10))
            XCTAssertTrue(pill.waitForExistence(timeout: 5))
            sleep(1)
            look("opening \(opening)")
            if opening < 6 {
                app.navigationBars.buttons.firstMatch.tap()
                XCTAssertTrue(row.waitForExistence(timeout: 5))
                sleep(1)
            }
        }
        let box = app.textViews["Message"].exists ? app.textViews["Message"] : app.textFields["Message"]
        box.tap()
        sleep(1)
        look("with the keyboard")
        box.typeText("Add the check, run the tests and tell me which emails the form still lets through")
        sleep(1)
        look("with a longer message")
        keep(app, "The end of a chat above a longer message")
        XCTAssertEqual(covered, [])
    }

    /// At the end of a chat longer than the screen, every line that opens stays where it was pressed: what
    /// it opens comes under it. Where that has no room there, the list goes along just so far that all of it
    /// is in view. Closed again, the view is as it was; the pictures are kept.
    func testHoldsEveryLineThatOpensToItsPlace() {
        let app = launch(paired: true)
        openLoginChat(app)
        send(app, "Add the check and run the tests")
        endsInView(app)
        app.buttons["Allow once"].firstMatch.tap()
        let worked = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Worked for 4 s'")).firstMatch
        XCTAssertTrue(worked.waitForExistence(timeout: 15))
        // Opened again it stands at its end, and the keyboard is gone.
        app.navigationBars.buttons.firstMatch.tap()
        openLoginChat(app, again: true)
        XCTAssertTrue(worked.waitForExistence(timeout: 10))
        let strip = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Changes:'")).firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 10))
        sleep(2)
        let done = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Done in 4 s'")).firstMatch
        let latest = app.buttons["Latest"]
        let fold = app.buttons["Fold the work"]
        // What is seen of the chat: from under the branch's strip to 20 points under its last line.
        let seen = (strip.frame.maxY + 6)...(done.frame.maxY + 20)
        XCTAssertFalse(latest.exists)

        let first = worked.frame.minY
        opens(worked, to: fold, until: { fold.frame.maxY }, in: seen)
        XCTAssertTrue(latest.exists)
        worked.tap()
        XCTAssertTrue(fold.waitForNonExistence(timeout: 5))
        sleep(1)
        XCTAssertEqual(worked.frame.minY, first, accuracy: 1)
        XCTAssertEqual(done.frame.maxY + 20, seen.upperBound, accuracy: 1)
        XCTAssertFalse(latest.exists)

        worked.tap()
        XCTAssertTrue(fold.waitForExistence(timeout: 5))
        sleep(1)
        let thought = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Thought for'")).firstMatch
        let words = app.staticTexts["The handler sends whatever the field holds. A test first, then the check."]
        opens(thought, to: words, until: { words.frame.maxY }, in: seen)
        let end = { done.frame.maxY + 20 }
        closes(thought, words, end: end, in: seen)
        let answered = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'You chose: Allow once'")).firstMatch
        let steps = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Read 2 files'")).firstMatch
        let step = app.buttons.matching(NSPredicate(format: "label CONTAINS 'tests/setup.ts'")).firstMatch
        opens(steps, to: step, until: { answered.frame.minY - 10 }, in: seen)
        closes(steps, step, end: end, in: seen)

        // An answered request can be read again, all of it.
        let show = app.buttons["Show all 17 lines"]
        opens(answered, to: show, until: { fold.frame.minY - 10 }, in: seen)
        keep(app, "An answered request, open")
        closes(answered, show, end: end, in: seen)
        opens(answered, to: show, until: { fold.frame.minY - 10 }, in: seen)
        let command = app.staticTexts.matching(NSPredicate(format: "label ENDSWITH 'npm test'")).firstMatch
        let top = command.frame.minY
        show.tap()
        XCTAssertTrue(app.buttons["Show less"].waitForExistence(timeout: 5))
        sleep(1)
        XCTAssertEqual(command.frame.minY, top, accuracy: 1)

        // Folded from the foot of all that, with its line far out of view: the answer stays.
        latest.tap()
        sleep(1)
        let answer = app.staticTexts["Done. The form now checks the email before it submits:"]
        let place = answer.frame.minY
        XCTAssertLessThan(worked.frame.maxY, seen.lowerBound)
        fold.tap()
        XCTAssertTrue(fold.waitForNonExistence(timeout: 5))
        sleep(1)
        XCTAssertEqual(answer.frame.minY, place, accuracy: 1)
        XCTAssertEqual(worked.frame.minY, first, accuracy: 1)

        // Whoever only opened something is still at the end for what they send next.
        worked.tap()
        XCTAssertTrue(fold.waitForExistence(timeout: 5))
        sleep(1)
        send(app, "Now the sign-up form")
        endsInView(app)
    }

    /// Words that arrive leave whoever reads further up where they are; "Latest" takes them to the end.
    func testLeavesAReaderWhereTheyReadAsWordsArrive() {
        let app = launch(paired: true)
        openLoginChat(app)
        send(app, "Add the check and run the tests")
        app.swipeDown()
        sleep(1)
        let read = app.staticTexts["Why does the login form submit empty emails?"]
        XCTAssertTrue(read.waitForExistence(timeout: 5))
        let place = read.frame.minY
        let latest = app.buttons["Latest"]
        XCTAssertTrue(latest.waitForExistence(timeout: 5))
        sleep(4)
        XCTAssertEqual(read.frame.minY, place, accuracy: 1)
        latest.tap()
        let allow = app.buttons["Allow once"].firstMatch
        XCTAssertTrue(allow.waitForExistence(timeout: 10))
        XCTAssertTrue(latest.waitForNonExistence(timeout: 5))

        // What they send themselves takes them there too, from wherever they read.
        allow.tap()
        XCTAssertTrue(
            app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Done in 4 s'")).firstMatch
                .waitForExistence(timeout: 15))
        app.swipeDown()
        XCTAssertTrue(latest.waitForExistence(timeout: 5))
        send(app, "Now the sign-up form")
        endsInView(app)
    }

    /// A tap on the clock takes its reader to the chat's start, as the agent writes as well as at rest, and
    /// words that come leave them there.
    func testGoesToTheStartAtATapOnTheClock() {
        let app = launch(paired: true)
        openLoginChat(app)
        let first = app.staticTexts["Why does the login form submit empty emails?"]
        let latest = app.buttons["Latest"]
        send(app, "Add the check and run the tests")
        tapTheClock(app)
        XCTAssertTrue(latest.waitForExistence(timeout: 5))
        XCTAssertTrue(first.waitForExistence(timeout: 5))
        sleep(1)
        XCTAssertTrue(first.isHittable)
        let place = first.frame.minY
        sleep(4)
        XCTAssertEqual(first.frame.minY, place, accuracy: 1)

        latest.tap()
        endsInView(app)
        tapTheClock(app)
        XCTAssertTrue(latest.waitForExistence(timeout: 5))
        sleep(1)
        XCTAssertEqual(first.frame.minY, place, accuracy: 1)
    }

    /// A question that was answered is one line among the steps: the answers, then what was asked. It opens
    /// to each part with its answer, under the line that was pressed, and the call that asked is no step
    /// beside it. The pictures are kept.
    func testReadsAnAnsweredQuestionAgain() {
        let app = launch(paired: true)
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Tidy the changelog'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        row.tap()
        XCTAssertTrue(app.chatTitle("Tidy the changelog").waitForExistence(timeout: 5))
        let line = app.buttons[
            "You answered: One sentence · Everything since the summer · How long may a line be? Which versions?"]
        XCTAssertTrue(line.waitForExistence(timeout: 10))
        // The strip above the chat comes a moment after it, and takes its room.
        sleep(2)
        XCTAssertTrue(app.buttons["Read CHANGELOG.md"].exists)
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS 'Ask 2 questions'")).firstMatch.exists)
        keep(app, "An answered question")
        let place = line.frame.minY
        line.tap()
        let length = app.staticTexts.matching(
            NSPredicate(format: "label BEGINSWITH 'How long may a line be?' AND label ENDSWITH 'One sentence'")).firstMatch
        let versions = app.staticTexts.matching(
            NSPredicate(format: "label BEGINSWITH 'Which versions?' AND label ENDSWITH 'Everything since the summer'")).firstMatch
        XCTAssertTrue(length.waitForExistence(timeout: 5))
        XCTAssertTrue(versions.exists)
        sleep(1)
        XCTAssertEqual(line.frame.minY, place, accuracy: 1)
        XCTAssertGreaterThanOrEqual(length.frame.minY, line.frame.maxY)
        XCTAssertGreaterThan(versions.frame.minY, length.frame.maxY)
        keep(app, "An answered question, open")
        closes(line, length)
    }

    /// The chat about the login form, from the Inbox. The row stands under the strip above the tabs at
    /// first; the list scrolls it clear.
    private func openLoginChat(_ app: XCUIApplication, again: Bool = false) {
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Fix the login form'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        if again { sleep(1) } else { app.swipeUp() }
        row.tap()
        XCTAssertTrue(app.chatTitle("Fix the login form").waitForExistence(timeout: 5))
    }

    private func send(_ app: XCUIApplication, _ words: String) {
        let box = app.textViews["Message"].exists ? app.textViews["Message"] : app.textFields["Message"]
        XCTAssertTrue(box.waitForExistence(timeout: 5))
        box.tap()
        box.typeText(words)
        app.buttons["Send"].tap()
    }

    /// Where the clock is, beside the camera: a tap there takes a list to its start.
    private func tapTheClock(_ app: XCUIApplication) {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: 60, dy: 30)).tap()
    }

    /// What a message sets going ends in a request, and its last button stands over the message box and
    /// the keyboard: whoever sent something sees all that comes after it.
    private func endsInView(_ app: XCUIApplication, at row: UInt = #line) {
        let last = app.buttons["Reject"].firstMatch
        XCTAssertTrue(last.waitForExistence(timeout: 20), line: row)
        sleep(1)
        XCTAssertTrue(last.isHittable, line: row)
        XCTAssertFalse(app.buttons["Latest"].exists, line: row)
    }

    /// Presses a line that opens something. It stays there, or goes up just so far that the end of what it
    /// opened stands 16 points above the message box, and no further than a quarter down what is seen.
    private func opens(
        _ line: XCUIElement, to shown: XCUIElement, until end: () -> CGFloat, in seen: ClosedRange<CGFloat>,
        at row: UInt = #line
    ) {
        let place = line.frame.minY
        line.tap()
        XCTAssertTrue(shown.waitForExistence(timeout: 5), line: row)
        sleep(1)
        let went = place - line.frame.minY
        let quarter = seen.lowerBound + (seen.upperBound - seen.lowerBound) / 4
        let needed = min(end() + went + 16 - seen.upperBound, place - quarter)
        XCTAssertEqual(went, max(0, needed), accuracy: 1, line: row)
    }

    /// Presses it again: it stays there, or comes down with the chat's end where that is in view again.
    private func closes(
        _ line: XCUIElement, _ shown: XCUIElement, end: (() -> CGFloat)? = nil, in seen: ClosedRange<CGFloat>? = nil,
        at row: UInt = #line
    ) {
        let place = line.frame.minY
        line.tap()
        XCTAssertTrue(shown.waitForNonExistence(timeout: 5), line: row)
        sleep(1)
        if let end, let seen, end() <= seen.upperBound + 1 {
            XCTAssertEqual(end(), seen.upperBound, accuracy: 1, line: row)
            XCTAssertGreaterThanOrEqual(line.frame.minY, place - 1, line: row)
        } else {
            XCTAssertEqual(line.frame.minY, place, accuracy: 1, line: row)
        }
    }

    /// What Ghost sent a Software Factory worker is one quiet line in the person's lane, never a
    /// bubble of the person's words; it opens to what was sent, closes again, and what was sent
    /// is copied from a press and hold. The pictures are kept.
    func testFoldsWhatGhostSentAWorker() {
        let app = launch(paired: true)
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Speed up the history page'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        app.swipeUp()
        row.tap()
        XCTAssertTrue(app.chatTitle("Speed up the history page").waitForExistence(timeout: 5))
        let sent = app.buttons["Software Factory: Assignment for worker \"history\""]
        XCTAssertTrue(sent.waitForExistence(timeout: 10))
        XCTAssertFalse(
            app.staticTexts.containing(NSPredicate(format: "label CONTAINS '[auracode project event]'")).firstMatch.exists)
        keep(app, "A worker's assignment, folded")
        // A chat shorter than the screen begins right under the bar.
        XCTAssertLessThan(sent.frame.minY - app.navigationBars.firstMatch.frame.maxY, 30)
        let place = sent.frame.minY
        sent.tap()
        let body = app.staticTexts.containing(NSPredicate(format: "label BEGINSWITH 'Make the history page load faster.'")).firstMatch
        XCTAssertTrue(body.waitForExistence(timeout: 5))
        sleep(1)
        XCTAssertEqual(sent.frame.minY, place, accuracy: 1)
        keep(app, "A worker's assignment, open")
        closes(sent, body)
        // A finger that lands beside its small words hits them too.
        sent.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1)).withOffset(CGVector(dx: 0, dy: 9)).tap()
        XCTAssertTrue(body.waitForExistence(timeout: 5))
        body.press(forDuration: 1.2)
        // The first menu of a simulator that has just started now and then does not come (iOS 26, seen
        // in a film: the press leaves nothing on the screen). The second one does.
        let copy = app.buttons["Copy"].firstMatch
        if !copy.waitForExistence(timeout: 5) { body.press(forDuration: 1.2) }
        XCTAssertTrue(copy.waitForExistence(timeout: 5))
    }

    /// A finished turn's work folds to one row; it opens, a thought in it opens and closes, and the
    /// work folds again. In a chat shorter than the screen nothing that is pressed moves.
    func testOpensAndClosesAThought() {
        let app = launch(paired: true)
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Fix the login form'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        app.swipeUp()
        row.tap()
        XCTAssertTrue(app.chatTitle("Fix the login form").waitForExistence(timeout: 5))
        let worked = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Worked for'")).firstMatch
        XCTAssertTrue(worked.waitForExistence(timeout: 10))
        // The strip above the chat comes a moment after it, and takes its room.
        let strip = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Changes:'")).firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 10))
        sleep(1)
        let place = worked.frame.minY
        worked.tap()
        let fold = app.buttons["Fold the work"]
        XCTAssertTrue(fold.waitForExistence(timeout: 5))
        sleep(1)
        XCTAssertEqual(worked.frame.minY, place, accuracy: 1)
        let thought = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Thought for'")).firstMatch
        XCTAssertTrue(thought.waitForExistence(timeout: 5))
        let line = thought.frame.minY
        thought.tap()
        let words = app.staticTexts["Look at the submit handler first."]
        XCTAssertTrue(words.waitForExistence(timeout: 5))
        sleep(1)
        XCTAssertEqual(thought.frame.minY, line, accuracy: 1)
        closes(thought, words)
        fold.tap()
        XCTAssertTrue(fold.waitForNonExistence(timeout: 5))
        sleep(1)
        XCTAssertEqual(worked.frame.minY, place, accuracy: 1)
    }

    /// An error's detail opens from its card and closes again.
    func testShowsAndHidesAnErrorsDetail() {
        let app = launch(paired: true)
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Speed up the history page'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        app.swipeUp()
        row.tap()
        XCTAssertTrue(app.chatTitle("Speed up the history page").waitForExistence(timeout: 5))
        let show = app.buttons["Show the detail"]
        XCTAssertTrue(show.waitForExistence(timeout: 10))
        sleep(1)
        let place = show.frame.minY
        show.tap()
        let detail = app.staticTexts["exit status 137"]
        XCTAssertTrue(detail.waitForExistence(timeout: 5))
        let hide = app.buttons["Hide the detail"]
        sleep(1)
        XCTAssertEqual(hide.frame.minY, place, accuracy: 1)
        hide.tap()
        XCTAssertTrue(detail.waitForNonExistence(timeout: 5))
        XCTAssertTrue(show.waitForExistence(timeout: 5))
        sleep(1)
        XCTAssertEqual(show.frame.minY, place, accuracy: 1)
    }

    private func keep(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testTheAppPassesTheAccessibilityAudit() throws {
        let app = launch(paired: true)
        // A first launch on a cold simulator takes longer.
        XCTAssertTrue(app.staticTexts["Needs you"].waitForExistence(timeout: 30))
        // Every control is big enough to hit and says what it is.
        try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion]) { issue in
            // System controls the app does not draw are not its to fix.
            issue.element?.elementType == .other && issue.element?.label.isEmpty == true
        }
        // Text follows Dynamic Type. It is checked in a chat: in the Inbox, rows below the card
        // that grows are measured while the list animates them into place, which the audit reads
        // as partial scaling. Those rows were checked by eye at twice the usual size.
        app.swipeUp()
        app.buttons.containing(NSPredicate(format: "label CONTAINS 'Fix the login form'")).firstMatch.tap()
        XCTAssertTrue(app.chatTitle("Fix the login form").waitForExistence(timeout: 5))
        // The branch strip comes with the chat's facts, a moment after the chat: audited once it
        // is there, not while it arrives.
        let strip = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Changes:'")).firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 10))
        sleep(2)
        try app.performAccessibilityAudit(for: [.dynamicType, .sufficientElementDescription, .hitRegion]) { issue in
            // The bar's title is the system's own title menu (rename), drawn at the title's height,
            // as in Apple's apps: not a control the app sizes.
            issue.auditType == .hitRegion && issue.element?.elementType == .button
                && issue.element?.label == "Fix the login form"
        }
    }

    func testQueuesWorkForTonightAndCancelsIt() {
        let app = launch(paired: true)
        let tonight = app.buttons["Tonight"].firstMatch
        XCTAssertTrue(tonight.waitForExistence(timeout: 10))
        tonight.tap()
        XCTAssertTrue(app.staticTexts["Update the dependencies and fix what breaks"].waitForExistence(timeout: 5))
        app.buttons["Queue a task"].tap()
        let goal = app.textViews["What should happen?"].exists
            ? app.textViews["What should happen?"] : app.textFields["What should happen?"]
        XCTAssertTrue(goal.waitForExistence(timeout: 5))
        goal.tap()
        goal.typeText("Make the settings screen load faster")
        app.buttons["Queue for tonight"].tap()
        let queued = app.staticTexts["Make the settings screen load faster"]
        XCTAssertTrue(queued.waitForExistence(timeout: 5))
        queued.swipeLeft()
        app.buttons["Cancel"].firstMatch.tap()
        XCTAssertTrue(queued.waitForNonExistence(timeout: 5))
    }

    func testReadsAChatsChangesAndADiff() {
        let app = launch(paired: true)
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Fix the login form'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        app.swipeUp()
        row.tap()
        let strip = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Changes:'")).firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 10))
        strip.tap()
        XCTAssertTrue(app.staticTexts["Pull request #12"].waitForExistence(timeout: 5))
        app.buttons.containing(NSPredicate(format: "label CONTAINS 'login.ts'")).firstMatch.tap()
        let added = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Added:'")).firstMatch
        XCTAssertTrue(added.waitForExistence(timeout: 5))
    }

    func testRenamesAChat() {
        let app = launch(paired: true)
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Fix the login form'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        app.swipeUp()
        row.tap()
        XCTAssertTrue(app.chatTitle("Fix the login form").waitForExistence(timeout: 5))
        app.buttons["More"].firstMatch.tap()
        app.buttons["Rename"].tap()
        let field = app.textFields["Title"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        field.clearAndType("Check emails first")
        app.alerts.buttons["Rename"].tap()
        XCTAssertTrue(app.chatTitle("Check emails first").waitForExistence(timeout: 5))
    }

    func testEditsAProjectsBrief() {
        let app = launch(paired: true)
        let projects = app.buttons["Projects"].firstMatch
        XCTAssertTrue(projects.waitForExistence(timeout: 10))
        projects.tap()
        app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Ghost,'")).firstMatch.tap()
        app.buttons["Brief"].tap()
        let editor = app.textViews.firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Save"].isEnabled)
        editor.tap()
        editor.typeText(" Keep it short.")
        XCTAssertTrue(app.buttons["Save"].isEnabled)
        app.buttons["Save"].tap()
        XCTAssertTrue(app.buttons["Brief"].waitForExistence(timeout: 5))
    }
}

extension XCUIApplication {
    /// A chat's title in its bar: a menu (rename), so a button, not plain text.
    func chatTitle(_ title: String) -> XCUIElement {
        descendants(matching: .any).matching(NSPredicate(format: "label == %@", title)).firstMatch
    }

    /// Writes what should happen in New work and starts it: the new chat opens by itself.
    func start(_ goal: String) {
        let box = textViews["What should happen?"].exists
            ? textViews["What should happen?"] : textFields["What should happen?"]
        XCTAssertTrue(box.waitForExistence(timeout: 5))
        box.tap()
        box.typeText(goal)
        buttons["Start"].firstMatch.tap()
    }
}

extension XCUIElement {
    /// Replaces what a text field holds.
    func clearAndType(_ text: String) {
        tap()
        if let current = value as? String, !current.isEmpty {
            typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: current.count))
        }
        typeText(text)
    }
}
