import Foundation
import GhostWire
import Testing

@testable import GhostTranscript

// What the goldens cannot see: revisions and render reuse (which the desktop gets from object
// identity), purity of the value types, and the JavaScript semantics the port leans on.

private func entries(_ events: [(String?, GhostEvent)], from first: Int64 = 0) -> [Entry] {
    events.enumerated().map { .event(seq: first + Int64($0.offset), turnId: $0.element.0, event: $0.element.1) }
}

private let start = GhostEvent.turnStarted(turnId: "t1", promptId: nil)
private let read = GhostEvent.toolCall(ToolCall(toolCallId: "a", kind: .read, title: "Read a", status: .inProgress))

@Suite("Revisions and render reuse")
struct RevisionTests {
    @Test func reusesATurnWhileNothingShownChanges() {
        var cache = RenderCache()
        var model = Transcript.empty().applying(entries([(nil, start), (nil, read)]))
        let before = cache.render(model, live: true)[0]
        #expect(cache.render(model, live: true)[0].revision == before.revision)
        model = reduce(model, seq: 3, turnId: nil, event: .thoughtDelta(thoughtId: "th", text: "Hmm"))
        let thinking = cache.render(model, live: true)[0]
        #expect(thinking.revision != before.revision)
        model = reduce(model, seq: 4, turnId: nil, event: .thoughtDelta(thoughtId: "th", text: ", then"))
        let next = cache.render(model, live: true)[0]
        #expect(next.revision != thinking.revision)
        #expect(next.items.last?.thinking == true)
        // The same model not live renders apart from live.
        #expect(cache.render(model, live: false)[0].revision != next.revision)
    }

    @Test func revisionsChangeOnlyWhereTheReducerTouched() {
        let model = Transcript.empty().applying(
            entries([
                (nil, start), (nil, .messageDelta(messageId: "m", text: "a")),
                (nil, .turnEnded(turnId: "t1", stopReason: .endTurn, usage: nil, durationMs: nil, recovered: false)),
                (nil, .notice(level: .info, message: "between")),
            ]))
        let first = renderTranscript(model, live: true)
        let later = model.applying(entries([(nil, .notice(level: .info, message: "more"))], from: 9))
        let second = renderTranscript(later, live: true)
        #expect(second[0].revision == first[0].revision)
        #expect(second[1].revision != first[1].revision)
        #expect(second[1].items[0].revision == first[1].items[0].revision)
        // An update to an earlier turn's message gives that turn a new revision.
        let updated = later.applying(entries([(nil, .messageDelta(messageId: "m", text: "b"))], from: 10))
        #expect(renderTranscript(updated, live: true)[0].revision != second[0].revision)
    }

    @Test func cachedRenderingEqualsAFreshOne() {
        var cache = RenderCache()
        var model = Transcript.empty()
        let events: [GhostEvent] = [
            start, read, .thoughtDelta(thoughtId: "th", text: ""),
            .toolUpdate(ToolUpdate(toolCallId: "a", status: .completed)),
            .thoughtCompleted(thoughtId: "th", durationMs: 0),
            .turnEnded(turnId: "t1", stopReason: .cancelled, usage: nil, durationMs: 5, recovered: false),
        ]
        for (index, event) in events.enumerated() {
            model = reduce(model, seq: Int64(index), turnId: nil, event: event)
            for live in [true, false] {
                #expect(cache.render(model, live: live) == renderTranscript(model, live: live))
            }
        }
    }

    /// What a call's mark shows can change with an answer alone: no event names the call again.
    @Test func anAnswerDrawsItsFailedCallAgain() {
        var cache = RenderCache()
        let reject = PermissionOption(optionId: "no", kind: .rejectOnce, label: "Reject")
        let ask = PermissionRequest(requestId: "r", toolCallId: "a", title: "Read a", options: [reject])
        let events: [GhostEvent] = [
            start, read, .permissionRequested(ask), .toolUpdate(ToolUpdate(toolCallId: "a", status: .failed)),
        ]
        var model = Transcript.empty().applying(entries(events.map { (nil, $0) }))
        let failed = cache.render(model, live: true)[0]
        #expect(failed.items.first?.display == .failed)
        let refusal = PermissionDecision.selected(optionId: "no", plan: nil)
        model = reduce(
            model, seq: 9, turnId: nil, event: .permissionResolved(requestId: "r", decision: refusal, by: .user))
        let declined = cache.render(model, live: true)[0]
        #expect(declined.items.first?.display == .declined)
        #expect(declined.items.first?.revision == failed.items.first?.revision)
        #expect(declined.revision != failed.revision)
    }
}

@Suite("A turn's rows")
struct TurnRowTests {
    private func rows(_ events: [GhostEvent], apart: Bool = false) -> [TurnRow] {
        let model = Transcript.empty().applying(entries([(nil, start)] + events.map { (nil, $0) }))
        return turnRows(renderTranscript(model, live: true)[0].items, apart: apart)
    }

    private func thought(_ id: String, _ words: String) -> [GhostEvent] {
        [.thoughtDelta(thoughtId: id, text: words), .thoughtCompleted(thoughtId: id, durationMs: 4_000)]
    }

    private func call(_ id: String) -> GhostEvent {
        .toolCall(ToolCall(toolCallId: id, kind: .read, title: "Read \(id)", status: .completed))
    }

    /// Each row by its id, a stretch with what it opens to.
    private func said(_ rows: [TurnRow]) -> [String] {
        rows.map { row in
            guard case .steps(let steps) = row.kind else { return row.id }
            return "\(row.id) [\(steps.map(\.key).joined(separator: " "))]"
        }
    }

    /// Among calls a thought without words says nothing: one call beside it stands alone, as itself. The
    /// stretch still goes by it, so it stays open as the first call joins.
    @Test func aStretchHoldsWhatThereIsToRead() {
        let quiet = thought("q", " \n"), loud = thought("l", "Look first.")
        #expect(said(rows(quiet)) == ["steps:thought:q [thought:q]"])
        #expect(said(rows(quiet + [call("a")])) == ["steps:thought:q [tool:a]"])
        #expect(said(rows([call("a")] + quiet)) == ["steps:tool:a [tool:a]"])
        #expect(said(rows(loud + [call("a")] + quiet + [call("b")])) == ["steps:thought:l [thought:l tool:a tool:b]"])
        let message = GhostEvent.messageDelta(messageId: "m", text: "Now the test.")
        #expect(said(rows([call("a"), message, call("b")])) == ["steps:tool:a [tool:a]", "message:m", "steps:tool:b [tool:b]"])
        // Unfolded, the work of a finished turn has a row for each, how long it took among them.
        #expect(
            said(rows(loud + [call("a"), call("b")] + quiet, apart: true))
                == ["thought:l", "steps:tool:a [tool:a tool:b]", "thought:q"])
    }

    @Test func saysARepeatedStatusOnce() {
        func notice(_ words: String, _ level: NoticeLevel = .info) -> GhostEvent { .notice(level: level, message: words) }
        func words(_ events: [GhostEvent]) -> [String] {
            rows(events).compactMap { row in
                if case .item(let item) = row.kind, case .notice(let notice) = item.content { notice.message } else { nil }
            }
        }
        #expect(words([notice("Compacting"), notice("Compacting"), notice("Compacting"), notice("Done")]) == ["Compacting", "Done"])
        #expect(words([notice("Compacting"), call("a"), notice("Compacting")]) == ["Compacting", "Compacting"])
        #expect(words([notice("Slow", .warning), notice("Slow", .warning), notice("Slow")]) == ["Slow", "Slow", "Slow"])
    }

    /// A message still on its way to a turn that is over has nobody left who could take it.
    @Test func saysWhatBecameOfAMessageToARunningTurn() {
        func words(_ state: SteeringState?, settled: Bool) -> String? {
            let steering = state.map { Steering(state: $0, detail: nil) }
            return steeringWords(steeringState(UserItem(key: "user:s", text: "And the footer", steering: steering), settled: settled))
        }
        #expect(words(.pending, settled: false) == "Steering the turn")
        #expect(words(.pending, settled: true) == "Delivery unconfirmed")
        #expect(words(.unconfirmed, settled: false) == "Delivery unconfirmed")
        #expect(words(.rejected, settled: true) == "The agent did not take this mid-turn")
        #expect(words(.accepted, settled: true) == nil)
        #expect(words(nil, settled: true) == nil)
    }
}

@Suite("A request in the Inbox")
struct InboxRequestTests {
    private func ask(_ more: String) throws -> InboxSnapshot.Request {
        let json = #"{"id":"p1","kind":"permission","title":"Install the packages"\#(more)}"#
        return try JSONDecoder().decode(InboxSnapshot.Request.self, from: Data(json.utf8))
    }

    @Test func showsAllThatTheComputerSends() throws {
        let lines = String(repeating: #"a\n"#, count: 13)
        let rest = #"[{"name":"cwd","text":"/w\u202e"},{"name":"env","text":"\#(lines)"}]"#
        let held = askedRest(try ask(#","partial":true,"rest":\#(rest)"#))
        #expect(held.rows.map(\.key) == ["cwd", "env"])
        #expect(held.rows.first?.text == "/w<U+202E>")
        #expect(held.rows.map(\.more) == [nil, "Show all 13 lines"])
        #expect(!held.rows.contains { $0.said || $0.change })
        #expect(held.missing == nil)
    }

    @Test func saysThatTheChatHasWhatItWasNotSent() throws {
        #expect(askedRest(try ask(#","partial":true"#)).missing == "This is not all of it.")
        #expect(askedRest(try ask(#","partial":true,"rest":[]"#)).missing == "This is not all of it.")
        #expect(askedRest(try ask(#","partial":false"#)).missing == nil)
        // Before 0.30 a command came as its description alone, and nothing said that it was one.
        #expect(askedRest(try ask("")).missing == "There may be more to it.")
    }
}

@Suite("A question from a newer computer")
struct NewerQuestionTests {
    private func settled(_ prompt: String, _ answer: String, by: ResolvedBy = .user) throws -> SettledQuestion {
        let read = JSONDecoder()
        return settledQuestion(
            try read.decode(UiPrompt.self, from: Data(prompt.utf8)),
            QuestionResolution(answer: try read.decode(UiAnswer.self, from: Data(answer.utf8)), by: by))
    }

    @Test(arguments: [
        (#"{"type":"confirm","message":"Keep it?"}"#, #"{"type":"rating","stars":4}"#, ["Answered"]),
        (#"{"type":"rating","message":"Keep it?"}"#, #"{"type":"confirm","yes":true}"#, []),
        (#"{"type":"rating","message":"Keep it?"}"#, #"{"type":"rating","stars":4}"#, []),
        (#"{"type":"link","message":"Sign in","source":"crm","url":"https://a.b"}"#, #"{"type":"rating","stars":4}"#, []),
        (
            #"{"type":"questions","message":"Two things","questions":[{"id":"a","header":"","question":"Which?","options":[],"multi_select":false,"allow_free_text":true},{"id":"b","header":"","question":"When?","options":[],"multi_select":false,"allow_free_text":true}]}"#,
            #"{"type":"voice"}"#, ["Answered", "Answered"]
        ),
    ])
    func anAnswerItCannotReadWasGiven(_ prompt: String, _ answer: String, _ rows: [String]) throws {
        let own = try settled(prompt, answer)
        #expect(own.words == "You answered")
        #expect(own.rows.map(\.answer) == rows)
        #expect(try settled(prompt, answer, by: .other).words == "Answered")
    }

    /// A field of a kind it does not know, and one it cannot read at all, take nothing from the rest.
    @Test func oneFieldTakesNothingFromTheRest() throws {
        let form = #"""
            {"type":"form","message":"Who?","source":"crm","fields":[
              {"id":"name","label":"Name","required":true,"kind":{"type":"text"}},
              {"id":"when","label":"When","kind":{"type":"date_range","default":{"from":1}}},
              {"label":"No id","kind":{"type":"text"}},
              {"id":"note","label":"Note","kind":{"type":"text"}}]}
            """#
        let some = try settled(
            form,
            #"""
            {"type":"form","accept":true,"values":[{"id":"name","value":{"type":"text","text":"Ada"}},
              {"id":"when","value":{"type":"range","from":1}},{"id":"note","value":{"type":"text","text":" "}}]}
            """#)
        #expect(some.words == "You answered: Ada")
        #expect(some.rows == [
            Answered(asked: "Name", answer: "Ada"), Answered(asked: "When", answer: "Answered"),
            Answered(asked: "Note", answer: nil),
        ])
        let one = #"{"type":"form","accept":true,"values":[{"id":"when","value":{"type":"range","from":1}}]}"#
        #expect(try settled(form, one).words == "You answered")
        #expect(try settled(form, #"{"type":"form","accept":true,"values":[]}"#).words == "You left it empty")
        #expect(try settled(form, #"{"type":"form","accept":false,"values":[]}"#).words == "You declined")
    }

    @Test func itsLineHoldsNoLineBreak() {
        #expect(inOneLine("You answered: Yes · Plan mode\n\n1. One\r\n\t2. Two ") == "You answered: Yes · Plan mode 1. One 2. Two")
    }
}

@Suite("Value semantics")
struct PurityTests {
    @Test func theModelGivenStaysAsItWas() {
        let before = Transcript.empty().applying(entries([(nil, start), (nil, .messageDelta(messageId: "m", text: "a"))]))
        let after = reduce(before, seq: 2, turnId: nil, event: .messageDelta(messageId: "m", text: "b"))
        guard case .message(let kept) = before.items["message:m"], case .message(let grown) = after.items["message:m"] else {
            Issue.record("no message")
            return
        }
        #expect(kept.text == "a")
        #expect(grown.text == "ab")
        #expect(before.segments[0].itemKeys == ["message:m"])
        #expect(after.applying([]) == after)
    }

    @Test func compactedEntriesBuildTheSameTranscript() {
        let content = [ToolContent.text(text: "1", truncated: nil)]
        let raw = entries([
            (nil, start),
            (nil, .toolUpdate(ToolUpdate(toolCallId: "early", title: "Early", content: content))),
            (nil, .toolCall(ToolCall(toolCallId: "run", kind: .execute, title: "Run tests", status: .pending))),
            (nil, .toolUpdate(ToolUpdate(toolCallId: "run", content: content))),
            (nil, .toolUpdate(ToolUpdate(toolCallId: "early", status: .completed))),
            (nil, .toolUpdate(ToolUpdate(toolCallId: "run", title: "Run all tests"))),
            (nil, .toolCall(ToolCall(toolCallId: "run", kind: .execute, title: "Again", status: .pending))),
            (nil, .toolUpdate(ToolUpdate(toolCallId: "run", status: .failed))),
        ])
        let folded = compactToolUpdates(raw)
        #expect(folded.count == raw.count - 2)
        #expect(Transcript.empty().applying(folded) == Transcript.empty().applying(raw))
    }

    @Test func unknownEventsAreSkipped() throws {
        let event = try JSONDecoder().decode(GhostEvent.self, from: Data(#"{"type":"from_the_future","x":1}"#.utf8))
        let model = Transcript.empty().applying(entries([(nil, start), (nil, event)]))
        #expect(model.items.isEmpty)
        #expect(model.segments.count == 1)
    }
}

@Suite("JavaScript semantics")
struct JavaScriptTests {
    @Test func searchesAndSlicesByCodeUnit() {
        let text = "a\r\nb e\u{301} 😀".units
        #expect(JS.indexOf(text, "\n".units) == 2)
        #expect(String(units: JS.slice(text, 0, 2)) == "a\r")
        #expect(JS.split(text, [0x0A]).count == 2)
        #expect(!"e\u{301}".same(as: "\u{e9}"))
        #expect(OrderedMap([("e\u{301}", 1), ("\u{e9}", 2)]).count == 2)
    }

    @Test func trimsECMAScriptWhitespaceOnly() {
        #expect(String(units: JS.trim(" \u{feff}\u{a0}x\u{2028}".units)) == "x")
        #expect(String(units: JS.trim("\u{85}x".units)) == "\u{85}x")
        #expect(String(units: JS.trim("\u{200b}".units)) == "\u{200b}")
    }

    @Test func roundsAndFormatsNumbersAsJavaScriptDoes() {
        #expect(JS.round(2.5) == 3)
        #expect(JS.round(-2.5) == -2)
        #expect(JS.round(0.49999999999999994) == 0)
        #expect(JS.toFixed(2.5, 0) == "3")
        #expect(JS.toFixed(1.005, 2) == "1.00")
        #expect(JS.toFixed(0.25, 1) == "0.3")
        #expect(JS.toFixed(-0.00001, 4) == "-0.0000")
        #expect(JS.toFixed(1e21, 2) == "1e+21")
        #expect(JS.numberString(1e21) == "1e+21")
        #expect(JS.numberString(123e18) == "123000000000000000000")
        #expect(JS.numberString(1e-7) == "1e-7")
        #expect(JS.numberString(0.000001) == "0.000001")
        #expect(JS.numberString(-0.0) == "0")
        #expect(JS.toNumber(" 0x1F ") == 31)
        #expect(JS.toNumber("5.") == 5)
        #expect(JS.toNumber(".5") == 0.5)
        #expect(JS.toNumber("1_0").isNaN)
        #expect(JS.toNumber("nan").isNaN)
        #expect(JS.toNumber("").isZero)
    }

    @Test func lowercasesWithFinalSigma() {
        #expect(JS.lowercased("ΑΣ ΑΣ.") == "ας ας.")
        #expect(JS.lowercased("Σ") == "σ")
        #expect(JS.capitalized("ßx") == "SSx")
        #expect(JS.capitalized("𐐨x") == "𐐨x")
    }

    @Test func readsAndWritesJSONAsJavaScriptDoes() throws {
        let parsed = try #require(JSValue.parse(#"{"b":1,"a":2,"b":3,"10":4,"2":5,"x":"\ud800"}"#.units))
        #expect(String(units: parsed.stringified()) == #"{"2":5,"10":4,"b":3,"a":2,"x":"\ud800"}"#)
        #expect(JSValue.parse("[1,]".units) == nil)
        #expect(JSValue.parse("01".units) == nil)
    }
}
