public import Foundation
public import GhostWire

/// The made-up computer's chats: what each says, and the turn a new message starts. They read like
/// real work so the app's screens can be judged on them.
public struct MockChat: Sendable {
    public var summary: WorkspaceChat
    public var events: [HistoryItem]
    public var pending: PermissionRequest?
    /// A question or a form that waits for its answer.
    public var question: UiRequest?

    var id: String { summary.chat.id }
}

enum Script {
    /// When the made-up computer started. Its chats are dated from it, so they read as this
    /// morning's work on any day: a fixed date put "Fix the login form" out of the Inbox's Today a
    /// day later, and every test that opens it from there failed.
    static let now = Int64(Date().timeIntervalSince1970 * 1000)

    static func summary(
        _ id: String, _ title: String, agent: (String, String), project: String, folder: String,
        status: SessionStatus, attention: Bool = false, minutesAgo: Int64
    ) -> WorkspaceChat {
        WorkspaceChat(
            chat: ChatSummary(
                id: id, title: title, agentId: agent.0, agentName: agent.1, folder: folder,
                status: status, needsAttention: attention, createdAt: now - minutesAgo * 60_000 - 3_600_000,
                updatedAt: now - minutesAgo * 60_000),
            projectId: project, folderId: project == "p1" ? "f1" : "f2")
    }

    static let claude = ("claude-code", "Claude Code")
    static let codex = ("codex", "Codex")

    static func history(_ chat: String, _ events: [GhostEvent], turn: String) -> [HistoryItem] {
        events.enumerated().map { index, event in
            HistoryItem(seq: Int64(index), turnId: turn, at: now - Int64(events.count - index) * 1_000, event: event)
        }
    }

    static let loginAnswer = """
        The submit handler never checks the email field, so an empty form posts. I added a check \
        before the request goes out:

        ```ts
        if (!email.includes("@")) {
          setError("Enter your email address.");
          return;
        }
        ```

        | Case | Before | After |
        | --- | --- | --- |
        | Empty | Posted | Refused |
        | `a@b` | Posted | Posted |

        The tests pass: **42 passed**, none failed.
        """

    /// What an agent asked in two parts, one answered with its own choice and one in the person's words.
    static let lines = UiRequest(
        requestId: "q3",
        prompt: .questions(
            message: "Claude needs your input",
            questions: [
                UiQuestion(
                    id: "length", header: "Length", question: "How long may a line be?",
                    options: [
                        UiQuestionOption(label: "One sentence", description: "What changed, and nothing else"),
                        UiQuestionOption(label: "Two at most", description: "Room for why it changed"),
                    ],
                    multiSelect: false, allowFreeText: true),
                UiQuestion(
                    id: "versions", header: "Versions", question: "Which versions?",
                    options: [
                        UiQuestionOption(label: "The newest", description: ""),
                        UiQuestionOption(label: "All of them", description: ""),
                    ],
                    multiSelect: true, allowFreeText: true),
            ]))

    /// What an agent asks before it begins, by the first words of the message it got: a server's form with a
    /// field of every kind, a form of its own with a field beside its choices for another answer, or questions.
    static func question(_ text: String, id: String) -> UiRequest? {
        if text.hasPrefix("Set up the preview") {
            return form("Set up the preview", source: "deploy", serversFields, id: id)
        }
        if text.hasPrefix("Set up the project") {
            return form("Set up the project\n\nA few things I cannot guess.", source: nil, ownFields, id: id)
        }
        return text.hasPrefix("Tidy the versions") ? UiRequest(requestId: id, prompt: lines.prompt) : nil
    }

    private static func form(_ message: String, source: String?, _ fields: String, id: String) -> UiRequest {
        let fields = try! JSONDecoder().decode(JSONValue.self, from: Data(fields.utf8))
        return UiRequest(requestId: id, prompt: .form(message: message, source: source, fields: fields))
    }

    private static let serversFields = #"""
        [
          {"id": "name", "label": "Project name", "description": "Lowercase letters and dashes.", "required": true,
           "kind": {"type": "text", "min_length": 2, "max_length": 40}},
          {"id": "region", "label": "Region", "required": true,
           "kind": {"type": "choice", "options": ["Ireland", "Virginia", "Tokyo"]}},
          {"id": "copies", "label": "Copies",
           "kind": {"type": "number", "integer": true, "minimum": 1, "maximum": 5, "default": 2}},
          {"id": "memory", "label": "Memory in GB", "kind": {"type": "number", "minimum": 0.5}},
          {"id": "offset", "label": "Hours from UTC", "kind": {"type": "number"}},
          {"id": "tell", "label": "Email me when it is live", "description": "One message, and no more.",
           "kind": {"type": "boolean"}},
          {"id": "mail", "label": "Email", "kind": {"type": "text", "format": "email"}},
          {"id": "hook",
           "label": "Which address should it call once the preview is live and every one of its checks has passed?",
           "kind": {"type": "text", "format": "uri"}},
          {"id": "until", "label": "Take it down on", "kind": {"type": "text", "format": "date"}},
          {"id": "at", "label": "Publish at",
           "kind": {"type": "text", "format": "date_time", "default": "2026-11-05T08:30:00.000Z"}},
          {"id": "watch", "label": "What should it watch?", "description": "One or two.", "required": true,
           "kind": {"type": "choice", "options": ["Errors", "Load times", "Visits"], "multiple": true,
                    "min_items": 1, "max_items": 2, "default": [0]}},
          {"id": "words", "label": "Words for the team", "required": true,
           "kind": {"type": "text",
                    "default": "The preview is up.\nIt goes away on Friday.\n\nSay so if you need it longer."}}
        ]
        """#

    private static let ownFields = #"""
        [
          {"id": "name", "label": "Project name", "description": "orbit", "required": true,
           "kind": {"type": "text", "min_length": 2, "max_length": 20}},
          {"id": "workers", "label": "How many workers?",
           "kind": {"type": "number", "minimum": 1, "maximum": 8, "default": 2}},
          {"id": "places", "label": "Which places?",
           "kind": {"type": "choice", "options": ["Home", "Shop", "Other"], "multiple": true, "default": [0]}},
          {"id": "places__other", "label": "Other answer", "description": "Another answer, added to those checked",
           "kind": {"type": "text"}},
          {"id": "tests", "label": "Write tests too", "kind": {"type": "boolean", "default": false}},
          {"id": "notes", "label": "Anything else?", "required": true,
           "kind": {"type": "text", "default": "Keep it small.\nThanks."}}
        ]
        """#

    /// The turn of a message that sets off a question, up to it.
    static func asks(_ question: UiRequest, turn: String, text: String) -> [GhostEvent] {
        [
            .turnStarted(turnId: turn, promptId: nil),
            .userMessageDelta(messageId: "\(turn).u", text: text),
            .messageDelta(messageId: "\(turn)-m1", text: "Before I begin, I need a few answers."),
            .messageCompleted(messageId: "\(turn)-m1"),
            .uiRequest(question),
        ]
    }

    /// What comes after its answer.
    static func answered(_ answer: UiAnswer?, turn: String) -> [GhostEvent] {
        let went = if let answer { answer != .form(accept: false, values: .array([])) } else { false }
        return [
            .messageDelta(messageId: "\(turn)-m2", text: went ? "Thanks. All of it is set up." : "Then I leave it as it is."),
            .messageCompleted(messageId: "\(turn)-m2"),
            .turnEnded(turnId: turn, stopReason: .endTurn, usage: nil, durationMs: 4_000, recovered: false),
        ]
    }

    /// The same in the input of Claude's call, by which its card is known to be the call's.
    static let linesInput = JSONValue.object([
        "questions": .array([
            .object(["header": .string("Length"), "question": .string("How long may a line be?")]),
            .object(["header": .string("Versions"), "question": .string("Which versions?")]),
        ])
    ])

    static func chats() -> [MockChat] {
        let fix = summary(
            "c1", "Fix the login form", agent: claude, project: "p1", folder: "/Users/you/code/ghost",
            status: .ready, minutesAgo: 12)
        let ship = summary(
            "c2", "Ship the iPhone app", agent: codex, project: "p1", folder: "/Users/you/code/ghost",
            status: .running, minutesAgo: 0)
        let tidy = summary(
            "c3", "Tidy the changelog", agent: claude, project: "p2", folder: "/Users/you/code/site",
            status: .running, attention: true, minutesAgo: 1)
        let speed = summary(
            "c4", "Speed up the history page", agent: codex, project: "p2",
            folder: "/Users/you/code/site", status: .failed, minutesAgo: 95)
        let tidyRequest = PermissionRequest(
            requestId: "r3", toolCallId: "t3b", title: "Run `pnpm lint --fix`", kind: .execute,
            rawInput: .object(["command": .string("pnpm lint --fix")]),
            options: [
                PermissionOption(optionId: "allow", kind: .allowOnce, label: "Allow once"),
                PermissionOption(optionId: "always", kind: .allowAlways, label: "Always allow"),
                PermissionOption(optionId: "reject", kind: .rejectOnce, label: "Reject"),
            ])
        return [
            MockChat(
                summary: fix,
                events: history(
                    "c1",
                    [
                        .turnStarted(turnId: "c1-t0", promptId: nil),
                        .userMessageDelta(messageId: "c1-t0.u", text: "Why does the login form submit empty emails?"),
                        .thoughtDelta(thoughtId: "c1-th", text: "Look at the submit handler first."),
                        .thoughtCompleted(thoughtId: "c1-th", durationMs: 2_400),
                        .toolCall(
                            ToolCall(
                                toolCallId: "c1-t1", kind: .read, title: "Read src/login.ts",
                                status: .completed,
                                locations: [ToolLocation(path: "src/login.ts", line: 12)])),
                        .toolCall(
                            ToolCall(
                                toolCallId: "c1-t2", kind: .edit, title: "Edit src/login.ts",
                                status: .completed,
                                content: [
                                    .diff(
                                        path: "src/login.ts", oldText: "submit(email);\n",
                                        newText: "if (!email.includes(\"@\")) return;\nsubmit(email);\n",
                                        truncated: nil)
                                ])),
                        .toolCall(
                            ToolCall(
                                toolCallId: "c1-t3", kind: .execute, title: "Run `pnpm test`",
                                status: .completed,
                                content: [.terminal(output: "42 passed\n", exitCode: 0, truncated: nil)])),
                        .messageDelta(messageId: "c1-m", text: loginAnswer),
                        .messageCompleted(messageId: "c1-m"),
                        .usageUpdated(UsageInfo(contextUsed: 82_000, contextSize: 200_000, cost: Cost(amount: 0.42, currency: "USD"))),
                        .turnEnded(turnId: "c1-t0", stopReason: .endTurn, usage: nil, durationMs: 192_000, recovered: false),
                    ], turn: "c1-t0")),
            MockChat(
                summary: ship,
                events: history(
                    "c2",
                    [
                        .turnStarted(turnId: "c2-t0", promptId: nil),
                        .userMessageDelta(messageId: "c2-t0.u", text: "Build the release and run every check."),
                        .planUpdated(entries: [
                            PlanEntry(content: "Build the app", status: .completed, priority: .high),
                            PlanEntry(content: "Run the unit tests", status: .inProgress, priority: .high),
                            PlanEntry(content: "Take the screenshots", status: .pending, priority: .medium),
                        ]),
                        .toolCall(
                            ToolCall(
                                toolCallId: "c2-t1", kind: .execute, title: "Run `xcodebuild build`",
                                status: .completed,
                                content: [.terminal(output: "** BUILD SUCCEEDED **\n", exitCode: 0, truncated: nil)])),
                        .toolCall(
                            ToolCall(
                                toolCallId: "c2-t2", kind: .execute, title: "Run `swift test`",
                                status: .inProgress)),
                        .taskUpdated(
                            backgroundTask(
                                id: "c2-k1", title: "Review the diff", activity: "Reading 4 files",
                                prompt: "Read the branch's changes and list what is wrong, most serious first.")),
                    ], turn: "c2-t0")),
            MockChat(
                summary: tidy,
                events: history(
                    "c3",
                    [
                        .turnStarted(turnId: "c3-t0", promptId: nil),
                        .userMessageDelta(messageId: "c3-t0.u", text: "Make every changelog line short and plain."),
                        .toolCall(
                            ToolCall(toolCallId: "c3-t1", kind: .read, title: "Read CHANGELOG.md", status: .completed)),
                        .toolCall(
                            ToolCall(
                                toolCallId: "c3-ask", kind: .other, title: "Ask 2 questions", status: .completed,
                                rawInput: linesInput, toolName: "AskUserQuestion")),
                        .uiRequest(lines),
                        .uiResolved(
                            requestId: lines.requestId,
                            answer: .questions(answers: [
                                UiQuestionAnswer(questionId: "length", selected: [0], text: nil),
                                UiQuestionAnswer(questionId: "versions", selected: [], text: "Everything since the summer"),
                            ]),
                            by: .user),
                        .messageDelta(messageId: "c3-m", text: "I shortened 14 lines. Before I commit, I want to run the linter."),
                        .messageCompleted(messageId: "c3-m"),
                        .toolCall(
                            ToolCall(toolCallId: "t3b", kind: .execute, title: "Run `pnpm lint --fix`", status: .pending)),
                        .permissionRequested(tidyRequest),
                    ], turn: "c3-t0"),
                pending: tidyRequest),
            MockChat(
                summary: speed,
                events: history(
                    "c4",
                    [
                        // A Software Factory worker: Ghost sent its assignment, not the person.
                        .turnStarted(turnId: "c4-t0", promptId: nil, origin: .project),
                        .userMessageDelta(
                            messageId: "c4-t0.u",
                            text: "[auracode project event] Assignment for worker \"history\"\n\nMake the history page load faster. Report what you changed when you finish."),
                        .error(kind: .agentExited, message: "The agent stopped unexpectedly.", detail: "exit status 137", recoverable: true),
                        .turnEnded(turnId: "c4-t0", stopReason: .error, usage: nil, durationMs: 41_000, recovered: false),
                    ], turn: "c4-t0")),
        ]
    }

    /// A background subagent, as the desktop reports one.
    static func backgroundTask(id: String, title: String, activity: String, prompt: String) -> BackgroundTask {
        let json: JSONValue = .object([
            "task_id": .string(id), "kind": .string("agent"), "title": .string(title),
            "agent_type": .string("reviewer"), "tool_call_id": .null, "parent_task_id": .null,
            "backgrounded": .bool(true), "status": .string("running"), "activity": .string(activity),
            "tool_uses": .number(6), "tokens": .number(18_400), "duration_ms": .null,
            "started_at": .number(Double(now - 95_000)), "ended_at": .null, "prompt": .string(prompt),
            "summary": .null, "summary_truncated": .null,
        ])
        return try! json.decode(BackgroundTask.self)
    }

    static let projects = [
        ProjectSummary(
            id: "p1", name: "Ghost", defaultAgent: "claude-code",
            folders: [ProjectFolder(id: "f1", projectId: "p1", displayName: "Ghost", path: "/Users/you/code/ghost")]),
        ProjectSummary(
            id: "p2", name: "Website", defaultAgent: "codex",
            folders: [ProjectFolder(id: "f2", projectId: "p2", displayName: "site", path: "/Users/you/code/site")]),
    ]

    static let agents = [
        RemoteAgent(id: "claude-code", name: "Claude Code", available: true),
        RemoteAgent(id: "codex", name: "Codex", available: true),
        RemoteAgent(id: "grok", name: "Grok Build", available: false),
    ]

    /// What the agent of a new turn asks to run.
    static let command = """
        cat > tests/login.test.ts <<'EOF'
        import { expect, test } from "vitest";
        import { submit } from "../src/login";

        test("refuses an empty email", async () => {
          expect(await submit("")).toBe("Enter your email address.");
        });

        test("refuses a name alone", async () => {
          expect(await submit("sam")).toBe("Enter your email address.");
        });

        test("sends a whole address", async () => {
          expect(await submit("sam@example.com")).toBe("Sent");
        });
        EOF
        npm test
        """

    /// The turn a message starts: it thinks, reads, asks to run the tests, and finishes once answered.
    /// It asks as Claude Code does, in its own words, with the command itself and how long it may take
    /// in what it sends along, and offers the rule it would write. A refused run comes back as failed,
    /// as an agent reports one.
    static func turn(
        chat: String, number: Int, text: String, refused: Bool = false
    ) -> (before: [GhostEvent], request: PermissionRequest, after: [GhostEvent]) {
        let turn = "\(chat)-t\(number)"
        let words = "Test the email check and run the suite"
        let request = PermissionRequest(
            requestId: "\(turn)-p", toolCallId: "\(turn)-run", title: words, kind: .execute,
            rawInput: .object([
                "command": .string(command), "description": .string(words), "timeout": .number(120_000),
            ]),
            options: [
                PermissionOption(optionId: "allow", kind: .allowOnce, label: "Allow once"),
                PermissionOption(
                    optionId: "always", kind: .allowAlways,
                    label: "Always allow Bash(cat:*), Bash(npm test:*) in this project"),
                PermissionOption(optionId: "reject", kind: .rejectOnce, label: "Reject"),
            ])
        let before: [GhostEvent] = [
            .turnStarted(turnId: turn, promptId: nil),
            .userMessageDelta(messageId: "\(turn).u", text: text),
            .thoughtDelta(thoughtId: "\(turn)-th", text: "The handler sends whatever the field holds. A test first, then the check."),
            .thoughtCompleted(thoughtId: "\(turn)-th", durationMs: 1_600),
            .messageDelta(messageId: "\(turn)-m1", text: "Looking at the **login form** now."),
            .messageCompleted(messageId: "\(turn)-m1"),
            .toolCall(ToolCall(toolCallId: "\(turn)-read", kind: .read, title: "Read src/login.ts", status: .completed)),
            .toolCall(ToolCall(toolCallId: "\(turn)-tests", kind: .read, title: "Read tests/setup.ts", status: .completed)),
            .toolCall(ToolCall(toolCallId: "\(turn)-run", kind: .execute, title: words, status: .pending)),
            .permissionRequested(request),
        ]
        let ran: ToolUpdate = refused
            ? ToolUpdate(toolCallId: "\(turn)-run", status: .failed)
            : ToolUpdate(toolCallId: "\(turn)-run", status: .completed, content: [.terminal(output: "12 passed\n", exitCode: 0, truncated: nil)])
        let said = refused
            ? "I left the tests as they are. The form checks the email before it submits."
            : "Done. The form now checks the email before it submits:\n\n```ts\nif (!email.includes(\"@\")) return;\n```\n\nTry it with `a@b`."
        let after: [GhostEvent] = [
            .toolUpdate(ran),
            .messageDelta(messageId: "\(turn)-m2", text: said),
            .messageCompleted(messageId: "\(turn)-m2"),
            .turnEnded(turnId: turn, stopReason: .endTurn, usage: nil, durationMs: 4_000, recovered: false),
        ]
        return (before, request, after)
    }
}
