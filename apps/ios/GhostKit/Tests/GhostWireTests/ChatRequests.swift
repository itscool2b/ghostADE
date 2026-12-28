import Foundation
import GhostWire
import Testing

@Test func chatAccountsRequireTheirFeatureAndOnlySendTheChoice() throws {
    let request = RemoteOp.chatAccounts("c")
    #expect(request.feature == "chat_accounts_v1")
    let json = #"{"accounts":[{"value":"work","name":"Work"}],"current":"work"}"#
    let saved = try JSONDecoder().decode(ChatAccounts.self, from: Data(json.utf8))
    let change = RemoteOp.switchAccount("c", accountId: saved.current)
    #expect(change.feature == request.feature)
    #expect(change.params == ["chat_id": .string("c"), "account_id": .string("work")])
}

@Test func retriesNameOnlyMessagesAndKeepThePhotoGate() {
    let id = UUID()
    let text = RemoteOp.send("c", text: "Hello")
    #expect(text.identified(by: nil) == text)
    #expect(text.identified(by: id).feature == "message_ids_v1")
    #expect(text.identified(by: id).params["message_id"] == .string(id.uuidString))
    let image = RemoteOp.send("c", text: "", attachments: ["u"])
    #expect(image.identified(by: id).feature == "attachments")
    #expect(RemoteOp.close.identified(by: id) == .close)
}

@Test func aRequestInTheInboxSaysWhatItWouldRunAndWhetherThatIsAll() throws {
    let json = #"""
        {"asking":[
          {"chat_id":"a","request":{"id":"p1","kind":"permission","title":"Clear the cache",
            "command":"rm -rf /tmp/`whoami`/cache","partial":true,"rest":[{"name":"cwd","text":"/w"}],
            "options":[]}},
          {"chat_id":"b","request":{"id":"p2","kind":"permission","title":"Run `ls`","options":[]}}]}
        """#
    let asks = try JSONDecoder().decode(InboxSnapshot.self, from: Data(json.utf8)).asking.compactMap(\.request)
    #expect(asks.map(\.command) == ["rm -rf /tmp/`whoami`/cache", nil])
    #expect(asks.map(\.partial) == [true, nil])
    #expect(asks.map { $0.rest?.map { "\($0.name): \($0.text)" } } == [["cwd: /w"], nil])
}

@Test func onlyADeclineOrARefusalLetsNothingHappen() throws {
    let kinds = ["allow_once", "allow_always", "reject_once", "reject_always", "allow_for_an_hour"]
    let json = kinds.map { #"{"option_id":"\#($0)","kind":"\#($0)","label":"L"}"# }.joined(separator: ",")
    let options = try JSONDecoder().decode([PermissionOption].self, from: Data("[\(json)]".utf8))
    #expect(kinds.filter { options.rejects($0) } == ["reject_once", "reject_always"])
    #expect(options.last?.kind == .other)
    #expect(options.rejects(nil))
    #expect(!options.rejects("gone"))
}

@Test func aPreviewUsesItsChatAndMessageAndRejectsActiveFormats() throws {
    let read = RemoteOp.messageImages("c", context: .turn("turn-1"))
    let image = RemoteOp.image("c", source: .message(.turn("turn-1"), 0), full: true)
    #expect(read.feature == "chat_images_v1")
    #expect(image.feature == read.feature)
    #expect(image.params["chat_id"] == .string("c"))
    #expect(image.params["source"] == .object([
        "type": .string("message"), "index": .number(0),
        "context": .object(["type": .string("turn"), "turn_id": .string("turn-1")]),
    ]))
    let json = #"{"mime":"image/svg+xml","data":"YQ==","width":1,"height":1}"#
    let picture = try JSONDecoder().decode(ChatPhoto.self, from: Data(json.utf8))
    #expect(picture.bytes == nil)
}


@Test func onlyStoredMarkdownImagesAndHostConfirmedLabelsAreRecognized() throws {
    let hash = String(repeating: "a", count: 64)
    let body = StoredMarkdown("one ![A](<aura-image:\(hash)>) two ![B](aura-image:\(hash))")
    #expect(body.hashes == [hash, hash])
    #expect(body.text == "one  two ")
    let untrusted = "![x](file:///private) ![y](https://example.invalid/image) ![z](aura-image:\(hash)/file)"
    #expect(StoredMarkdown(untrusted).text == untrusted)
    let data = Data(#"{"count":1,"typed_units":3}"#.utf8)
    let info = try JSONDecoder().decode(PhotoCount.self, from: data)
    #expect(info.prose("abc\n\n[Image: sample.png]") == "abc")
    #expect(info.prose("abc\n\n[Image]\n\nKeep this") == "abc\n\n[Image]\n\nKeep this")
}

@Test func repeatedPromptsSettleById() {
    let chat = ChatSummary(id: "c", title: nil, agentId: "a", agentName: "Agent", folder: "/example",
                           status: .running, needsAttention: false, createdAt: 0, updatedAt: 0)
    var snapshot = ChatSnapshot(chat: chat, session: SessionInfo(status: .running))
    for id in ["p1", "p2"] {
        snapshot.updateQueue(.promptLifecycle(promptId: id, state: .queued, preview: "Repeat", held: false), at: 0)
    }
    snapshot.updateQueue(.promptLifecycle(promptId: "p2", state: .queued, preview: nil, held: true), at: 1)
    snapshot.updateQueue(.turnStarted(turnId: "t", promptId: "p1"), at: 2)
    #expect(snapshot.queue.map(\.id) == ["p2"])
    #expect(snapshot.queue.first?.held == true)
    #expect(snapshot.queue.first?.preview == "Repeat")
}
