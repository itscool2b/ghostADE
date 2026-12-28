import Foundation
import GhostWire
import Testing

@testable import GhostTranscript

// What only the phone does with a form: its calendar and a field's text, and which forms it can fill in.

@Suite("A form on the phone")
struct FormTests {
    /// A day is the day the calendar shows, and a time the clock's, in every zone and on the days a clock
    /// changes. What a field held comes back from its calendar as it was.
    @Test(arguments: [
        ("UTC", "2026-11-20", "2026-11-05T03:30"),
        ("America/New_York", "2026-03-08", "2026-11-01T01:30"),
        ("Pacific/Kiritimati", "2026-01-01", "2026-12-31T23:59"),
        ("Asia/Kathmandu", "2028-02-29", "2026-06-30T00:00"),
        // Midnight does not come on this day there.
        ("America/Havana", "2026-03-08", "2026-03-08T12:00"),
    ])
    func comesBackFromTheCalendar(_ zone: String, _ day: String, _ time: String) throws {
        let zone = try #require(TimeZone(identifier: zone))
        let noon = try #require(fieldMoment(day, timeZone: zone))
        #expect(fieldText(noon, time: false, timeZone: zone) == day)
        #expect(fieldText(noon, time: true, timeZone: zone) == "\(day)T12:00")
        #expect(acceptsFormat(.date, fieldText(noon, time: false, timeZone: zone)))
        let moment = try #require(fieldMoment(time, timeZone: zone))
        #expect(fieldText(moment, time: true, timeZone: zone) == time)
        #expect(fieldText(moment.addingTimeInterval(59.9), time: true, timeZone: zone) == time)
        // Its last minute is still the same day.
        #expect(fieldText(moment, time: false, timeZone: zone) == String(time.prefix(10)))
    }

    /// What names no day opens the calendar on today.
    @Test func readsNoMomentOutOfWords() {
        for text in ["", " ", "tomorrow", "2026-13-01", "20.11.2026"] { #expect(fieldMoment(text) == nil) }
    }

    @Test func fillsInOnlyWhatItKnows() {
        func field(_ kind: JSONValue, id: JSONValue = .string("a")) -> JSONValue {
            .object(["id": id, "label": .string("A"), "required": .bool(true), "kind": kind])
        }
        func kind(_ type: String) -> JSONValue { .object(["type": .string(type)]) }
        let known = ["text", "number", "boolean", "choice"].map { field(kind($0)) }
        #expect(UiField.whole(.array(known))?.count == 4)
        #expect(UiField.whole(.array([])) == [])
        #expect(UiField.whole(.array(known + [field(kind("file"))])) == nil)
        #expect(UiField.whole(.array(known + [field(.null)])) == nil)
        #expect(UiField.whole(.array(known + [field(kind("text"), id: .null)])) == nil)
        #expect(UiField.whole(.null) == nil)
    }

    @Test func knowsWhatTheKeyboardAnswers() {
        func field(_ kind: UiFieldKind) -> UiField { UiField(id: "a", label: "A", required: true, kind: kind) }
        func text(_ format: UiTextFormat?, _ start: String? = nil) -> UiField {
            field(.text(format: format, minLength: nil, maxLength: nil, defaultText: start))
        }
        let number = field(.number(integer: true, minimum: nil, maximum: nil, defaultNumber: nil))
        let choice = field(.choice(options: ["B"], multiple: true, minItems: nil, maxItems: nil, defaultSelected: []))
        let written = [text(nil), text(.email), text(.uri), number].map(\.isWritten)
        #expect(written == [true, true, true, true])
        let chosen = [text(.date), text(.dateTime), choice, field(.boolean(defaultValue: nil))].map(\.isWritten)
        #expect(chosen == [false, false, false, false])
        let lines = [text(nil, "One\nTwo"), text(nil), text(nil, "One"), number, choice].map(\.hasLines)
        #expect(lines == [true, false, false, false, false])
    }
}
