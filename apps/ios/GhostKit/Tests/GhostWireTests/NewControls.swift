import Foundation
import GhostWire
import Testing

@Test func phoneControlsAreNegotiatedOnlyWithAComputerThatOffersThem() throws {
    func ready(_ file: String) throws -> [String] {
        let url = try #require(Bundle.module.url(forResource: file, withExtension: "json", subdirectory: "Fixtures"))
        let line = try String(contentsOf: url, encoding: .utf8)
        guard case .ready(let message) = try HostMessage.parse(line) else {
            Issue.record("Expected ready")
            return []
        }
        return message.features
    }
    let older = try ready("ready-031")
    let current = try ready("ready-032")
    for operation in [RemoteOp.schedules, .checks("c1"), .limit("c1", at: 5, now: false),
                      .steer("c1", turn: "turn", text: "Keep the tests"), .checkOutput("c1", run: "r"),
                      .sendCheck("c1", run: "r"), .botAsk, .setSpeed("c1", speed: "off")] {
        let feature = try #require(operation.feature)
        #expect(!older.contains(feature))
        #expect(current.contains(feature))
    }
    let op = RemoteOp.steer("c1", turn: "t2", text: "Keep testing")
    #expect(op.params["choice"]?["turn_id"]?.string == "t2")
    #expect(op.params["choice"]?["action"]?.string == "steer")
    let data = Data(#"{"checks":[{"id":"r","turn_id":"t2","state":"future","sent":false}],"steer":true}"#.utf8)
    let read = try JSONDecoder().decode(PhoneChecks.self, from: data)
    #expect(read.checks.first?.state == "future")
    #expect(read.steer)
}

@Test func schedulesAndLimitChangesIdentifyTheVersionShown() throws {
    let json = #"{"schedules":[{"id":"s1","name":"Daily","access":"ask","updated_at":43,"enabled":true}]}"#
    let read = try JSONDecoder().decode(PhoneSchedules.self, from: Data(json.utf8))
    let item = try #require(read.schedules.first)
    let off = RemoteOp.schedule(item, run: false)
    #expect(off.params["choice"]?["updated_at"]?.number == 43)
    #expect(off.params["choice"]?["run"]?.bool == false)
    let cancel = RemoteOp.limit("c", at: 80, now: false)
    #expect(cancel.params["choice"]?["at"]?.number == 80)
    #expect(cancel.params["choice"]?["now"]?.bool == false)
}

@Test func transcriptSenderIsOptionalAndUnrecognizedOriginsFallBack() throws {
    let json = #"{"type":"turn_started","turn_id":"t","prompt_id":null,"origin":"schedule","sender":{"id":"b","name":"Helper"}}"#
    let value = try JSONDecoder().decode(GhostEvent.self, from: Data(json.utf8))
    guard case .turnStarted(_, _, let origin, let sender) = value else {
        Issue.record("Expected turn start")
        return
    }
    #expect(origin == .schedule)
    #expect(sender?.name == "Helper")
    let unknown = #"{"type":"turn_started","turn_id":"t","prompt_id":null,"origin":"future"}"#
    let old = try JSONDecoder().decode(GhostEvent.self, from: Data(unknown.utf8))
    #expect(old == .turnStarted(turnId: "t", promptId: nil))
}

@Test func olderComputersOmitSpeedAndCurrentComputersSupplyThePriceAndChoices() throws {
    let older = #"{"models":[],"thinking":[]}"#
    let current = #"""
        {"models":[],"thinking":[],"speed":{
          "choices":[{"value":"off","name":"Standard"},{"value":"on","name":"Fast"}],
          "current":"off","note":"Fast costs extra.","unavailable":null,"faster":["on"]}}
        """#
    let decoder = JSONDecoder()
    let old = try decoder.decode(Choices.self, from: Data(older.utf8))
    #expect(old.speed == nil)
    let now = try decoder.decode(Choices.self, from: Data(current.utf8))
    let speed = try #require(now.speed)
    #expect(speed.faster == ["on"])
    #expect(speed.note == "Fast costs extra.")
    let request = RemoteOp.setSpeed("c1", speed: "on")
    #expect(request.feature == "speed_v1")
    #expect(request.params == ["chat_id": .string("c1"), "speed": .string("on")])
}

@Test func aPhoneAnswersTheNumberShownAndDropsItOnWithdrawal() throws {
    let received = #"""
        {"ev":"bot_ask","ask":{"id":"a1","number":"48","client":{"name":"Grok","site":"grok.com","proven":true},
        "by_code":false,"asked_at":5},"kind":"grok"}
        """#
    guard case .botAsk(let shown) = try HostMessage.parse(received),
          case .botAsk(let cleared) = try HostMessage.parse(#"{"ev":"bot_ask"}"#)
    else {
        Issue.record("The computer's sign-in request did not reach the Inbox")
        return
    }
    let question = try #require(shown.ask)
    #expect(question.client.proven)
    #expect(question.number == "48")
    #expect(cleared.ask == nil)
    let answer = RemoteOp.answerBotAsk(question.id, approve: false)
    #expect(answer.feature == "bot_asks_v1")
    #expect(answer.params == ["ask": .string("a1"), "approve": .bool(false)])
    #expect(RemoteOp.botAsk.feature == answer.feature)
}

@Test func dailyBriefsRequireAllChatsAndASeparateOptIn() throws {
    let old = Data(#"{"asking":true,"finished":true,"failed":false,"tasks":true,"scope":"all"}"#.utf8)
    var prefs = try JSONDecoder().decode(PushPrefs.self, from: old)
    #expect(!prefs.wantsBrief)
    func included(_ prefs: PushPrefs) -> Bool {
        RemoteOp.pushRegister(token: "", env: "sandbox", prefs: prefs).params["prefs"]?["briefs"]?.bool == true
    }
    #expect(!included(prefs))
    prefs.wantsBrief = true
    #expect(included(prefs))
    prefs.scope = "mine"
    #expect(!included(prefs))
}

@Test func chatStatusKeepsTheResumeTimeOnlyWhileTheComputerReportsIt() throws {
    let old = #"{"chat_id":"c1","status":"ready","needs_attention":false,"updated_at":40}"#
    var update = try JSONDecoder().decode(ChatStatusUpdate.self, from: Data(old.utf8))
    #expect(update.goesOnAt == nil)
    update.goesOnAt = 80
    let data = try JSONEncoder().encode(update)
    #expect(String(decoding: data, as: UTF8.self).contains(#""goes_on_at":80"#))
    let decoded = try JSONDecoder().decode(ChatStatusUpdate.self, from: data)
    #expect(decoded.goesOnAt == 80)
}
