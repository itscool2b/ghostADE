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

    func testPhoneCanDeclineTheCurrentSignInAndTurnOffASchedule() {
        let app = XCUIApplication()
        app.launchArguments = ["-GhostBackend", "mock", "-GhostMockPaired", "-GhostMockControls"]
        app.launch()
        let number = app.staticTexts["Sign-in number 48"]
        XCTAssertTrue(number.waitForExistence(timeout: 12))
        XCTAssertTrue(app.buttons["Approve"].firstMatch.exists)
        app.buttons["Deny"].firstMatch.tap()
        XCTAssertTrue(number.waitForNonExistence(timeout: 5))
        app.buttons["Projects"].firstMatch.tap()
        let project = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Ghost,'")).firstMatch
        XCTAssertTrue(project.waitForExistence(timeout: 10))
        project.tap()
        XCTAssertTrue(app.buttons["Schedules"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["Schedules"].firstMatch.tap()
        XCTAssertTrue(app.staticTexts["Daily checks"].waitForExistence(timeout: 5))
        let run = app.buttons["Run now"].firstMatch
        let off = app.buttons["Turn off"].firstMatch
        XCTAssertTrue(run.isHittable && off.isHittable)
        XCTAssertFalse(run.frame.intersects(off.frame))
        off.tap()
        XCTAssertTrue(app.staticTexts["Off"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Turn off"].firstMatch.exists)
    }

    func testFailedChecksShowTheTailBeforeSending() {
        let app = launch(paired: true)
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Fix the login form'")).firstMatch
        XCTAssertTrue(row.waitForExistence(timeout: 10))
        app.swipeUp()
        row.tap()
        let strip = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Checks failed'")).firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 10))
        strip.tap()
        XCTAssertTrue(app.staticTexts["The login form accepted an empty email."].waitForExistence(timeout: 10))
        XCTAssertTrue(app.buttons["Send to the agent"].firstMatch.exists)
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
        let check = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Checks failed'")).firstMatch
        var covered: [String] = []
        func look(_ when: String) {
            // The pill's button reaches 8 points above its glass, for the finger.
            let room = pill.frame.minY + 8 - last.frame.maxY
            if room < 0 { covered.append("\(when): \(Int(-room)) points under the box") }
        }
        for opening in 1...6 {
            row.tap()
            XCTAssertTrue(last.waitForExistence(timeout: 10))
            XCTAssertTrue(check.waitForExistence(timeout: 5))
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

    /// A server's whole form. Its mistakes are said at their fields and the view goes to the first; what is
    /// written in stands over the keyboard with its question, the message box out of the way; and what was
    /// filled in is what is sent. The pictures are kept.
    func testFillsInAServersForm() throws {
        let app = launch(paired: true)
        ask(app, "Set up the preview")
        XCTAssertTrue(app.buttons["Decline"].isHittable)
        keep(app, "A form's end")
        app.swipeDown(velocity: .fast)
        XCTAssertTrue(app.staticTexts["From the deploy MCP server."].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["Latest"].exists)
        keep(app, "A form")
        let name = app.textFields["Project name"], box = message(app).frame.height, room = name.frame.height
        try app.performAccessibilityAudit(for: [.sufficientElementDescription, .hitRegion, .dynamicType]) { issue in
            // The bar's title is the system's own (see the audit of a chat).
            issue.auditType == .hitRegion && issue.element?.label == "New chat"
        }
        // It drew all of this at every text size. What is written in is as high as it was again.
        XCTAssertEqual(message(app).frame.height, box, accuracy: 1)

        reach(app.buttons["Answer"], in: app)
        app.buttons["Answer"].tap()
        let missing = app.staticTexts["Project name is required."]
        XCTAssertTrue(missing.waitForExistence(timeout: 5))
        isWritten(in: name, app)
        XCTAssertLessThan(missing.frame.maxY, app.buttons["Done"].frame.minY)
        XCTAssertTrue(app.staticTexts["Choose one for Region."].exists)
        XCTAssertFalse(app.buttons["Previous field"].isEnabled)
        keep(app, "A form's mistakes")
        name.typeText("preview-1")
        XCTAssertTrue(missing.waitForNonExistence(timeout: 5))
        XCTAssertEqual(name.frame.height, room, accuracy: 0.5)

        // From one to the next, whatever stands between them.
        let copies = app.textFields["Copies (optional)"]
        app.buttons["Next field"].tap()
        isWritten(in: copies, app)
        copies.typeText(XCUIKeyboardKey.delete.rawValue + "3")
        let others = [
            ("Memory in GB (optional)", "1,5"), ("Hours from UTC (optional)", "-5"), ("Email (optional)", "team@example.com"),
            ("Which address should it call once the preview is live and every one of its checks has passed? (optional)",
             "https://example.com/hook"),
        ]
        for (label, words) in others {
            app.buttons["Next field"].tap()
            isWritten(in: app.textFields[label], app)
            app.textFields[label].typeText(words)
        }
        keep(app, "What is written in")
        app.buttons["Next field"].tap()
        let words = app.textViews["Words for the team"].exists
            ? app.textViews["Words for the team"] : app.textFields["Words for the team"]
        isWritten(in: words, app)
        XCTAssertFalse(app.buttons["Next field"].isEnabled)
        // Return adds a line here.
        words.typeText("\nBye.")
        XCTAssertTrue((words.value as? String ?? "").hasSuffix("\nBye."), "Written: \(words.value ?? "")")
        app.buttons["Done"].tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertTrue(message(app).waitForExistence(timeout: 5))

        let tokyo = app.buttons["Tokyo"]
        reach(tokyo, in: app)
        let place = tokyo.frame.minY
        tokyo.tap()
        XCTAssertTrue(app.staticTexts["Choose one for Region."].waitForNonExistence(timeout: 5))
        XCTAssertTrue(tokyo.isSelected)
        XCTAssertEqual(tokyo.frame.minY, place, accuracy: 1)
        let tell = app.switches.matching(NSPredicate(format: "label BEGINSWITH 'Email me when it is live'")).firstMatch
        reach(tell, in: app)
        tell.tap()
        XCTAssertEqual(tell.value as? String, "1")

        // A day is taken from the calendar at Done alone.
        let until = app.buttons["Take it down on (optional)"]
        reach(until, in: app)
        until.tap()
        XCTAssertTrue(app.datePickers.firstMatch.waitForExistence(timeout: 5))
        sleep(1)
        keep(app, "A form's calendar")
        app.buttons["Cancel"].tap()
        XCTAssertTrue(app.datePickers.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertEqual(until.value as? String, "Choose a date")
        until.tap()
        XCTAssertTrue(app.datePickers.firstMatch.waitForExistence(timeout: 5))
        app.buttons["Done"].tap()
        XCTAssertTrue(app.datePickers.firstMatch.waitForNonExistence(timeout: 5))
        XCTAssertNotEqual(until.value as? String, "Choose a date")

        reach(app.buttons["Answer"], in: app)
        app.buttons["Answer"].tap()
        XCTAssertTrue(app.staticTexts["Thanks. All of it is set up."].waitForExistence(timeout: 10))
        openWork(app)
        let given = "You answered: preview-1 · Tokyo · 3 · 1.5 · -5 · Yes · team@example.com · https://example.com/hook ·"
        let line = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", given)).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 5))
        XCTAssertTrue(line.isHittable)
        keep(app, "An answered form")
    }

    /// A form of an agent's own: words written beside its choices choose "Other", and go with it. What was
    /// filled in stays through a refused answer and through leaving the chat.
    func testFillsInAnAgentsForm() {
        let app = launch(paired: true)
        ask(app, "Set up the project")
        let own = app.textFields["Other answer (optional)"], other = app.buttons["Other"]
        reach(own, in: app)
        own.tap()
        isWritten(in: own, app)
        own.typeText("Depot")
        XCTAssertTrue(other.isSelected)
        XCTAssertTrue(app.buttons["Home"].isSelected)
        app.buttons["Done"].tap()
        let name = app.textFields["Project name"]
        reach(name, in: app)
        name.tap()
        isWritten(in: name, app)
        name.typeText("taken")
        app.buttons["Done"].tap()

        reach(app.buttons["Answer"], in: app)
        app.buttons["Answer"].tap()
        let refused = app.staticTexts["A project has that name already."]
        XCTAssertTrue(refused.waitForExistence(timeout: 10))
        sleep(1)
        XCTAssertTrue(refused.isHittable)
        XCTAssertTrue(app.buttons["Answer"].isEnabled)
        keep(app, "A refused answer")

        app.navigationBars.buttons.firstMatch.tap()
        let back = app.buttons["Answer in the chat"].firstMatch
        XCTAssertTrue(back.waitForExistence(timeout: 10))
        back.tap()
        XCTAssertTrue(app.buttons["Dismiss"].waitForExistence(timeout: 10))
        sleep(1)
        reach(other, in: app)
        XCTAssertEqual(own.value as? String, "Depot")
        other.tap()
        XCTAssertFalse(other.isSelected)
        XCTAssertNotEqual(own.value as? String, "Depot")
        reach(name, in: app)
        XCTAssertEqual(name.value as? String, "taken")
        name.clearAndType("orbit")
        app.buttons["Done"].tap()
        reach(app.buttons["Answer"], in: app)
        app.buttons["Answer"].tap()
        XCTAssertTrue(app.staticTexts["Thanks. All of it is set up."].waitForExistence(timeout: 10))
        openWork(app)
        let line = app.buttons["You answered: orbit · 2 · Home · No · Keep it small. Thanks. · Set up the project A few things I cannot guess."]
        XCTAssertTrue(line.waitForExistence(timeout: 5))
    }

    /// A form is declined, and a question dismissed; one answered in words of one's own takes them from the
    /// keyboard as they stand in the field.
    func testDeclinesDismissesAndAnswersInOnesOwnWords() {
        let app = launch(paired: true)
        ask(app, "Set up the project")
        app.buttons["Decline"].tap()
        XCTAssertTrue(app.staticTexts["Then I leave it as it is."].waitForExistence(timeout: 10))
        openWork(app)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'You declined'")).firstMatch.waitForExistence(timeout: 5))
        send(app, "Tidy the versions")
        let dismiss = app.buttons["Dismiss"]
        XCTAssertTrue(dismiss.waitForExistence(timeout: 10))
        sleep(1)
        XCTAssertFalse(app.buttons["Answer"].isEnabled)
        dismiss.tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label == 'Then I leave it as it is.'")).element(boundBy: 1)
            .waitForExistence(timeout: 10))
        openWork(app)
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Dismissed'")).firstMatch.waitForExistence(timeout: 5))
        send(app, "Tidy the versions, please")
        XCTAssertTrue(dismiss.waitForExistence(timeout: 10))
        sleep(1)
        let length = app.textFields["Something else"].firstMatch
        reach(length, in: app)
        length.tap()
        isWritten(in: length, app)
        length.typeText("Three")
        app.buttons["Next field"].tap()
        let versions = app.textFields.matching(NSPredicate(format: "placeholderValue == 'Something else'")).element(boundBy: 1)
        isWritten(in: versions, app)
        versions.typeText("Those of the summer")
        keep(app, "Questions, answered in words")
        app.buttons["Done"].tap()
        reach(app.buttons["Answer"], in: app)
        app.buttons["Answer"].tap()
        XCTAssertTrue(dismiss.waitForNonExistence(timeout: 10))
        openWork(app)
        let line = app.buttons.matching(
            NSPredicate(format: "label BEGINSWITH 'You answered: Three · Those of the summer'")).firstMatch
        XCTAssertTrue(line.waitForExistence(timeout: 5))
    }

    /// Starts a chat whose agent asks before it begins.
    private func ask(_ app: XCUIApplication, _ goal: String) {
        let work = app.buttons["New work"].firstMatch
        XCTAssertTrue(work.waitForExistence(timeout: 10))
        work.tap()
        app.start(goal)
        XCTAssertTrue(app.buttons["Dismiss"].waitForExistence(timeout: 15))
        sleep(1)
    }

    /// The keyboard writes into a field, which stands over it with its question. The message box is out of the
    /// way, and nothing offers a way back over it.
    private func isWritten(in field: XCUIElement, _ app: XCUIApplication, at row: UInt = #line) {
        XCTAssertTrue(field.waitForExistence(timeout: 5), line: row)
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), line: row)
        XCTAssertTrue(app.buttons["Done"].waitForExistence(timeout: 5), line: row)
        sleep(1)
        XCTAssertEqual(field.value(forKey: "hasKeyboardFocus") as? Bool, true, line: row)
        // Its question is a line at least, and the field has 12 points around its words.
        XCTAssertGreaterThanOrEqual(field.frame.minY - 40, app.navigationBars.firstMatch.frame.maxY, line: row)
        XCTAssertLessThanOrEqual(field.frame.maxY + 12, app.buttons["Done"].frame.minY, line: row)
        XCTAssertFalse(app.buttons["Latest"].exists, line: row)
        XCTAssertFalse(message(app).exists, line: row)
    }

    /// Moves the list until something in it stands clear of the bar and of the message box. It shows on under
    /// both, where XCTest takes what a finger does not reach for something to press.
    private func reach(_ one: XCUIElement, in app: XCUIApplication, at row: UInt = #line) {
        let bar = app.navigationBars.firstMatch, box = message(app)
        XCTAssertTrue(one.waitForExistence(timeout: 5), line: row)
        XCTAssertTrue(box.waitForExistence(timeout: 5), line: row)
        for _ in 1...12 {
            // The pill that names the agent stands on the message box.
            let top = bar.frame.maxY, foot = box.frame.minY - 56, place = one.frame
            if place.minY >= top, place.maxY <= foot { return }
            let middle = (top + foot) / 2, most = foot - top - 40
            let far = max(-most, min(most, middle - place.midY))
            // A flick runs past the field in both directions when the keyboard leaves little room.
            finger(app, middle - far / 2)
                .press(forDuration: 0.05, thenDragTo: finger(app, middle + far / 2), withVelocity: .slow, thenHoldForDuration: 0.35)
        }
        XCTFail("\(one) is out of reach", line: row)
    }

    private func finger(_ app: XCUIApplication, _ y: CGFloat) -> XCUICoordinate {
        app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.midX, dy: y))
    }

    /// What was answered goes with the rest of the work, which folds away as the turn ends: opens that of the last.
    private func openWork(_ app: XCUIApplication, at row: UInt = #line) {
        XCTAssertTrue(app.buttons["Stop"].waitForNonExistence(timeout: 15), line: row)
        sleep(1)
        let work = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Worked for'"))
        XCTAssertGreaterThan(work.count, 0, line: row)
        work.element(boundBy: work.count - 1).tap()
        sleep(1)
    }

    private func message(_ app: XCUIApplication) -> XCUIElement {
        app.textViews["Message"].exists ? app.textViews["Message"] : app.textFields["Message"]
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
