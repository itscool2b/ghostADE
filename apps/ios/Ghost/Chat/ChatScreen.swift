import Accessibility
import GhostMarks
import GhostTranscript
import GhostWire
import SwiftUI

/// One chat, live: its turns on the chat's layer, the glass message box on the keyboard, and the
/// chat's controls in the glass bar above.
struct ChatScreen: View {
    @Environment(AppModel.self) private var model
    @Environment(\.style) private var style
    let route: ChatRoute
    let zoom: Namespace.ID
    @State private var handedOff: String?

    private var active: ChatRoute { ChatRoute(hostId: route.hostId, chatId: handedOff ?? route.chatId) }

    var body: some View {
        Group {
            if let computer = model.computers.first(where: { $0.hostId == route.hostId }) {
                ChatContent(computer: computer, chatId: active.chatId) { next in
                    handedOff = next
                    model.visibleChat = ChatRoute(hostId: route.hostId, chatId: next)
                }
                .id(active)
                .id(computer.record?.deviceId)
            } else {
                EmptyState(drawing: .devices, title: "This computer is gone", line: "It is no longer paired with this iPhone.")
                    .frame(maxHeight: .infinity)
                    .background(style.window.ignoresSafeArea())
            }
        }
        .navigationTransition(.zoom(sourceID: route.chatId, in: zoom))
        .toolbarVisibility(.hidden, for: .tabBar)
        .onAppear { model.visibleChat = active }
        .onDisappear { if model.visibleChat == active { model.visibleChat = nil } }
    }
}

private struct ChatContent: View {
    @Environment(\.style) private var style
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let computer: ComputerStore
    let chatId: String
    let handedOff: (String) -> Void
    @State private var chat: ChatStore?
    @State private var pickers = false
    @State private var picking = false
    @State private var shooting = false
    @State private var list = ChatList()
    @State private var workingSince = Date()
    @State private var sentCount = 0
    /// The message on its way takes long enough to say so. Said of every one, the line above the box came
    /// and went at once, and the whole chat moved up and down with it.
    @State private var takesLong = false
    @State private var facts: ChatFacts?
    @State private var showingChanges: ChangeScope?
    @State private var showingScreen = false
    @State private var renaming = false
    @State private var newTitle = ""
    @State private var archiving = false
    @Environment(\.dismiss) private var dismiss

    private func composer(_ chat: ChatStore) -> some View {
        @Bindable var draft = chat.draft
        return VStack(spacing: 8) {
            if computer.offersPhoneWork {
                ChatControls(chat: chat)
            }
            let tasks = chat.stripTasks
            if !tasks.isEmpty {
                TaskStrip(tasks: tasks, live: chat.live, liveTasks: chat.liveTasks)
            }
            if draft.sending, takesLong {
                Text(draft.photos.isEmpty ? "Sending…" : "Sending photos…")
                    .ghostFont(.meta).foregroundStyle(style.fg3)
            } else if let failure = draft.problem {
                Text(failure).ghostFont(.meta).foregroundStyle(style.red).padding(.horizontal, 16)
            }
            Composer(
                text: $draft.text, photos: $draft.photos, picking: $picking, shooting: $shooting,
                running: chat.running, waiting: chat.waiting,
                enabled: chat.ready, sending: draft.sending, offersPhotos: computer.offersPhotos,
                chip: computer.offersPickers ? chip(chat) : nil,
                onSend: {
                    guard !draft.sending else { return }
                    Task {
                        if await chat.send() {
                            sentCount += 1
                            list.toEnd()
                        }
                    }
                },
                onStop: { Task { await chat.stop() } },
                onChip: { pickers = true })
                .padding(.horizontal, 12)
                .padding(.bottom, 6)
        }
        .photoSources($draft.photos, picking: $picking, shooting: $shooting)
        .task(id: "\(chat.ready)-\(chat.running)-\(ended)-\(chat.segments.last?.turnId ?? "")") {
            await chat.followChecks()
        }
        .task(id: draft.sending) {
            takesLong = false
            guard draft.sending else { return }
            try? await Task.sleep(for: .milliseconds(600))
            takesLong = !Task.isCancelled
        }
    }

    /// What stands over the chat's end: the message box, or the way through a card while it is filled in.
    @ViewBuilder private var foot: some View {
        if let chat {
            ZStack(alignment: .bottom) {
                if let writing = list.writing {
                    WritingBar(writing: writing).transition(.opacity)
                } else {
                    composer(chat).transition(.opacity)
                }
            }
            .animation(reduceMotion ? nil : .smooth(duration: 0.25), value: list.writing == nil)
        }
    }

    private var summary: ChatSummary? { computer.summary(chatId)?.chat ?? chat?.snapshot?.chat }

    private var content: some View {
        ZStack(alignment: .bottom) {
            style.pane.ignoresSafeArea()
            if let chat {
                transcript(chat)
            }
        }
        .safeAreaBar(edge: .top) {
            // What the chat stands on stays in view while its turns scroll under it.
            if let facts, facts.worktree || facts.pullRequest != nil {
                BranchStrip(facts: facts) { showingChanges = facts.worktree ? .branch : .turn }
                    .padding(.horizontal, 16)
                    .padding(.bottom, 6)
                    // Keep scrolled code from showing through multi-line status at larger text sizes.
                    .background(style.pane.ignoresSafeArea(edges: .top))
            }
        }
        .safeAreaBar(edge: .bottom) { foot }
        .navigationTitle(summary?.title ?? "Untitled chat")
        .navigationSubtitle(subtitle(summary))
        .toolbarTitleMenu {
            if computer.offersControl {
                Button("Rename", systemImage: "pencil") {
                    newTitle = summary?.title ?? ""
                    renaming = true
                }
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if computer.offersReview {
                ToolbarItem(placement: .topBarTrailing) {
                    // What the last turn changed, counted from the transcript itself.
                    let files = chat?.segments.last(where: { $0.turnId != nil }).map(changedFiles)?.count ?? 0
                    Button {
                        showingChanges = (facts?.worktree ?? false) ? .branch : .turn
                    } label: {
                        Image(systemName: "plus.forwardslash.minus")
                    }
                    .badge(files)
                    .accessibilityLabel(files == 0 ? "Changes" : "Changes, \(files) file\(files == 1 ? "" : "s")")
                }
            }
            ToolbarItem(placement: .topBarTrailing) {
                Menu {
                    if computer.offersPickers {
                        Button("Model and agent", systemImage: "slider.horizontal.3") { pickers = true }
                    }
                    if computer.offersReview {
                        Button("Changes", systemImage: "plus.forwardslash.minus") { showingChanges = .turn }
                    }
                    if computer.offersScreens {
                        Button("Screen", systemImage: "rectangle.on.rectangle") { showingScreen = true }
                    }
                    if computer.offersControl {
                        Button("Rename", systemImage: "pencil") {
                            newTitle = summary?.title ?? ""
                            renaming = true
                        }
                        if let status = summary?.status, status == .stopped || status == .failed {
                            Button("Start the agent", systemImage: "play") {
                                Task { try? await computer.connection.perform(.startAgent(chatId), timeout: .slow) }
                            }
                        }
                        Button("Archive", systemImage: "archivebox") { archiving = true }
                    }
                    if let chat, chat.running {
                        Button("Stop the turn", systemImage: "stop.fill", role: .destructive) {
                            Task { await chat.stop() }
                        }
                    }
                } label: {
                    Image(systemName: "ellipsis")
                }
                .accessibilityLabel("More")
            }
        }
    }

    /// The chat and what opens over it. Not a part of `body`: all of it in one is more than Xcode 26.3 can
    /// type check, and so is what `body` follows unless each has its type written down.
    private var opened: some View {
        content
        .sheet(isPresented: $pickers) {
            if let summary {
                PickersSheet(computer: computer, chat: summary, running: chat?.running ?? false) { next in
                    if next == chatId { Task { await chat?.reopen() } }
                    else { handedOff(next) }
                }
                .presentationDetents([.medium, .large])
                .ghostLook(style)
            }
        }
        .sheet(item: $showingChanges) { scope in
            ChangesView(computer: computer, chatId: chatId, scope: scope)
                .presentationDetents([.large])
                .ghostLook(style)
        }
        .sheet(isPresented: $showingScreen) {
            ScreenView(computer: computer, chatId: chatId)
                .presentationDetents([.large])
                .ghostLook(style)
        }
        .alert("Rename the chat", isPresented: $renaming) {
            TextField("Title", text: $newTitle)
            Button("Rename") {
                let title = newTitle.trimmingCharacters(in: .whitespacesAndNewlines)
                guard !title.isEmpty else { return }
                Task {
                    try? await computer.connection.perform(.rename(chatId, title: title))
                    await computer.refresh()
                }
            }
            Button("Cancel", role: .cancel) {}
        }
        .confirmationDialog("Archive this chat?", isPresented: $archiving, titleVisibility: .visible) {
            Button("Archive") {
                Task {
                    try? await computer.connection.perform(.archive(chatId, archived: true))
                    await computer.refresh()
                    dismiss()
                }
            }
        } message: {
            Text("It leaves the lists here and on your computer. Archived chats are in the project's Archived list.")
        }
    }

    private var ended: Bool { chat?.segments.last?.end != nil }
    private var running: Bool { chat?.running ?? false }
    private var waiting: Bool? { chat?.waiting }
    private var problem: String? { chat?.problem }

    /// What the chat stands on: read when it opens, and again when a turn ends.
    private func readFacts() async {
        if computer.offersReview { facts = try? await computer.connection.send(.facts(chatId), as: ChatFacts.self) }
    }

    private func beginsToWait(_ before: Bool?, _ now: Bool?) -> Bool { before == false && now == true }

    private var kept: some View {
        opened
            .task(id: ended) { await readFacts() }
            .onAppear { chat = computer.open(chatId) }
            .onDisappear { if let chat { computer.close(chat) } }
    }

    var body: some View {
        kept
            .onChange(of: running) { if running { workingSince = Date() } }
            .onChange(of: problem) { if let problem { AccessibilityNotification.Announcement(problem).post() } }
            .sensoryFeedback(.success, trigger: sentCount)
            .sensoryFeedback(.warning, trigger: waiting) { beginsToWait($0, $1) }
    }

    @ViewBuilder
    private func earlierMessages(_ chat: ChatStore) -> some View {
        if chat.hasMore {
            Button {
                Task { await chat.loadEarlier() }
            } label: {
                HStack(spacing: 8) {
                    if chat.loadingEarlier { PixelLoader(size: 12, tempo: .thinking) }
                    Text(chat.loadingEarlier ? "Loading" : "Earlier messages")
                }
                .ghostFont(.meta)
                .foregroundStyle(style.fg3)
                .frame(maxWidth: .infinity)
                .fingerRoom()
            }
            .buttonStyle(.plain)
            .onAppear { Task { await chat.loadEarlier() } }
        }
    }

    @ViewBuilder
    private func history(_ chat: ChatStore) -> some View {
        switch chat.load {
        case .opening:
            HStack(spacing: 10) {
                PixelLoader(size: 14, tempo: .thinking)
                Text(computer.phase == .ready ? "Opening the chat." : "Waiting for \(computer.hostName).")
                    .ghostFont(.meta)
                    .foregroundStyle(style.fg3)
            }
            .frame(maxWidth: .infinity)
            .padding(.top, 40)
        case .failed(let reason):
            Text(reason).ghostFont(.meta).foregroundStyle(style.red)
            remedy("Open again") { Task { await chat.reopen() } }
                .disabled(chat.opening || computer.phase != .ready)
        case .open:
            if chat.segments.isEmpty, chat.sending.isEmpty, chat.queued.isEmpty {
                EmptyState(drawing: .chat, title: "Nothing here yet", line: "Send a message.")
            }
            ForEach(chat.segments) { segment in
                TurnView(segment: segment, chat: chat)
                    .id(segment.key)
            }
        }
    }

    @ViewBuilder
    private func pendingMessages(_ chat: ChatStore) -> some View {
        ForEach(chat.queued) { prompt in
            let pending = chat.sending.first { $0.promptId == prompt.id }
            UserBubble(text: pending?.text ?? prompt.preview, photos: pending?.photos ?? [],
                       pending: prompt.held ? "Held on the computer" : "Queued")
        }
        ForEach(chat.awaitingTurn) { sending in
            UserBubble(
                text: sending.text, photos: sending.photos,
                pending: sending.queued ? "Queued until this turn ends" : "Sending")
        }
    }

    /// What can be done about what stands over it, no larger than that.
    private func remedy(_ words: String, _ act: @escaping () -> Void) -> some View {
        Button(action: act) { Text(words).ghostFont(.meta).fingerRoom() }.tint(style.accent)
    }

    @ViewBuilder
    private func connectionStatus(_ chat: ChatStore) -> some View {
        if computer.phase != .ready {
            Text("Waiting for the computer. Your draft will stay here.")
                .ghostFont(.meta).foregroundStyle(style.fg3)
            remedy("Reconnect") { computer.wake() }
        } else if chat.ready, chat.running, !chat.waiting {
            WorkingLine(since: chat.turnStartedAt ?? workingSince, activity: chat.activity)
        }
        if let problem = chat.problem {
            Text(problem).ghostFont(.meta).foregroundStyle(style.red)
            remedy("Refresh chat") { chat.problem = nil; Task { await chat.reopen() } }
                .disabled(!chat.ready)
        }
    }

    private func transcript(_ chat: ChatStore) -> some View {
        ScrollView {
            LazyVStack(alignment: .leading, spacing: 22) {
                earlierMessages(chat)
                history(chat)
                pendingMessages(chat)
                connectionStatus(chat)
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 20)
            .listed(in: list)
        }
        .scrolls(list)
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: chat.segments.last?.revision) { before, _ in
            // Pinned to the newest words while they arrive, unless the person reads elsewhere.
            list.grew(opens: before == nil)
        }
        .onChange(of: chat.checks) { before, _ in
            // Results arrive separately from the turn and do not advance its revision.
            if !list.holds { list.grew(opens: before.isEmpty) }
        }
        .onChange(of: chat.running, initial: true) { list.working = chat.running }
        .overlay(alignment: .bottomTrailing) {
            ZStack {
                if away {
                    Button {
                        list.writing?.done()
                        withAnimation(ChatList.glide) { list.toEnd() }
                    } label: {
                        Label("Latest", systemImage: "arrow.down")
                            .ghostFont(.ui(13, weight: .medium))
                            .padding(.horizontal, 4)
                    }
                    .buttonStyle(.glass)
                    .padding(16)
                    .transition(.scale.combined(with: .opacity))
                }
            }
            // It alone: how the chat's rows go to their end as a message comes is not the pill's to say.
            .animation(reduceMotion ? nil : .snappy, value: away)
        }
    }

    /// Its reader is further up, and not at a card there is something to fill in.
    private var away: Bool { !list.atEnd && !list.asks }

    /// What the pill on the message box says: the model and how hard it thinks, and the agent
    /// until that is known. It is there before the chat is read: a pill that came with the chat
    /// made the box grow over the chat's last line.
    private func chip(_ chat: ChatStore) -> String {
        let session = chat.snapshot?.session
        let parts = [session?.model, session?.effort].compactMap { $0 }.filter { !$0.isEmpty }
        return parts.isEmpty ? (chat.summary?.agentName ?? "Model and agent") : parts.joined(separator: " · ")
    }

    private func subtitle(_ summary: ChatSummary?) -> String {
        guard let summary else { return "" }
        return "\(summary.agentName) · \(StatusWords(summary).words)"
    }
}

extension ChangeScope: @retroactive Identifiable {
    public var id: String { rawValue }
}
