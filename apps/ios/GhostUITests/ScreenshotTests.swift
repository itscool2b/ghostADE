import UIKit
import XCTest

/// Light and dark, at the usual text size and a large one, on every main screen: the
/// welcome, pairing and what follows it, Search and a search that finds nothing; the Inbox, New
/// work, Settings, Projects and a project, Tonight, a chat, its changes, a request, answered and opened
/// again, an answered question, and a form with its mistakes. The light screens come at the largest text
/// size too. The screenshots are kept in the test results. Run on purpose only
/// (`TEST_RUNNER_GHOST_SCREENSHOTS=1`, or the iPhone app workflow's screenshots input): it is ten
/// launches, minutes in all.
final class ScreenshotTests: XCTestCase {
    static let sizes = [("usual", "UICTContentSizeCategoryL"), ("large", "UICTContentSizeCategoryAccessibilityL")]

    override func setUp() {
        continueAfterFailure = true
    }

    func testBothLooksOnTheMainScreens() throws {
        try onPurpose()
        for appearance in ["light", "dark"] {
            for (size, category) in Self.sizes { screens(appearance, size, category) }
        }
    }

    /// Words that are whole at the largest size of all are whole at every other. This one is to be looked at: a
    /// row that stands too far down there to be found is only missing among the pictures.
    func testTheLargestText() throws {
        try onPurpose()
        XCTExpectFailure("A row may stand too far down to be found.", strict: false)
        screens("light", "largest", "UICTContentSizeCategoryAccessibilityXXXL")
    }

    private func onPurpose() throws {
        try XCTSkipUnless(
            ProcessInfo.processInfo.environment["GHOST_SCREENSHOTS"] == "1",
            "Screenshots run on purpose: GHOST_SCREENSHOTS=1.")
    }

    private func screens(_ appearance: String, _ size: String, _ category: String) {
        let name = "\(appearance) \(size)"
        let look = ["-appearance", appearance, "-UIPreferredContentSizeCategoryName", category]
        firstRun(name, look)
        mainScreens(name, look)
        phoneControls(name, look)
    }

    private func phoneControls(_ name: String, _ look: [String]) {
        let app = XCUIApplication()
        app.launchArguments = ["-GhostBackend", "mock", "-GhostMockPaired", "-GhostMockControls"] + look
        app.launch()
        defer { app.terminate() }
        guard app.staticTexts["Sign-in number 48"].waitForExistence(timeout: 15) else {
            XCTFail("No sign-in in the Inbox")
            return
        }
        shoot(app, "\(name): sign in a bot")
        let deny = app.buttons["Deny"].firstMatch
        reach(deny, in: app) { $0.swipeUp() }
        deny.tap()
        app.buttons["Projects"].firstMatch.tap()
        let project = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Ghost,'")).firstMatch
        reach(project, in: app) { $0.swipeUp() }
        project.tap()
        let schedules = app.buttons["Schedules"].firstMatch
        guard schedules.waitForExistence(timeout: 5) else { return XCTFail("Missing Schedules") }
        schedules.tap()
        guard app.staticTexts["Daily checks"].waitForExistence(timeout: 10) else { return XCTFail("No schedule") }
        shoot(app, "\(name): schedules")
        app.buttons["Done"].firstMatch.tap()
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Fix the login form'")).firstMatch
        reach(row, in: app) { $0.swipeUp() }
        row.tap()
        let checks = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Checks failed'")).firstMatch
        guard checks.waitForExistence(timeout: 10) else { return XCTFail("No checks") }
        checks.tap()
        guard app.buttons["Send to the agent"].firstMatch.waitForExistence(timeout: 10) else {
            return XCTFail("No check tail")
        }
        shoot(app, "\(name): check output")
        app.buttons["Done"].firstMatch.tap()
        let pill = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Model and agent:'")).firstMatch
        guard pill.waitForExistence(timeout: 10) else { return XCTFail("Missing options") }
        pill.tap()
        let cost = app.staticTexts["Fast uses more of your plan."].firstMatch
        reach(cost, in: app) { $0.swipeUp() }
        shoot(app, "\(name): speed")
    }

    /// Scrolls until a row can be pressed: the larger the text, the further it stands, and a list has no row it
    /// never showed.
    private func reach(_ row: XCUIElement, in app: XCUIApplication, _ scroll: (XCUIApplication) -> Void) {
        for _ in 1...6 where !(row.exists && row.isHittable) {
            scroll(app)
            sleep(1)
        }
    }

    /// Before any computer: the welcome, the pairing sheet's question and its answer; then, with
    /// the demo computer just paired, Search and a search that finds nothing.
    private func firstRun(_ name: String, _ look: [String]) {
        // Text on the clipboard, so the welcome's Paste is drawn as it is once a link was copied.
        // A test runs on the main thread.
        MainActor.assumeIsolated { UIPasteboard.general.string = "https://onghost.dev/pair" }
        let app = XCUIApplication()
        app.launchArguments = ["-GhostBackend", "mock"] + look
        app.launch()
        defer { app.terminate() }
        guard app.staticTexts["Ghost on your iPhone"].waitForExistence(timeout: 30) else {
            XCTFail("\(name): the welcome did not show")
            return
        }
        sleep(2)
        shoot(app, "\(name): welcome")
        app.buttons["Use the demo computer"].tap()
        guard app.staticTexts["Pair with this computer?"].waitForExistence(timeout: 10) else {
            XCTFail("\(name): the pairing sheet did not show")
            return
        }
        sleep(1)
        shoot(app, "\(name): pair")
        app.buttons["Pair"].tap()
        guard app.staticTexts["Paired with Studio"].waitForExistence(timeout: 15) else {
            XCTFail("\(name): pairing did not finish")
            return
        }
        sleep(1)
        shoot(app, "\(name): paired")
        // Notifications are offered once, right after the first pairing.
        if app.buttons["Not now"].exists {
            app.buttons["Not now"].tap()
        } else {
            app.buttons["Open Studio"].tap()
        }

        let search = app.buttons["Search"].firstMatch
        guard search.waitForExistence(timeout: 10) else {
            XCTFail("\(name): the Search tab did not show")
            return
        }
        search.tap()
        guard app.segmentedControls.firstMatch.waitForExistence(timeout: 10) else {
            XCTFail("\(name): Search did not open")
            return
        }
        sleep(1)
        shoot(app, "\(name): Search")
        let field = app.searchFields.firstMatch
        guard field.waitForExistence(timeout: 5) else {
            XCTFail("\(name): the search field did not show")
            return
        }
        field.tap()
        field.typeText("qqzx")
        if app.staticTexts["No results for \u{201C}qqzx\u{201D}"].waitForExistence(timeout: 10) {
            sleep(1)
            shoot(app, "\(name): no results")
        } else {
            XCTFail("\(name): a search for nothing said nothing")
        }
    }

    /// With the demo computer paired: the Inbox and the sheets it opens, Projects and a project,
    /// Tonight, then a chat and its changes (a chat hides the tabs, so it comes last), and what the
    /// agent of a new one asks.
    private func mainScreens(_ name: String, _ look: [String]) {
        let app = XCUIApplication()
        app.launchArguments = ["-GhostBackend", "mock", "-GhostMockPaired"] + look
        app.launch()
        defer { app.terminate() }
        guard app.staticTexts["Needs you"].waitForExistence(timeout: 30) else {
            XCTFail("\(name): the Inbox did not show")
            return
        }
        sleep(1)
        shoot(app, "\(name): Inbox")

        app.buttons["New work"].firstMatch.tap()
        if app.buttons["Start"].waitForExistence(timeout: 10) {
            sleep(1)
            shoot(app, "\(name): New work")
        } else {
            XCTFail("\(name): New work did not open")
        }
        app.buttons["Cancel"].firstMatch.tap()

        let settings = app.buttons["Settings"].firstMatch
        if settings.waitForExistence(timeout: 10) {
            settings.tap()
            if app.navigationBars["Settings"].waitForExistence(timeout: 10) {
                sleep(1)
                shoot(app, "\(name): Settings")
            } else {
                XCTFail("\(name): Settings did not open")
            }
            app.buttons["Done"].firstMatch.tap()
        } else {
            XCTFail("\(name): the Settings button did not come back after New work")
        }

        let projects = app.buttons["Projects"].firstMatch
        if projects.waitForExistence(timeout: 10) {
            projects.tap()
            let project = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Ghost,'")).firstMatch
            if project.waitForExistence(timeout: 10) {
                sleep(1)
                shoot(app, "\(name): Projects")
                project.tap()
                if app.buttons["Brief"].waitForExistence(timeout: 10) {
                    sleep(1)
                    shoot(app, "\(name): project")
                } else {
                    XCTFail("\(name): the project did not open")
                }
            } else {
                XCTFail("\(name): Projects did not show")
            }
        }

        let tonight = app.buttons["Tonight"].firstMatch
        if tonight.waitForExistence(timeout: 5) {
            tonight.tap()
            if app.staticTexts["Update the dependencies and fix what breaks"].waitForExistence(timeout: 10) {
                sleep(1)
                shoot(app, "\(name): Tonight")
            } else {
                XCTFail("\(name): Tonight did not show")
            }
        } else {
            XCTFail("\(name): the Tonight tab did not show")
        }

        app.buttons["Inbox"].firstMatch.tap()
        guard app.staticTexts["Needs you"].waitForExistence(timeout: 10) else {
            XCTFail("\(name): the Inbox did not come back")
            return
        }
        // The row starts under the strip above the tabs; the list scrolls it clear.
        app.swipeUp()
        let row = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Fix the login form'")).firstMatch
        reach(row, in: app) { $0.swipeUp() }
        guard row.waitForExistence(timeout: 5) else {
            XCTFail("\(name): the chat's row did not show")
            return
        }
        row.tap()
        guard app.staticTexts["Why does the login form submit empty emails?"].waitForExistence(timeout: 10) else {
            XCTFail("\(name): the chat did not open")
            return
        }
        sleep(1)
        shoot(app, "\(name): chat")
        let strip = app.buttons.containing(NSPredicate(format: "label BEGINSWITH 'Changes:'")).firstMatch
        if strip.waitForExistence(timeout: 5) {
            strip.tap()
            if app.staticTexts["Pull request #12"].waitForExistence(timeout: 5) {
                shoot(app, "\(name): changes")
            } else {
                XCTFail("\(name): the changes did not open")
            }
            app.buttons["Done"].firstMatch.tap()
        } else {
            XCTFail("\(name): the chat's branch strip did not show")
        }

        app.navigationBars.buttons.firstMatch.tap()
        let work = app.buttons["New work"].firstMatch
        guard work.waitForExistence(timeout: 10) else {
            XCTFail("\(name): the Inbox did not come back from the chat")
            return
        }
        work.tap()
        app.start("Refuse an empty email")
        guard app.buttons["Show all 17 lines"].waitForExistence(timeout: 15) else {
            XCTFail("\(name): the agent did not ask")
            return
        }
        sleep(1)
        shoot(app, "\(name): request")
        app.buttons["Allow once"].firstMatch.tap()
        let worked = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Worked for'")).firstMatch
        guard worked.waitForExistence(timeout: 15) else {
            XCTFail("\(name): the turn did not end")
            return
        }
        worked.tap()
        let answered = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'You chose: Allow once'")).firstMatch
        guard answered.waitForExistence(timeout: 5) else {
            XCTFail("\(name): the answered request does not show")
            return
        }
        sleep(1)
        shoot(app, "\(name): answered")
        answered.tap()
        sleep(1)
        shoot(app, "\(name): answered, open")

        app.navigationBars.buttons.firstMatch.tap()
        let asked = app.buttons.containing(NSPredicate(format: "label CONTAINS 'Tidy the changelog'")).firstMatch
        XCTAssertTrue(app.buttons["New work"].firstMatch.waitForExistence(timeout: 10))
        reach(asked, in: app) { $0.swipeDown() }
        guard asked.waitForExistence(timeout: 10) else {
            XCTFail("\(name): the Inbox did not come back from the new chat")
            return
        }
        asked.tap()
        let question = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'You answered: One sentence'")).firstMatch
        guard question.waitForExistence(timeout: 10) else {
            XCTFail("\(name): the answered question does not show")
            return
        }
        // In large text it stands above what is seen of the chat's end.
        sleep(1)
        reach(question, in: app) { $0.swipeDown() }
        sleep(1)
        shoot(app, "\(name): question")
        question.tap()
        sleep(1)
        shoot(app, "\(name): question, open")

        app.navigationBars.buttons.firstMatch.tap()
        guard work.waitForExistence(timeout: 10) else {
            XCTFail("\(name): the Inbox did not come back from the question")
            return
        }
        work.tap()
        app.start("Set up the preview")
        form(app, name)
    }

    /// A form with a field of every kind: its end, its mistakes over the keyboard, then all of it from its head.
    private func form(_ app: XCUIApplication, _ name: String) {
        let answer = app.buttons["Answer"], dismiss = app.buttons["Dismiss"]
        guard dismiss.waitForExistence(timeout: 15) else {
            XCTFail("\(name): the form does not show")
            return
        }
        sleep(1)
        shoot(app, "\(name): form, its end")
        reach(answer, in: app) { $0.swipeUp() }
        answer.tap()
        guard app.buttons["Done"].waitForExistence(timeout: 10) else {
            XCTFail("\(name): the form's mistakes do not show")
            return
        }
        sleep(1)
        shoot(app, "\(name): form, its mistakes")
        app.buttons["Done"].tap()
        sleep(1)
        for page in 1...12 {
            shoot(app, "\(name): form, \(page)")
            if dismiss.exists, dismiss.isHittable { break }
            app.swipeUp()
            sleep(1)
        }
    }

    private func shoot(_ app: XCUIApplication, _ name: String) {
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}
