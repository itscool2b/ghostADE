import CryptoKit
public import Foundation
public import GhostCrypto
public import GhostWire

/// A computer in a box: the desktop's half of the sealed protocol (`host/session.rs`) in front of
/// a made-up workspace whose agent follows a script. The app's tests, previews and mock mode talk
/// to it through `MockTransport` exactly as they would through the relay.
public actor MockComputer {
    public nonisolated let hostId: String
    public nonisolated let hostName: String
    public var look = Look.fallback
    public var features = [
        "pickers", "inbox", "search", "control", "review", "memory", "screens", "tasks", "attachments", "push",
        "activity", "chat_accounts_v1", "speed_v1", "bot_asks_v1", "phone_work_v1",
    ]
    /// Seconds between the scripted agent's steps.
    public var pace: Duration
    /// While false, the relay says the computer is away.
    public private(set) var present = true

    private var pairing: (id: String, key: Data)?
    private var devices: [String: Data] = [:]
    private var accountDevices = Set<String>()
    private var accounts: [String: String] = [:]
    private var models: [String: String] = [:]
    private var speeds: [String: String] = [:]
    private var levels: [String: String] = [:]
    var chats: [MockChat]
    var state = MockState()
    private var sessions: [Int: Session] = [:]
    private var nextSession = 0
    private var turns = 0
    /// Every operation the computer was asked for, for tests.
    public private(set) var asked: [String] = []

    struct Session {
        let link: MockLink
        var channel: SessionChannel?
        var context: String?
        var device: String?
        var pairing: String?
        var following: String?
        var ready = false
    }

    /// The demo's own ids and key in the app's mock mode, fixed so a notification can be sealed
    /// for it from outside the app (`apps/ios/scripts/push.mjs`). Never a real computer's.
    public static let demoHostId = "TW9jayBjb21wdXRlciAxMg"
    public static let demoDeviceId = "TW9ja0RldjE"
    public static let demoDeviceKey = Data((0..<32).map { UInt8($0) })

    public init(hostName: String = "Studio", hostId: String? = nil, pace: Duration = .milliseconds(350)) {
        self.hostId = hostId ?? Base64URL.encode(randomBytes(16))
        self.hostName = hostName
        self.pace = pace
        chats = Script.chats()
    }

    /// A fresh pairing link for `site`; the last one stops opening.
    public func pairingLink(site: URL = URL(string: "https://onghost.dev")!) -> PairingLink {
        let id = Base64URL.encode(randomBytes(8))
        let key = randomBytes(32)
        pairing = (id, key)
        return PairingLink(site: site, hostId: hostId, pairingId: id, key: key)
    }

    /// A device the computer already knows, as if paired earlier.
    public func addDevice() -> (id: String, key: Data) {
        let id = Base64URL.encode(randomBytes(8))
        let key = randomBytes(32)
        devices[id] = key
        return (id, key)
    }

    /// A device the computer knows by an id and key of the caller's.
    public func addDevice(id: String, key: Data) -> (id: String, key: Data) {
        devices[id] = key
        return (id, key)
    }

    public var deviceCount: Int { devices.count }

    public func setPresent(_ value: Bool) {
        present = value
        for session in sessions.values { session.link.deliver(value ? "h1" : "h0") }
    }

    public func setPace(_ value: Duration) { pace = value }

    public func grantAccounts(_ device: String, enabled: Bool) {
        if enabled { accountDevices.insert(device) } else { accountDevices.remove(device) }
    }

    private var mockBotAsk: JSONValue?
    public func askToLinkBot() {
        mockBotAsk = .object(["kind": .string("grok"), "ask": .object([
            "id": .string("ask-1"), "number": .string("48"),
            "client": .object(["name": .string("Grok Bot"), "site": .string("grok.com"), "proven": .bool(true)]),
        ])])
    }

    public func setFeatures(_ value: [String]) { features = value }

    // MARK: Sockets

    func attach(_ link: MockLink) -> Int {
        nextSession += 1
        sessions[nextSession] = Session(link: link)
        link.deliver(present ? "h1" : "h0")
        return nextSession
    }

    func detach(_ id: Int) {
        sessions[id] = nil
    }

    func received(_ text: String, session id: Int) async {
        guard var session = sessions[id] else { return }
        if text == "ping" { return session.link.deliver("pong") }
        guard present else { return session.link.deliver("h0") }
        if text.hasPrefix("mH") {
            hello(String(text.dropFirst(2)), session: &session)
            sessions[id] = session
            return
        }
        guard text.hasPrefix("mE"), var channel = session.channel,
            let opened = try? channel.open(String(text.dropFirst(2)))
        else {
            session.link.closeFromServer()
            sessions[id] = nil
            return
        }
        session.channel = channel
        sessions[id] = session
        await request(opened, session: id)
    }

    private func hello(_ body: String, session: inout Session) {
        struct Hello: Decodable {
            let v: Int
            let kind: String
            let id: String
            let nonce: String
        }
        guard let hello = try? JSONDecoder().decode(Hello.self, from: Data(body.utf8)),
            let clientNonce = Base64URL.decode(hello.nonce, length: 16)
        else { return session.link.closeFromServer() }
        guard hello.v == protocolVersion else {
            return session.link.deliver(#"mR{"reason":"version"}"#)
        }
        let secret: Data?
        if hello.kind == "pair", let pairing, pairing.id == hello.id {
            secret = pairing.key
            session.pairing = hello.id
        } else if hello.kind == "device", let key = devices[hello.id] {
            secret = key
            session.device = hello.id
        } else {
            secret = nil
        }
        guard let secret else { return session.link.deliver(#"mR{"reason":"unknown"}"#) }
        let hostNonce = randomBytes(16)
        var channel = SessionChannel(
            side: .host, secret: SymmetricKey(data: secret), clientNonce: clientNonce,
            hostNonce: hostNonce, context: "\(hello.kind)|\(hello.id)")
        session.link.deliver(#"mW{"v":1,"nonce":"\#(Base64URL.encode(hostNonce))"}"#)
        let ready: JSONValue = .object([
            "ev": .string("ready"), "host_name": .string(hostName),
            "paired": .bool(hello.kind == "device"),
            "features": .array(features.map(JSONValue.string)),
            // A computer still names the one theme there is: an older phone takes no look without it.
            "look": .object(["theme": .string("aura"), "appearance": .string(look.appearance)]),
        ])
        if let sealed = try? channel.seal(Self.json(ready)) { session.link.deliver("mE" + sealed) }
        session.channel = channel
        session.ready = true
    }

    // MARK: Operations

    private func send(_ value: JSONValue, to id: Int) {
        guard var session = sessions[id], var channel = session.channel,
            let sealed = try? channel.seal(Self.json(value))
        else { return }
        session.channel = channel
        sessions[id] = session
        session.link.deliver("mE" + sealed)
    }

    func reply(_ re: Double, _ data: JSONValue, to id: Int) {
        send(.object(["re": .number(re), "ok": .bool(true), "data": data]), to: id)
    }

    func refuse(_ re: Double, _ code: String, _ message: String, to id: Int) {
        send(
            .object([
                "re": .number(re), "ok": .bool(false),
                "error": .object(["code": .string(code), "message": .string(message)]),
            ]), to: id)
    }

    private var sentFailure = false
    private var scheduleOn = true
    private var scheduleRevision: Int64 = 1

    /// Put a quiet chat at its limit for a phone test and publish the same chat update as a host.
    public func planContinuation(_ chatId: String, at: Int64) {
        guard let row = index(chatId) else { return }
        chats[row].summary.chat.goesOnAt = at
        status(chatId, .stopped, attention: false)
    }

    private func phone(_ choice: JSONValue, re: Double, id: Int) async {
        guard features.contains("phone_work_v1") else {
            return refuse(re, "not_offered", "Update Ghost on your computer.", to: id)
        }
        let chatId = choice["chat_id"]?.string ?? ""
        switch choice["action"]?.string {
        case "checks":
            let checks: [JSONValue] = chatId == "c1" ? [
                .object(["id": .string("check-1"), "turn_id": .string("c1-t0"),
                         "state": .string("failed"), "sent": .bool(sentFailure)]),
            ] : []
            reply(re, .object(["checks": .array(checks), "steer": .bool(true)]), to: id)
        case "check_output", "send_check":
            guard chatId == "c1", choice["run_id"]?.string == "check-1" else {
                return refuse(re, "changed", "The checks ran again.", to: id)
            }
            if choice["action"]?.string == "check_output" {
                reply(re, .object(["output": .string("The login form accepted an empty email.")]), to: id)
            } else if !sentFailure {
                sentFailure = true
                reply(re, .object([:]), to: id)
                await play(chat: chatId, text: "Fix the failed login check")
            } else {
                refuse(re, "changed", "That failure was sent already.", to: id)
            }
        case "limit":
            guard let row = index(chatId), let at = chats[row].summary.chat.goesOnAt,
                  Double(at) == choice["at"]?.number else {
                return refuse(re, "changed", "The chat has moved on.", to: id)
            }
            chats[row].summary.chat.goesOnAt = nil
            status(chatId, .ready, attention: false)
            reply(re, .object([:]), to: id)
            if choice["now"]?.bool == true { await play(chat: chatId, text: "Carry on") }
        case "steer":
            guard let row = index(chatId), chats[row].summary.chat.status == .running,
                  let turn = choice["turn_id"]?.string, turn == chats[row].events.last?.turnId,
                  let words = choice["text"]?.string, !words.isEmpty else {
                return refuse(re, "changed", "The turn has ended.", to: id)
            }
            let key = UUID().uuidString
            append(chatId, [
                .userMessageDelta(messageId: key, text: words),
                .steeringStatus(messageId: key, state: .accepted, detail: nil),
            ])
            reply(re, .object(["message_id": .string(key), "state": .string("accepted")]), to: id)
        case "schedules":
            let item: JSONValue = .object([
                "id": .string("s1"), "project_id": .string("p1"), "name": .string("Daily checks"),
                "enabled": .bool(scheduleOn), "access": .string("ask"),
                "next_at": scheduleOn ? .number(Double(Script.now + 3_600_000)) : .null,
                "last": .string("done"), "updated_at": .number(Double(scheduleRevision)),
            ])
            reply(re, .object(["schedules": .array([item])]), to: id)
        case "schedule":
            guard choice["id"]?.string == "s1", choice["updated_at"]?.number == Double(scheduleRevision) else {
                return refuse(re, "changed", "Refresh the schedule.", to: id)
            }
            scheduleRevision += 1
            if choice["run"]?.bool == true {
                let chat = newChat(folder: "f1", agent: "claude-code")
                reply(re, .object(["chat_id": .string(chat.chat.id)]), to: id)
                await play(chat: chat.chat.id, text: "Run the daily checks")
            } else {
                scheduleOn = false
                reply(re, .object([:]), to: id)
            }
        default:
            refuse(re, "invalid", "Unknown phone action.", to: id)
        }
    }

    private func request(_ text: String, session id: Int) async {
        guard let request = try? JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)),
            let re = request["id"]?.number, let op = request["op"]?.string
        else { return }
        asked.append(op)
        if let pairingId = sessions[id]?.pairing {
            guard op == "pair" else { return refuse(re, "pair_first", "Pair this iPhone first.", to: id) }
            guard pairing?.id == pairingId else {
                return refuse(re, "expired", "This pairing link is no longer open. Create a new one in Ghost.", to: id)
            }
            let device = Base64URL.encode(randomBytes(8))
            let key = randomBytes(32)
            devices[device] = key
            pairing = nil
            sessions[id]?.pairing = nil
            sessions[id]?.device = device
            return reply(
                re,
                .object([
                    "device_id": .string(device), "device_key": .string(Base64URL.encode(key)),
                    "features": .array(features.map(JSONValue.string)),
                ]), to: id)
        }
        let chatId = request["chat_id"]?.string ?? ""
        switch op {
        case "phone_work":
            await phone(request["choice"] ?? .null, re: re, id: id)
        case "overview":
            reply(re, (try? JSONValue.of(overview())) ?? .null, to: id)
        case "open":
            guard let chat = chats.first(where: { $0.id == chatId }) else {
                return refuse(re, "not_found", "That chat is gone.", to: id)
            }
            sessions[id]?.following = chatId
            var snapshot = ChatSnapshot(chat: chat.summary.chat, session: SessionInfo(status: chat.summary.chat.status))
            snapshot.tasks = chat.events.compactMap { item in
                if case .taskUpdated(let task) = item.event, task.status == .running { return task }
                return nil
            }
            let attach = ChatAttach(
                subscriptionId: "s\(id)", nextSeq: Int64(chat.events.count), snapshot: snapshot,
                history: HistoryPage(chatId: chatId, items: chat.events, hasMore: false))
            reply(re, (try? JSONValue.of(attach)) ?? .null, to: id)
        case "close":
            sessions[id]?.following = nil
            reply(re, .object([:]), to: id)
        case "history":
            reply(re, (try? JSONValue.of(HistoryPage(chatId: chatId, items: [], hasMore: false))) ?? .null, to: id)
        case "send":
            let text = request["text"]?.string ?? ""
            guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                return refuse(re, "empty", "Write something first.", to: id)
            }
            let queued = chats.first(where: { $0.id == chatId })?.summary.chat.status == .running
            turns += 1
            reply(re, .object(["prompt_id": .string("q\(turns)"), "queued": .bool(queued)]), to: id)
            if !queued { await play(chat: chatId, text: text) }
        case "interrupt":
            reply(re, .object([:]), to: id)
            await stop(chat: chatId)
        case "permission":
            reply(re, .object([:]), to: id)
            await resolve(chat: chatId, option: request["option_id"]?.string)
        case "answer":
            let answer = try? request["answer"]?.decode(UiAnswer.self)
            // As a computer refuses an answer that cannot be taken: the form still waits.
            if case .form(_, let values)? = answer, Self.json(values).contains("\"taken\"") {
                return refuse(re, "invalid", "A project has that name already.", to: id)
            }
            reply(re, .object([:]), to: id)
            await settle(chat: chatId, answer: answer)
        case "create":
            let created = newChat(folder: request["folder_id"]?.string ?? "f1", agent: request["agent_id"]?.string)
            turns += 1
            reply(
                re,
                .object([
                    "chat": (try? JSONValue.of(created)) ?? .null,
                    "sent": .object(["prompt_id": .string("q\(turns)"), "queued": .bool(false)]),
                ]), to: id)
            await play(chat: created.chat.id, text: request["text"]?.string ?? "")
        case "options":
            reply(
                re,
                .object([
                    "models": .array([
                        .object(["value": .string("opus"), "name": .string("Opus 5.5")]),
                        .object(["value": .string("sonnet"), "name": .string("Sonnet 5.5")]),
                    ]),
                    "model": .string(models[chatId] ?? "opus"),
                    "thinking": .array([
                        .object(["value": .string("low"), "name": .string("Low")]),
                        .object(["value": .string("medium"), "name": .string("Medium")]),
                        .object(["value": .string("high"), "name": .string("High")]),
                    ]),
                    "thinking_level": .string(levels[chatId] ?? "high"),
                    "speed": features.contains("speed_v1") ? .object([
                        "choices": .array([
                            .object(["value": .string("off"), "name": .string("Standard")]),
                            .object(["value": .string("on"), "name": .string("Fast")]),
                        ]),
                        "current": .string(speeds[chatId] ?? "off"),
                        "note": .string("Fast uses more of your plan."),
                        "faster": .array([.string("on")]),
                    ]) : .null,
                    "access": .array([
                        .object(["value": .string("ask"), "name": .string("Ask first")]),
                        .object(["value": .string("auto_edit"), "name": .string("Edit without asking")]),
                        .object(["value": .string("full_auto"), "name": .string("Full access")]),
                    ]),
                    "access_mode": .string(state.access[chatId] ?? "ask"),
                ]), to: id)
        case "set_speed":
            guard let speed = request["speed"]?.string, ["on", "off"].contains(speed) else {
                return refuse(re, "invalid", "Choose a speed this agent offers.", to: id)
            }
            speeds[chatId] = speed
            reply(re, .object([:]), to: id)
        case "bot_ask":
            reply(re, mockBotAsk ?? .object([:]), to: id)
        case "answer_bot_ask":
            guard case .object(let held)? = mockBotAsk, case .object(let ask)? = held["ask"],
                  ask["id"] == request["ask"] else {
                return refuse(re, "gone", "That question is over.", to: id)
            }
            mockBotAsk = nil
            reply(re, .object([:]), to: id)
        case "set_model":
            guard let model = request["model"]?.string, ["opus", "sonnet"].contains(model) else {
                return refuse(re, "invalid", "That model is unavailable.", to: id)
            }
            models[chatId] = model
            reply(re, .object([:]), to: id)
        case "set_thinking":
            guard let level = request["level"]?.string, ["low", "medium", "high"].contains(level) else {
                return refuse(re, "invalid", "That thinking level is unavailable.", to: id)
            }
            levels[chatId] = level
            reply(re, .object([:]), to: id)
        case "chat_accounts", "switch_account":
            guard let device = sessions[id]?.device, accountDevices.contains(device) else {
                return refuse(re, "permission_required", "Allow saved Claude accounts on the computer.", to: id)
            }
            guard let chat = chats.first(where: { $0.id == chatId }), chat.summary.chat.agentId == "claude-code" else {
                return refuse(re, "invalid", "Choose a Claude chat.", to: id)
            }
            if op == "chat_accounts" {
                reply(re, .object([
                    "accounts": .array([
                        .object(["value": .string("own"), "name": .string("Claude’s own sign-in")]),
                        .object(["value": .string("work"), "name": .string("Work")]),
                    ]),
                    "current": .string(accounts[chatId] ?? "own"),
                ]), to: id)
            } else {
                guard !chat.summary.chat.status.isWorking, let value = request["account_id"]?.string,
                      ["own", "work"].contains(value) else {
                    return refuse(re, "invalid", "The account is unavailable.", to: id)
                }
                accounts[chatId] = value
                reply(re, .object([:]), to: id)
            }
        case "switch_agent":
            guard let index = chats.firstIndex(where: { $0.id == chatId }),
                  !chats[index].summary.chat.status.isWorking,
                  let agent = Script.agents.first(where: { $0.id == request["agent_id"]?.string && $0.available }) else {
                return refuse(re, "invalid", "The agent cannot take the chat now.", to: id)
            }
            chats[index].summary.chat.agentId = agent.id
            chats[index].summary.chat.agentName = agent.name
            models[chatId] = nil
            levels[chatId] = nil
            reply(re, .object(["chat_id": .string(chatId)]), to: id)
        case "inbox":
            reply(re, inbox(), to: id)
        case "search":
            let query = (request["query"]?.string ?? "").lowercased()
            let hits = chats.filter { ($0.summary.chat.title ?? "").lowercased().contains(query) }
            reply(
                re,
                .object([
                    "hits": .array(
                        hits.map {
                            .object([
                                "chat_id": .string($0.id), "title": .string($0.summary.chat.title ?? ""),
                                "snippet": .null, "at": .number(Double($0.summary.chat.updatedAt)),
                            ])
                        })
                ]), to: id)
        case "forget":
            if let device = sessions[id]?.device { devices[device] = nil }
            reply(re, .object([:]), to: id)
            sessions[id]?.link.closeFromServer()
        default:
            if !control(op, request, re: re, session: id) {
                refuse(re, "not_offered", "This computer's Ghost does not offer that.", to: id)
            }
        }
    }

    /// Tells every session a chat changed, as a status update does.
    func announce(_ chatId: String) {
        if let chat = chats.first(where: { $0.id == chatId }) {
            status(chatId, chat.summary.chat.status, attention: chat.summary.chat.needsAttention)
        } else {
            refetchAll()
        }
    }

    /// A chat left the list: every session reads the overview again (a status for a chat it does
    /// not know makes it do so).
    private func refetchAll() {
        let event: JSONValue = .object([
            "ev": .string("chat"),
            "update": .object([
                "chat_id": .string("gone-\(Int.random(in: 0...1_000_000))"), "status": .string("stopped"),
                "needs_attention": .bool(false), "title": .null, "updated_at": .number(0),
            ]),
        ])
        for (id, session) in sessions where session.ready && session.device != nil { send(event, to: id) }
    }

    func overview() -> Overview {
        Overview(
            hostName: hostName, projects: Script.projects + [
                ProjectSummary(id: "ghost:chats", name: "Chats", folders: [
                    ProjectFolder(id: "ghost:chats", projectId: "ghost:chats", displayName: "No folder", path: nil, kind: .local),
                ], loose: true),
            ],
            chats: chats.map(\.summary).sorted { $0.chat.updatedAt > $1.chat.updatedAt },
            agents: Script.agents, defaultAgent: "claude-code")
    }

    private func inbox() -> JSONValue {
        var asking: [JSONValue] = []
        var working: [JSONValue] = []
        var recent: [JSONValue] = []
        for chat in chats {
            if let request = chat.pending {
                // Beside a title that does not hold it, as the computer sends it, and what else it holds.
                let command = request.rawInput?["command"]?.string.flatMap { request.title.contains($0) ? nil : $0 }
                var rest: [JSONValue] = []
                if case .object(let input)? = request.rawInput {
                    for (name, value) in input.sorted(by: { $0.key < $1.key })
                    where name != "command" && value.string != request.title {
                        rest.append(.object(["name": .string(name), "text": .string(value.string ?? Self.json(value))]))
                    }
                }
                asking.append(
                    .object([
                        "chat_id": .string(chat.id),
                        "request": .object([
                            "id": .string(request.requestId), "kind": .string("permission"),
                            "title": .string(request.title), "command": command.map(JSONValue.string) ?? .null,
                            "partial": .bool(!rest.isEmpty), "rest": rest.isEmpty ? .null : .array(rest),
                            "options": (try? JSONValue.of(request.options)) ?? .array([]),
                        ]),
                    ]))
            } else if let question = chat.question {
                asking.append(
                    .object([
                        "chat_id": .string(chat.id),
                        "request": .object([
                            "id": .string(question.requestId), "kind": .string("question"),
                            "title": .string(question.prompt.message), "partial": .bool(false),
                            "prompt": (try? JSONValue.of(question.prompt)) ?? .null,
                        ]),
                    ]))
            } else if chat.summary.chat.status.isWorking {
                working.append(
                    .object([
                        "chat_id": .string(chat.id), "line": .string("Running `swift test`"),
                        "since": .number(Double(Script.now - 240_000)),
                    ]))
            } else {
                let failed = chat.summary.chat.status == .failed
                var entry: [String: JSONValue] = [
                    "chat_id": .string(chat.id), "ended_at": .number(Double(chat.summary.chat.updatedAt)),
                    "duration_ms": .number(192_000),
                    "line": .string(failed ? "The agent stopped unexpectedly." : "The tests pass: 42 passed."),
                ]
                if !failed {
                    entry["files"] = .number(2)
                    entry["added"] = .number(9)
                    entry["removed"] = .number(1)
                }
                if chat.id == "c1" {
                    entry["pull_request"] = .object([
                        "number": .number(12), "state": .string("open"), "checks": .string("passed"),
                    ])
                }
                recent.append(.object(entry))
            }
        }
        return .object(["asking": .array(asking), "working": .array(working), "recent": .array(recent)])
    }

    func newChat(folder: String, agent: String?) -> WorkspaceChat {
        let id = "c\(chats.count + 1)"
        let agentId = agent ?? "claude-code"
        let name = Script.agents.first { $0.id == agentId }?.name ?? agentId
        let chat = WorkspaceChat(
            chat: ChatSummary(
                id: id, title: "New chat", agentId: agentId, agentName: name, folder: "/Users/you/code/ghost",
                status: .ready, needsAttention: false, createdAt: Script.now, updatedAt: Script.now),
            projectId: folder == "ghost:chats" ? folder : (folder == "f2" ? "p2" : "p1"), folderId: folder)
        chats.insert(MockChat(summary: chat, events: []), at: 0)
        return chat
    }

    // MARK: The scripted agent

    private func index(_ chatId: String) -> Int? { chats.firstIndex { $0.id == chatId } }

    func status(_ chatId: String, _ status: SessionStatus, attention: Bool) {
        guard let at = index(chatId) else { return }
        chats[at].summary.chat.status = status
        chats[at].summary.chat.needsAttention = attention
        chats[at].summary.chat.updatedAt = Int64(Date().timeIntervalSince1970 * 1000)
        let update = chats[at].summary.chat
        let event: JSONValue = .object([
            "ev": .string("chat"),
            "update": .object([
                "chat_id": .string(chatId), "status": .string(update.status.rawValue),
                "needs_attention": .bool(attention), "title": update.title.map(JSONValue.string) ?? .null,
                "updated_at": .number(Double(update.updatedAt)),
                "goes_on_at": update.goesOnAt.map { .number(Double($0)) } ?? .null,
            ]),
        ])
        for (id, session) in sessions where session.ready && session.device != nil { send(event, to: id) }
    }

    private func append(_ chatId: String, _ events: [GhostEvent]) {
        guard let at = index(chatId), !events.isEmpty else { return }
        let start = Int64(chats[at].events.count)
        let turn = chats[at].events.last?.turnId
        for (offset, event) in events.enumerated() {
            chats[at].events.append(
                HistoryItem(seq: start + Int64(offset), turnId: turn, at: Int64(Date().timeIntervalSince1970 * 1000), event: event))
        }
        let batch = EventBatch(chatId: chatId, seqStart: start, events: events)
        guard let json = try? JSONValue.of(batch) else { return }
        for (id, session) in sessions where session.following == chatId {
            send(.object(["ev": .string("frame"), "batch": json]), to: id)
        }
    }

    private func play(chat chatId: String, text: String) async {
        turns += 1
        let turn = "\(chatId)-t\(turns)"
        let question = Script.question(text, id: "\(turn)-q")
        let script = question.map { Script.asks($0, turn: turn, text: text) }
            ?? Script.turn(chat: chatId, number: turns, text: text).before
        status(chatId, .running, attention: false)
        for event in script {
            try? await Task.sleep(for: pace)
            append(chatId, [event])
            guard let at = index(chatId) else { return }
            switch event {
            case .permissionRequested(let request): chats[at].pending = request
            case .uiRequest(let request): chats[at].question = request
            default: continue
            }
            status(chatId, .running, attention: true)
        }
    }

    private func settle(chat chatId: String, answer: UiAnswer?) async {
        guard let at = index(chatId), let request = chats[at].question else { return }
        chats[at].question = nil
        append(chatId, [.uiResolved(requestId: request.requestId, answer: answer, by: .user)])
        status(chatId, .running, attention: false)
        // Its turn names it: "c5-t2-q".
        for event in Script.answered(answer, turn: String(request.requestId.dropLast(2))) {
            try? await Task.sleep(for: pace)
            append(chatId, [event])
        }
        status(chatId, .ready, attention: false)
    }

    private func resolve(chat chatId: String, option: String?) async {
        guard let at = index(chatId), let request = chats[at].pending else { return }
        chats[at].pending = nil
        let decision: PermissionDecision = option.map { .selected(optionId: $0, plan: nil) } ?? .cancelled
        append(chatId, [.permissionResolved(requestId: request.requestId, decision: decision, by: .user)])
        status(chatId, .running, attention: false)
        let turn = turns
        let kind = request.options.first { $0.optionId == option }?.kind
        let refused = kind != .allowOnce && kind != .allowAlways
        for event in Script.turn(chat: chatId, number: turn, text: "", refused: refused).after {
            try? await Task.sleep(for: pace)
            append(chatId, [event])
        }
        status(chatId, .ready, attention: false)
    }

    private func stop(chat chatId: String) async {
        guard let at = index(chatId) else { return }
        if let request = chats[at].pending {
            chats[at].pending = nil
            append(chatId, [.permissionResolved(requestId: request.requestId, decision: .cancelled, by: .turn)])
        }
        if let question = chats[at].question {
            chats[at].question = nil
            append(chatId, [.uiResolved(requestId: question.requestId, answer: nil, by: .turn)])
        }
        if let turn = chats[at].events.last?.turnId {
            append(chatId, [.turnEnded(turnId: turn, stopReason: .cancelled, usage: nil, durationMs: nil, recovered: false)])
        }
        status(chatId, .ready, attention: false)
    }

    static func json(_ value: JSONValue) -> String {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.withoutEscapingSlashes]
        return String(decoding: (try? encoder.encode(value)) ?? Data(), as: UTF8.self)
    }
}
