/// Optional iPhone controls. Calls are always gated by the feature list in Ready.
extension RemoteOp {
    private static func work(_ action: String, _ values: [String: JSONValue] = [:]) -> RemoteOp {
        var choice = values
        choice["action"] = .string(action)
        return RemoteOp("phone_work", ["choice": .object(choice)], feature: "phone_work_v1")
    }

    public static func checks(_ chat: String) -> RemoteOp {
        work("checks", ["chat_id": .string(chat)])
    }

    public static func checkOutput(_ chat: String, run: String) -> RemoteOp {
        work("check_output", ["chat_id": .string(chat), "run_id": .string(run)])
    }

    public static func sendCheck(_ chat: String, run: String) -> RemoteOp {
        work("send_check", ["chat_id": .string(chat), "run_id": .string(run)])
    }

    public static func limit(_ chat: String, at: Int64, now: Bool) -> RemoteOp {
        work("limit", ["chat_id": .string(chat), "at": .number(Double(at)), "now": .bool(now)])
    }

    public static func steer(_ chat: String, turn: String, text: String) -> RemoteOp {
        work("steer", ["chat_id": .string(chat), "turn_id": .string(turn), "text": .string(text)])
    }

    public static let schedules = work("schedules")

    public static func schedule(_ item: PhoneSchedule, run: Bool) -> RemoteOp {
        work("schedule", [
            "id": .string(item.id), "updated_at": .number(Double(item.updatedAt)), "run": .bool(run),
        ])
    }
}

public struct PhoneChecks: Decodable, Sendable {
    public let checks: [PhoneCheck]
    public let steer: Bool
}

public struct PhoneCheck: Decodable, Hashable, Identifiable, Sendable {
    public let id: String
    public let turnId: String
    public let state: String
    public let sent: Bool

    enum CodingKeys: String, CodingKey {
        case id, state, sent
        case turnId = "turn_id"
    }
}

public struct PhoneCheckOutput: Decodable, Sendable {
    public let output: String
}

public struct PhoneSteering: Decodable, Sendable {
    public let state: SteeringState
    public let detail: String?
}

public struct PhoneSchedules: Decodable, Sendable {
    public let schedules: [PhoneSchedule]
}

public struct PhoneSchedule: Decodable, Hashable, Identifiable, Sendable {
    public let id: String
    public let name: String
    public let projectId: String?
    public let enabled: Bool
    public let access: String
    public let nextAt: Int64?
    public let last: String?
    public let updatedAt: Int64

    enum CodingKeys: String, CodingKey {
        case id, name, enabled, access, last
        case projectId = "project_id", nextAt = "next_at", updatedAt = "updated_at"
    }
}

public struct PhoneStarted: Decodable, Sendable {
    public let chatId: String
    enum CodingKeys: String, CodingKey { case chatId = "chat_id" }
}
