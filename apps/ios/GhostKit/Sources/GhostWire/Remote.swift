public import Foundation

/// The protocol version this app speaks (`wire.rs` `VERSION`).
public let protocolVersion = 1

/// One request to the computer: an operation's name and its fields (`wire.rs` `Op`). A request
/// the computer does not know ends the session there, so the app sends an operation only when
/// the computer listed its feature when the session opened.
public struct RemoteOp: Sendable, Hashable {
    public let name: String
    public let params: [String: JSONValue]
    /// The feature the computer must list for this op, or nil for the first version's ops.
    public let feature: String?

    public init(_ name: String, _ params: [String: JSONValue] = [:], feature: String? = nil) {
        self.name = name
        self.params = params
        self.feature = feature
    }

    /// The request's JSON with its number, as sealed.
    public func json(id: UInt32) throws -> String {
        var object = params
        object["id"] = .number(Double(id))
        object["op"] = .string(name)
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys, .withoutEscapingSlashes]
        return String(decoding: try encoder.encode(JSONValue.object(object)), as: UTF8.self)
    }

    static func text(_ value: String?) -> JSONValue { value.map(JSONValue.string) ?? .null }

    // The first version's operations.
    public static func pair(name: String, kind: String, version: String, model: String) -> RemoteOp {
        RemoteOp("pair", [
            "name": .string(name),
            "client": .object([
                "kind": .string(kind), "version": .string(version), "model": .string(model),
            ]),
        ])
    }
    public static let overview = RemoteOp("overview")
    public static func open(_ chatId: String) -> RemoteOp { RemoteOp("open", ["chat_id": .string(chatId)]) }
    public static let close = RemoteOp("close")
    public static func history(_ chatId: String, before: Int64) -> RemoteOp {
        RemoteOp("history", ["chat_id": .string(chatId), "before_seq": .number(Double(before))])
    }
    public static func send(_ chatId: String, text: String, attachments: [String] = []) -> RemoteOp {
        var params: [String: JSONValue] = ["chat_id": .string(chatId), "text": .string(text)]
        if !attachments.isEmpty { params["attachments"] = .array(attachments.map(JSONValue.string)) }
        return RemoteOp("send", params, feature: attachments.isEmpty ? nil : "attachments")
    }
    /// Opt in only after the computer advertised message_ids_v1. A manual retry of
    /// the same draft uses the same id even if the session and uploads have changed.
    public func identified(by messageId: UUID?) -> RemoteOp {
        guard let messageId, name == "send" || name == "create" else { return self }
        var fields = params
        fields["message_id"] = .string(messageId.uuidString)
        return RemoteOp(name, fields, feature: feature ?? "message_ids_v1")
    }

    public static func interrupt(_ chatId: String) -> RemoteOp {
        RemoteOp("interrupt", ["chat_id": .string(chatId)])
    }
    public static func permission(_ chatId: String, request: String, option: String?) -> RemoteOp {
        RemoteOp("permission", [
            "chat_id": .string(chatId), "request_id": .string(request), "option_id": text(option),
        ])
    }
    public static func answer(_ chatId: String, request: String, answer: UiAnswer?) throws -> RemoteOp {
        RemoteOp("answer", [
            "chat_id": .string(chatId), "request_id": .string(request),
            "answer": try answer.map(JSONValue.of) ?? .null,
        ])
    }
    public static func create(folderId: String, agentId: String?, text: String) -> RemoteOp {
        RemoteOp("create", [
            "folder_id": .string(folderId), "agent_id": RemoteOp.text(agentId), "text": .string(text),
        ])
    }
    public static let forget = RemoteOp("forget")
    public static func options(_ chatId: String) -> RemoteOp {
        RemoteOp("options", ["chat_id": .string(chatId)], feature: "pickers")
    }
    public static func setModel(_ chatId: String, model: String) -> RemoteOp {
        RemoteOp("set_model", ["chat_id": .string(chatId), "model": .string(model)], feature: "pickers")
    }
    public static func setSpeed(_ chatId: String, speed: String) -> RemoteOp {
        RemoteOp("set_speed", ["chat_id": .string(chatId), "speed": .string(speed)], feature: "speed_v1")
    }
    public static let botAsk = RemoteOp("bot_ask", feature: "bot_asks_v1")
    public static func answerBotAsk(_ ask: String, approve: Bool) -> RemoteOp {
        RemoteOp("answer_bot_ask", ["ask": .string(ask), "approve": .bool(approve)], feature: "bot_asks_v1")
    }
    public static func setThinking(_ chatId: String, level: String) -> RemoteOp {
        RemoteOp("set_thinking", ["chat_id": .string(chatId), "level": .string(level)], feature: "pickers")
    }
    public static func switchAgent(_ chatId: String, agentId: String) -> RemoteOp {
        RemoteOp("switch_agent", ["chat_id": .string(chatId), "agent_id": .string(agentId)], feature: "pickers")
    }
    public static func chatAccounts(_ chatId: String) -> RemoteOp {
        RemoteOp("chat_accounts", ["chat_id": .string(chatId)], feature: "chat_accounts_v1")
    }

    public static func switchAccount(_ chatId: String, accountId: String) -> RemoteOp {
        RemoteOp("switch_account", ["chat_id": .string(chatId), "account_id": .string(accountId)],
                 feature: "chat_accounts_v1")
    }

    public static func messageImages(_ chatId: String, context: PhotoContext) -> RemoteOp {
        RemoteOp("message_images", ["chat_id": .string(chatId), "context": context.json], feature: "chat_images_v1")
    }

    public static func image(_ chatId: String, source: PhotoSource, full: Bool) -> RemoteOp {
        RemoteOp("image", [
            "chat_id": .string(chatId), "source": source.json, "full": .bool(full),
        ], feature: "chat_images_v1")
    }

    // The iPhone app's own.
    public static let inbox = RemoteOp("inbox", feature: "inbox")
    public static func search(_ query: String, limit: Int = 50) -> RemoteOp {
        RemoteOp("search", ["query": .string(query), "limit": .number(Double(limit))], feature: "search")
    }
}

/// How the computer looks, as Settings > Appearance has it. A computer names a theme beside it, of
/// which only an older Ghost had more than one: it is passed over.
public struct Look: Codable, Hashable, Sendable {
    /// "light", "dark", or "system" for as the system is.
    public var appearance: String
    public init(appearance: String) {
        self.appearance = appearance
    }
    /// White, until a computer says otherwise.
    public static let fallback = Look(appearance: "light")

    /// Whether it is dark, or nil where the phone's own system decides. A word this copy does not
    /// know is light.
    public var dark: Bool? {
        switch appearance {
        case "dark": true
        case "system": nil
        default: false
        }
    }
}

/// The computer's first sealed message of a session: it proved it holds the key.
public struct Ready: Codable, Hashable, Sendable {
    public var hostName: String
    public var paired: Bool
    /// What it offers beyond the first version's operations.
    public var features: [String]
    public var look: Look?
    /// The site its relay answers on, for an app whose site moved.
    public var site: String?

    enum CodingKeys: String, CodingKey {
        case paired, features, look, site
        case hostName = "host_name"
    }

    public init(hostName: String, paired: Bool, features: [String], look: Look?, site: String?) {
        self.hostName = hostName
        self.paired = paired
        self.features = features
        self.look = look
        self.site = site
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        hostName = try c.decodeIfPresent(String.self, forKey: .hostName) ?? ""
        paired = try c.decodeIfPresent(Bool.self, forKey: .paired) ?? false
        features = try c.decodeIfPresent([String].self, forKey: .features) ?? []
        // A look this copy cannot read is no look: the app keeps its own.
        look = try? c.decodeIfPresent(Look.self, forKey: .look)
        site = try c.decodeIfPresent(String.self, forKey: .site)
    }
}

/// A pairing became a device: its id and key, sent once inside the sealed session.
public struct Paired: Codable, Sendable {
    public var deviceId: String
    public var deviceKey: String
    public var features: [String]?
    enum CodingKeys: String, CodingKey {
        case features
        case deviceId = "device_id", deviceKey = "device_key"
    }
}

/// One thing a chat lets the person choose, as the app names it.
public struct Choice: Codable, Hashable, Sendable, Identifiable {
    public var value: String
    public var name: String
    public var id: String { value }
    public init(value: String, name: String) {
        self.value = value
        self.name = name
    }
}

/// The computer exposes only opaque choices for a separately authorized device.
public struct ChatAccounts: Codable, Sendable {
    public let accounts: [Choice]
    public let current: String
}

public enum PhotoContext: Sendable, Hashable {
    case turn(String)
    case steering(String)

    fileprivate var json: JSONValue {
        switch self {
        case .turn(let id): .object(["type": .string("turn"), "turn_id": .string(id)])
        case .steering(let id): .object(["type": .string("steering"), "message_id": .string(id)])
        }
    }
}

public enum PhotoSource: Sendable, Hashable {
    case message(PhotoContext, Int)
    case stored(String)

    fileprivate var json: JSONValue {
        switch self {
        case .message(let context, let index):
            .object(["type": .string("message"), "context": context.json, "index": .number(Double(index))])
        case .stored(let hash):
            .object(["type": .string("stored"), "sha256": .string(hash)])
        }
    }
}

/// The prefix is the person's text, measured in UTF-16. Collapse only labels after
/// that boundary, and only when all the labels match the reported photos.
public struct PhotoCount: Decodable, Sendable {
    public let count: Int
    public let typedUnits: Int?
    enum CodingKeys: String, CodingKey {
        case count
        case typedUnits = "typed_units"
    }

    public func prose(_ text: String) -> String {
        guard (1...8).contains(count), let typedUnits, typedUnits >= 0,
              typedUnits < text.utf16.count else { return text }
        let offset = text.utf16.index(text.utf16.startIndex, offsetBy: typedUnits)
        guard let split = String.Index(offset, within: text) else { return text }
        let pattern = #"^(?:\n\n\[Image(?:: [^\r\n]+| \d+)?\]){"# + String(count) + #"}$"#
        guard let labels = String(text[split...]).range(of: pattern, options: .regularExpression),
              !labels.isEmpty else { return text }
        return String(text[..<split])
    }
}

/// Only private references persisted by Ghost can be requested from a Markdown message.
public struct StoredMarkdown: Sendable {
    public let text: String
    public let hashes: [String]

    public init(_ input: String) {
        guard input.contains("aura-image:"),
              let pattern = try? NSRegularExpression(
                pattern: #"!\[[^\]\n]*\]\((?:<aura-image:([a-f0-9]{64})>|aura-image:([a-f0-9]{64}))\)"#
              ) else {
            text = input
            hashes = []
            return
        }
        let range = NSRange(input.startIndex..., in: input)
        let matches = pattern.matches(in: input, range: range)
        hashes = matches.compactMap { match in
            let found = match.range(at: 1).location == NSNotFound ? match.range(at: 2) : match.range(at: 1)
            guard let value = Range(found, in: input) else { return nil }
            return String(input[value])
        }
        text = pattern.stringByReplacingMatches(in: input, range: range, withTemplate: "")
    }
}

public struct ChatPhoto: Decodable, Sendable {
    public let mime: String
    public let data: String
    public let width: Int
    public let height: Int

    public var bytes: Data? {
        guard mime == "image/png" || mime == "image/jpeg", (1...2048).contains(width),
              (1...2048).contains(height), !data.isEmpty, data.utf8.count <= 420 * 1024 else { return nil }
        return Data(base64Encoded: data)
    }
}

/// A provider's actual choices, including its availability and price note.
public struct SpeedOptions: Codable, Hashable, Sendable {
    public let choices: [Choice]
    public let current: String
    public let note: String?
    public let unavailable: String?
    public let faster: [String]
}

/// The identity presented during sign-in. The client chooses its own name.
public struct BotQuestion: Codable, Sendable, Hashable, Identifiable {
    public struct Client: Codable, Sendable, Hashable {
        public let name: String
        public let site: String
        public let proven: Bool
    }
    public let id: String
    public let number: String
    public let client: Client
}

/// The computer sends an empty object to withdraw a question.
public struct BotAsking: Decodable, Sendable {
    public let ask: BotQuestion?
    public let kind: String?
    public let renews: String?
}

/// A chat's models, thinking levels and access modes, and what it is set to.
public struct Choices: Codable, Hashable, Sendable {
    public var models: [Choice]
    public var model: String?
    public var thinking: [Choice]
    public var thinkingLevel: String?
    public var speed: SpeedOptions?
    public var access: [Choice]?
    public var accessMode: String?
    enum CodingKeys: String, CodingKey {
        case models, model, thinking, access, speed
        case thinkingLevel = "thinking_level", accessMode = "access_mode"
    }
    public init(
        models: [Choice], model: String?, thinking: [Choice], thinkingLevel: String?,
        access: [Choice]? = nil, accessMode: String? = nil, speed: SpeedOptions? = nil
    ) {
        self.models = models
        self.model = model
        self.thinking = thinking
        self.thinkingLevel = thinkingLevel
        self.speed = speed
        self.access = access
        self.accessMode = accessMode
    }
}

/// What `create` returns: the new chat, and its first message taken.
public struct Created: Codable, Sendable {
    public var chat: WorkspaceChat
    public var sent: PromptAck?
    /// The chat was made and its first message was not sent: why, in the computer's words.
    public var unsent: String?
}

/// What `switch_agent` returns: the chat the handoff continues in.
public struct Switched: Codable, Sendable {
    public var chatId: String
    enum CodingKeys: String, CodingKey { case chatId = "chat_id" }
}

/// An empty reply.
public struct Empty: Codable, Sendable {
    public init() {}
}

/// Everything the Inbox shows in one read (`inbox`): what asks, what works, what just ended.
public struct InboxSnapshot: Codable, Hashable, Sendable {
    public struct Request: Codable, Hashable, Sendable {
        public var id: String
        /// "permission" or "question".
        public var kind: String
        public var title: String
        /// What a permission would run, where the title does not hold it word for word.
        public var command: String?
        /// This is not all of it: the request holds more than its title says, or the computer
        /// shortened it. The chat has the rest. Nil from a computer before 0.30, which sent a
        /// title alone and never said what stood behind it.
        public var partial: Bool?
        /// One thing a request holds, by the name its agent gives it.
        public struct Named: Codable, Hashable, Sendable {
            public var name: String
            public var text: String
        }
        /// All that it holds beside its title and its command: then nothing is missing, whatever
        /// `partial` says. Nil where it holds nothing more, or more than a card has room for.
        public var rest: [Named]?
        public var options: [PermissionOption]?
        public var prompt: UiPrompt?
    }
    public struct Asking: Codable, Hashable, Sendable {
        public var chatId: String
        /// Nil when the chat's newest history shows no pending request yet.
        public var request: Request?
        enum CodingKeys: String, CodingKey {
            case request
            case chatId = "chat_id"
        }
    }
    public struct Working: Codable, Hashable, Sendable {
        public var chatId: String
        public var line: String?
        public var since: Int64?
        enum CodingKeys: String, CodingKey {
            case line, since
            case chatId = "chat_id"
        }
    }
    public struct Recent: Codable, Hashable, Sendable {
        /// The chat's pull request, as the computer last heard of it.
        public struct PullRequest: Codable, Hashable, Sendable {
            public var number: Int
            public var state: String?
            /// `none`, `pending`, `passed` or `failed`.
            public var checks: String?
        }
        public var chatId: String
        public var endedAt: Int64?
        public var durationMs: Int64?
        public var line: String?
        /// What the last turn changed: files, and lines added and removed.
        public var files: Int?
        public var added: Int?
        public var removed: Int?
        public var pullRequest: PullRequest?
        enum CodingKeys: String, CodingKey {
            case line, files, added, removed
            case chatId = "chat_id", endedAt = "ended_at", durationMs = "duration_ms"
            case pullRequest = "pull_request"
        }
    }
    public var asking: [Asking]
    public var working: [Working]
    public var recent: [Recent]

    public init(asking: [Asking] = [], working: [Working] = [], recent: [Recent] = []) {
        self.asking = asking
        self.working = working
        self.recent = recent
    }

    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: AnyKey.self)
        asking = (try? c.maybe("asking", [Asking].self)) ?? []
        working = (try? c.maybe("working", [Working].self)) ?? []
        recent = (try? c.maybe("recent", [Recent].self)) ?? []
    }
}

/// What `search` found.
public struct SearchHits: Codable, Hashable, Sendable {
    public struct Hit: Codable, Hashable, Sendable {
        public var chatId: String
        public var title: String?
        public var snippet: String?
        public var at: Int64?
        enum CodingKeys: String, CodingKey {
            case title, snippet, at
            case chatId = "chat_id"
        }
    }
    public var hits: [Hit]
}

/// A request the computer refused, in its own words.
public struct RemoteRefusal: Codable, Hashable, Sendable, Error {
    public var code: String
    public var message: String
    public init(code: String, message: String) {
        self.code = code
        self.message = message
    }
}

/// A sealed message from the computer, read just far enough to route it.
public enum HostMessage: Sendable {
    /// The answer to request `re`: its data as JSON, or a refusal.
    case reply(re: UInt32, result: Result<Data, RemoteRefusal>)
    case ready(Ready)
    case botAsk(BotAsking)
    case chat(ChatStatusUpdate)
    case frame(EventBatch)
    /// The app fell behind on a chat's live events: open it again.
    case lost(chatId: String)
    /// Another workspace opened on the computer: start over from the overview.
    case reset
    /// An event this copy does not know.
    case other(String)

    struct Head: Decodable {
        let re: UInt32?
        let ok: Bool?
        let ev: String?
        let error: RemoteRefusal?
    }

    struct DataPart: Decodable { let data: JSONValue? }
    struct UpdatePart: Decodable { let update: ChatStatusUpdate }
    struct BatchPart: Decodable { let batch: EventBatch }
    struct LostPart: Decodable {
        let chatId: String
        enum CodingKeys: String, CodingKey { case chatId = "chat_id" }
    }

    /// Reads an opened message. A reply's data stays raw JSON until its caller types it.
    public static func parse(_ text: String) throws -> HostMessage {
        let bytes = Data(text.utf8)
        let decoder = JSONDecoder()
        let head = try decoder.decode(Head.self, from: bytes)
        if let re = head.re {
            if head.ok == true {
                let data = try decoder.decode(DataPart.self, from: bytes).data ?? .object([:])
                return .reply(re: re, result: .success(try JSONEncoder().encode(data)))
            }
            let refusal = head.error ?? RemoteRefusal(code: "failed", message: "The computer refused.")
            return .reply(re: re, result: .failure(refusal))
        }
        switch head.ev {
        case "bot_ask": return .botAsk(try decoder.decode(BotAsking.self, from: bytes))
        case "ready": return .ready(try decoder.decode(Ready.self, from: bytes))
        case "chat": return .chat(try decoder.decode(UpdatePart.self, from: bytes).update)
        case "frame": return .frame(try decoder.decode(BatchPart.self, from: bytes).batch)
        case "lost": return .lost(chatId: try decoder.decode(LostPart.self, from: bytes).chatId)
        case "reset": return .reset
        default: return .other(head.ev ?? "")
        }
    }
}
