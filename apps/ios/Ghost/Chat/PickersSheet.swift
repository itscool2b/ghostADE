import GhostClient
import GhostMarks
import GhostWire
import SwiftUI

/// The computer confirms each choice. A handoff follows the chat id the computer returns.
struct PickersSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.style) private var style
    @Environment(\.dismiss) private var dismiss
    let computer: ComputerStore
    let chat: ChatSummary
    let running: Bool
    let switched: (String) -> Void

    @State private var choices: Choices?
    @State private var said: String?
    @State private var failure: String?
    @State private var agent: String?
    @State private var busy = false
    @State private var accounts: ChatAccounts?
    @State private var account: String?
    @State private var accountHint: String?
    @State private var read = 0

    private var switching: Bool { running || chat.status.isWorking || chat.needsAttention }
    private var offersAccounts: Bool {
        ["claude", "claude-code"].contains(chat.agentId) && computer.features.contains("chat_accounts_v1")
    }
    private var changingAgent: Bool { agent != nil && agent != chat.agentId }
    private var changingAccount: Bool { account != nil && account != accounts?.current }
    /// An access level that loosens what the agent may do, waiting for the person's yes.
    @State private var loosening: Choice?
    @State private var faster: Choice?

    var body: some View {
        NavigationStack {
            Form {
                Group {
                    if offersAccounts { accountSection }
                    if let choices {
                        if !choices.models.isEmpty {
                            Picker("Model", selection: binding(choices.model, set: setModel)) {
                                if !choices.models.contains(where: { $0.value == choices.model }) {
                                    Text(choices.model ?? "Default").tag(choices.model ?? "")
                                }
                                ForEach(choices.models) { Text($0.name).tag($0.value) }
                            }
                            .disabled(changingAccount || changingAgent)
                        }
                        if !choices.thinking.isEmpty {
                            Picker("Thinking", selection: binding(choices.thinkingLevel, set: setThinking)) {
                                if !choices.thinking.contains(where: { $0.value == choices.thinkingLevel }) {
                                    Text(choices.thinkingLevel ?? "Default").tag(choices.thinkingLevel ?? "")
                                }
                                ForEach(choices.thinking) { Text($0.name).tag($0.value) }
                            }
                            .disabled(changingAccount || changingAgent)
                        }
                        if computer.features.contains("speed_v1"), let speed = choices.speed, !speed.choices.isEmpty {
                            Picker("Speed", selection: binding(speed.current, set: chooseSpeed)) {
                                ForEach(speed.choices) { Text($0.name).tag($0.value) }
                            }
                            .disabled(changingAccount || changingAgent || speed.unavailable != nil)
                            if let words = speed.unavailable ?? speed.note {
                                Text(words).ghostFont(.meta).foregroundStyle(style.fg3)
                            }
                        }
                        if choices.models.isEmpty, choices.thinking.isEmpty, choices.speed == nil {
                            Text("\(chat.agentName) offers no choice of model here. It may list them once it has started.")
                                .ghostFont(.meta)
                                .foregroundStyle(style.fg3)
                        }
                    } else if failure == nil {
                        HStack {
                            PixelLoader(size: 14, tempo: .thinking)
                            Text("Asking the computer.").foregroundStyle(style.fg3)
                        }
                    }
                    if let access = choices?.access, !access.isEmpty {
                        Section {
                            Picker("Access", selection: Binding(
                                get: { choices?.accessMode ?? "" },
                                set: { value in
                                    guard let choice = access.first(where: { $0.value == value }) else { return }
                                    if Self.rank(value) > Self.rank(choices?.accessMode ?? "ask") {
                                        loosening = choice
                                    } else {
                                        setAccess(choice)
                                    }
                                })) {
                                ForEach(access) { Text($0.name).tag($0.value) }
                            }
                        } footer: {
                            Text("What the agent may do without asking you first. Loosening it asks before it applies.")
                        }
                    }
                    Section {
                        ForEach((computer.overview?.agents ?? []).filter { $0.available || $0.id == chat.agentId }) { option in
                            Button {
                                agent = option.id
                                account = nil
                                said = nil
                            } label: {
                                HStack(spacing: 10) {
                                    AgentMark(agent: option.id, size: 24)
                                    Text(option.name + (option.id == chat.agentId ? " (now)" : ""))
                                        .foregroundStyle(style.fg1)
                                    Spacer()
                                    if (agent ?? chat.agentId) == option.id {
                                        Image(systemName: "checkmark").foregroundStyle(style.fg1)
                                    }
                                }
                            }
                        }
                    } header: {
                        Text("Agent")
                    } footer: {
                        if let agent, agent != chat.agentId {
                            let name = computer.agentName(agent)
                            Text(
                                switching
                                    ? "\(chat.agentName) is still working. Wait for this turn to finish."
                                    : "Continue with \(name). It receives context from this chat. Your earlier messages stay available.")
                        }
                    }
                    if let agent, agent != chat.agentId {
                        Button {
                            Task { await switchAgent(agent) }
                        } label: {
                            HStack {
                                Text(busy ? "Switching" : "Switch to \(computer.agentName(agent))")
                                if busy { Spacer(); ProgressView() }
                            }
                        }
                        .tint(style.accent)
                        .disabled(switching)
                    }
                    if let said {
                        Text(said).ghostFont(.meta).foregroundStyle(style.fg3)
                    }
                    if let failure {
                        Text(failure).ghostFont(.meta).foregroundStyle(style.red)
                        Button("Refresh choices") { Task { await load() } }.tint(style.accent)
                    }
                }
                .listRowBackground(style.row)
                .listRowSeparatorTint(style.line)
            }
            .disabled(busy || computer.phase != .ready)
            .interactiveDismissDisabled(busy)
            .ghostFont(.ui(16))
            .scrollContentBackground(.hidden)
            .background(style.pane.ignoresSafeArea())
            .navigationTitle("Model and agent")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }.disabled(busy)
                }
            }
            .task(id: computer.phase) {
                if computer.phase == .ready { await load() }
                else { read += 1; accounts = nil; account = nil; choices = nil; busy = false }
            }
            .sensoryFeedback(.selection, trigger: said)
            .confirmationDialog(
                "Use \(faster?.name ?? "Fast") speed?",
                isPresented: Binding(get: { faster != nil }, set: { if !$0 { faster = nil } }),
                titleVisibility: .visible
            ) {
                if let choice = faster {
                    Button("Use \(choice.name)") { setSpeed(choice.value) }
                }
            } message: {
                Text(choices?.speed?.note ?? "This may cost more or use more of your plan.")
            }
            .confirmationDialog(
                loosening.map { Self.question($0.value, agent: chat.agentName) } ?? "",
                isPresented: Binding(get: { loosening != nil }, set: { if !$0 { loosening = nil } }),
                titleVisibility: .visible
            ) {
                if let choice = loosening {
                    Button(choice.name) {
                        Task {
                            if model.settings.faceIdToApprove, !(await Authenticator.confirm("Loosen what the agent may do")) {
                                return
                            }
                            setAccess(choice)
                        }
                    }
                }
            } message: {
                Text(loosening?.value == "full_auto"
                    ? "It can then run any command and change any file in this chat without asking."
                    : "It can then edit files in this chat without asking. Commands still ask.")
            }
        }
    }

    private func binding(_ value: String?, set: @escaping (String) -> Void) -> Binding<String> {
        Binding(get: { value ?? "" }, set: { if !$0.isEmpty { set($0) } })
    }

    @ViewBuilder private var accountSection: some View {
        if let accounts, accounts.accounts.count > 1 {
            Section {
                Picker("Account", selection: Binding(
                    get: { account ?? accounts.current },
                    set: { account = $0; said = nil }
                )) {
                    if !accounts.accounts.contains(where: { $0.value == accounts.current }) {
                        Text("Removed account").tag(accounts.current)
                    }
                    ForEach(accounts.accounts) { choice in
                        Text(choice.name + (choice.value == accounts.current ? " (now)" : "")).tag(choice.value)
                    }
                }
                .disabled(changingAgent)
                if let account, changingAccount {
                    Button("Switch account") {
                        change(.switchAccount(chat.id, accountId: account), kind: .account, to: account)
                    }
                    .tint(style.accent)
                    .disabled(switching)
                }
            } footer: {
                if changingAccount {
                    Text(switching
                        ? "Wait for the current turn to finish."
                        : "This chat will use the selected account. Claude may restart and continue work held by a usage limit.")
                }
            }
        } else if !busy {
            DisclosureGroup("Saved Claude accounts") {
                Text(accountHint ?? "Add another Claude account in Settings on the computer.")
                    .ghostFont(.meta).foregroundStyle(style.fg3)
                Button("Check again") { Task { await load() } }.tint(style.accent)
            }
        }
    }

    private func load() async {
        guard !busy, computer.phase == .ready else { return }
        busy = true
        failure = nil
        said = nil
        read += 1
        let ticket = read
        await refresh(ticket)
        if read == ticket { busy = false }
    }

    private func refresh(_ ticket: Int) async {
        do {
            let current = try await computer.connection.send(.options(chat.id), as: Choices.self)
            guard ticket == read else { return }
            choices = current
        } catch {
            guard ticket == read else { return }
            choices = nil
            failure = (error as? LocalizedError)?.errorDescription ?? "The computer did not answer."
        }
        guard offersAccounts else { accounts = nil; return }
        account = nil
        accountHint = nil
        do {
            let saved = try await computer.connection.send(.chatAccounts(chat.id), as: ChatAccounts.self)
            if ticket == read { accounts = saved }
        } catch {
            guard ticket == read else { return }
            accounts = nil
            accountHint = (error as? LocalizedError)?.errorDescription ?? "Saved accounts are unavailable."
        }
    }

    /// How much an access level lets an agent do without asking: more is looser.
    static func rank(_ access: String) -> Int {
        switch access {
        case "full_auto": 2
        case "auto_edit": 1
        default: 0
        }
    }

    static func question(_ access: String, agent: String) -> String {
        access == "full_auto"
            ? "Give \(agent) full access?" : "Let \(agent) edit files without asking?"
    }

    private enum Setting: String {
        case model = "Model"
        case thinking = "Thinking"
        case speed = "Speed"
        case access = "Access"
        case account = "Account"
    }

    private func change(_ op: RemoteOp, kind: Setting, to value: String) {
        guard !busy, computer.phase == .ready, kind != .account || !switching else { return }
        busy = true
        failure = nil
        said = nil
        read += 1
        let ticket = read
        Task {
            var refused: String?
            do {
                try await computer.connection.perform(op, timeout: kind == .account ? .slow : .act)
            } catch {
                refused = (error as? LocalizedError)?.errorDescription ?? "The computer refused the change."
            }
            guard ticket == read else { return }
            await refresh(ticket)
            guard ticket == read else { return }
            busy = false
            if let refused { failure = refused; return }
            let current: String?
            let options: [Choice]?
            switch kind {
            case .model: (current, options) = (choices?.model, choices?.models)
            case .speed: (current, options) = (choices?.speed?.current, choices?.speed?.choices)
            case .thinking: (current, options) = (choices?.thinkingLevel, choices?.thinking)
            case .access: (current, options) = (choices?.accessMode, choices?.access)
            case .account: (current, options) = (accounts?.current, accounts?.accounts)
            }
            guard value == current else {
                failure = failure ?? "The computer didn’t confirm this change. Refresh choices to check."
                return
            }
            let name = options?.first { $0.value == value }?.name ?? value
            said = "\(kind.rawValue) set to \(name)."
        }
    }

    private func setAccess(_ choice: Choice) {
        change(.setAccess(chat.id, access: choice.value), kind: .access, to: choice.value)
    }

    private func setModel(_ value: String) {
        change(.setModel(chat.id, model: value), kind: .model, to: value)
    }

    private func chooseSpeed(_ value: String) {
        guard let speed = choices?.speed, value != speed.current else { return }
        if speed.faster.contains(value) {
            faster = speed.choices.first { $0.value == value }
        } else {
            setSpeed(value)
        }
    }

    private func setSpeed(_ value: String) {
        change(.setSpeed(chat.id, speed: value), kind: .speed, to: value)
    }

    private func setThinking(_ value: String) {
        change(.setThinking(chat.id, level: value), kind: .thinking, to: value)
    }

    private func switchAgent(_ agentId: String) async {
        guard !busy, !switching, computer.phase == .ready else { return }
        busy = true
        said = nil
        failure = nil
        read += 1
        let ticket = read
        defer { if read == ticket { busy = false } }
        do {
            let next = try await computer.connection.send(.switchAgent(chat.id, agentId: agentId), as: Switched.self, timeout: .slow)
            await computer.refresh()
            guard read == ticket else { return }
            dismiss()
            switched(next.chatId)
        } catch {
            guard read == ticket else { return }
            agent = nil
            await refresh(ticket)
            if read == ticket {
                failure = (error as? LocalizedError)?.errorDescription ?? "The agent did not take the chat."
            }
        }
    }
}
