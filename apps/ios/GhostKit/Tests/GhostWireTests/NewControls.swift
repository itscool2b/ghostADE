import Foundation
import GhostWire
import Testing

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
