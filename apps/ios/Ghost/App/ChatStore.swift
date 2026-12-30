import Foundation
import Observation
import GhostClient
import GhostTranscript
import GhostWire

/// Drafts live in memory on one paired computer, keyed by chat. A changed draft
/// gets a new id. A manual retry of an unchanged draft retains the previous one.
@Observable
final class ChatDraft {
    var text = "" { didSet { if text != oldValue { id = UUID(); problem = nil; sent?.change(to: text) } } }
    var photos: [PickedPhoto] = [] { didSet { if photos != oldValue { id = UUID(); problem = nil } } }
    var problem: String?
    var sending = false
    /// The message on its way, which stays in the box until the computer has it.
    @ObservationIgnored var sent: SentWords?
    private(set) var id = UUID()
    /// What was filled in for each form that still waits.
    @ObservationIgnored private var forms: [String: FilledIn] = [:]

    func form(_ request: String, _ fields: [UiField]) -> FilledIn {
        if let form = forms[request], form.fields == fields { return form }
        let form = FilledIn(fields)
        forms[request] = form
        return form
    }

    fileprivate func settled(_ event: GhostEvent) {
        if case .uiResolved(let request, _, _) = event { forms[request] = nil }
    }
}

/// One open chat: its history and live events folded by the desktop's own reducer, what the person
/// sent that the computer has not shown yet, and the chat's actions (`client.ts` open, frame,
/// loadEarlier).
@Observable
final class ChatStore {
    let chatId: String
    let computer: ComputerStore
    let draft: ChatDraft

    enum Load: Equatable {
        case opening
        case open
        case failed(String)
    }

    private(set) var load: Load = .opening
    private(set) var snapshot: ChatSnapshot?
    private(set) var transcript = Transcript.empty(cut: nil) {
        didSet { segments = cache.render(transcript, live: live) }
    }
    /// The transcript as the chat draws it; unchanged turns keep their rendering.
    private(set) var segments: [RenderedSegment] = []
    private var cache = RenderCache()
    private(set) var hasMore = false
    private(set) var loadingEarlier = false
    /// Messages sent from here and not yet in the transcript: "Sending", then maybe "Queued".
    private(set) var sending: [Sending] = []
    private(set) var stopping = false
    var queued: [QueuedPrompt] { snapshot?.queue ?? [] }
    var awaitingTurn: [Sending] {
        sending.filter { entry in !queued.contains(where: { $0.promptId == entry.promptId }) }
    }
    private var answering = Set<String>()
    /// A failure of something the person did here, said plainly.
    var problem: String?
    /// When the turn that runs now started, for the working line's clock.
    private(set) var turnStartedAt: Date?

    struct Sending: Identifiable, Equatable {
        let id = UUID()
        let text: String
        let earlierTurns: Set<String>
        var photos: [PickedPhoto] = []
        var promptId: String?
        var queued = false
    }
    /// Photos this phone sent, by the message they went with: the transcript carries words only.
    private(set) var sentPhotos: [String: [PickedPhoto]] = [:]

    /// Every entry, oldest first: an earlier page rebuilds the transcript from them.
    private var entries: [Entry] = []
    private var cut: String?
    private var expected: Int64 = 0
    /// Live frames that came while the history was on its way.
    private var early: [EventBatch] = []
    private var generation = 0
    private(set) var opening = false
    private var gone = false
    private var pendingFold: [Entry] = []
    private var folding: Task<Void, Never>?

    init(chatId: String, computer: ComputerStore) {
        self.chatId = chatId
        self.computer = computer
        draft = computer.draft(for: chatId)
    }

    var summary: ChatSummary? { computer.summary(chatId)?.chat ?? snapshot?.chat }

    /// The chat's agent has a process: steps still running are live, not stopped.
    var live: Bool { hasProcess(snapshot?.chat.status ?? summary?.status ?? .stopped) }

    /// A turn runs now.
    var running: Bool {
        let status = summary?.status ?? snapshot?.chat.status ?? .stopped
        return status == .running || status == .starting || status == .cancelling
    }

    /// Background tasks the strip over the message box lists: running ones, and those that ended in
    /// the newest turn (`stripTasks`).
    var stripTasks: [TaskItem] {
        GhostTranscript.stripTasks(
            transcript.tasks, turnKey: newestTurnKey(transcript.segments), live: live, liveTasks: liveTasks)
    }

    /// The background tasks the computer says run now.
    var liveTasks: Set<String> {
        Set((snapshot?.tasks ?? []).filter { $0.status == .running }.map(\.taskId))
    }

    /// Something in the chat waits on the person.
    var waiting: Bool { summary?.needsAttention ?? snapshot?.chat.needsAttention ?? false }

    var ready: Bool { !gone && !opening && load == .open && computer.phase == .ready }

    /// The same live step shown in the transcript. Never invent an action from elapsed time.
    var activity: String {
        guard let last = segments.last, last.end == nil else { return "Working" }
        for item in last.items.reversed() {
            switch item.content {
            case .thought(_, true): return "Thinking"
            case .tool(let tool, let state) where state == .pending || state == .inProgress:
                let phrase = toolPhrase(tool.title, kind: tool.toolKind, display: state)
                let label = [phrase.verb, phrase.object].compactMap { $0 }.joined(separator: " ")
                return label.isEmpty ? "Using a tool" : label
            default: continue
            }
        }
        return "Working"
    }

    // MARK: Opening

    func open() async {
        guard !gone else { return }
        generation += 1
        let ticket = generation
        opening = true
        defer { if generation == ticket { opening = false } }
        do {
            let attach = try await computer.connection.send(.open(chatId), as: ChatAttach.self)
            guard !gone, generation == ticket else { return }
            // Replaying queued frames while still opening would just enqueue them again.
            opening = false
            attached(attach)
        } catch let failure as RemoteFailure where failure.code == "superseded" {
            return
        } catch {
            // The session may be coming up: it opens again once it is.
            if !gone, generation == ticket, computer.phase == .ready {
                load = .failed((error as? LocalizedError)?.errorDescription ?? "The chat did not open.")
            }
        }
    }

    func reopen() async {
        early.removeAll()
        await open()
    }

    /// A new session started: the chat that was open opens again.
    func sessionRestarted() async {
        await reopen()
    }

    func disconnected() {
        generation += 1
        opening = true
        early.removeAll()
        folding?.cancel()
        folding = nil
        pendingFold.removeAll()
    }

    func dropped() {
        gone = true
        generation += 1
        folding?.cancel()
    }

    private func attached(_ attach: ChatAttach) {
        folding?.cancel()
        folding = nil
        pendingFold.removeAll()
        snapshot = attach.snapshot
        // The open turn's start, from when its first event was stored.
        if let open = attach.history.items.last(where: {
            if case .turnStarted = $0.event { true } else { false }
        }), !attach.history.items.contains(where: { item in
            if case .turnEnded(let turn, _, _, _, _) = item.event { turn == open.turnId } else { false }
        }) {
            turnStartedAt = Date(timeIntervalSince1970: Double(open.at) / 1000)
        } else {
            turnStartedAt = nil
        }
        cut = attach.history.cutTurnId
        hasMore = attach.history.hasMore
        entries = compactToolUpdates(attach.history.items.map(Entry.init))
        expected = attach.nextSeq
        transcript = Transcript.empty(cut: cut).applying(entries).withTasks(attach.snapshot.tasks ?? [])
        load = .open
        for item in attach.history.items { draft.settled(item.event) }
        settleSending()
        let waiting = early
        early.removeAll()
        for batch in waiting { received(batch) }
    }

    // MARK: Live events

    func received(_ batch: EventBatch) {
        guard batch.chatId == chatId, !gone else { return }
        if opening || load == .opening {
            early.append(batch)
            return
        }
        // Events were missed: open the chat again rather than show a hole.
        if batch.seqStart > expected {
            opening = true
            Task { await reopen() }
            return
        }
        var fresh: [Entry] = []
        for (offset, event) in batch.events.enumerated() {
            let seq = batch.seqStart + Int64(offset)
            guard seq >= expected else { continue }
            if case .sessionUpdated(let info) = event {
                snapshot?.session = info
                snapshot?.chat.status = info.status
            }
            if case .turnStarted = event { turnStartedAt = .now }
            draft.settled(event)
            snapshot?.updateQueue(event, at: Int64(Date().timeIntervalSince1970 * 1000))
            if case .promptLifecycle(let prompt, let state, _, _) = event,
                state == .cancelled || state == .failed {
                sending.removeAll { $0.promptId == prompt }
            }
            fresh.append(.event(seq: seq, turnId: nil, event: event))
        }
        guard !fresh.isEmpty else { return }
        expected = batch.seqStart + Int64(batch.events.count)
        entries.append(contentsOf: fresh)
        pendingFold.append(contentsOf: fresh)
        scheduleFold()
    }

    /// Folds what arrived at most once a frame, so a fast agent does not redraw on every word.
    private func scheduleFold() {
        guard folding == nil else { return }
        folding = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(16))
            guard let self, !Task.isCancelled else { return }
            let batch = pendingFold
            pendingFold.removeAll()
            folding = nil
            transcript = transcript.applying(batch)
            settleSending()
        }
    }

    func statusChanged(_ update: ChatStatusUpdate) {
        guard update.chatId == chatId, update.updatedAt >= (snapshot?.chat.updatedAt ?? 0) else { return }
        snapshot?.chat.updatedAt = update.updatedAt
        snapshot?.chat.status = update.status
        snapshot?.chat.goesOnAt = update.goesOnAt
        snapshot?.chat.needsAttention = update.needsAttention
        if let title = update.title { snapshot?.chat.title = title }
    }

    // MARK: Earlier history

    func loadEarlier() async {
        let ticket = generation
        guard ready, hasMore, !loadingEarlier, let first = entries.first else { return }
        loadingEarlier = true
        defer { loadingEarlier = false }
        do {
            let page = try await computer.connection.send(.history(chatId, before: first.seq), as: HistoryPage.self)
            guard ready, ticket == generation else { return }
            folding?.cancel()
            folding = nil
            pendingFold.removeAll()
            let older = page.items.map(Entry.init)
            entries = compactToolUpdates(older + entries)
            cut = page.cutTurnId
            hasMore = page.hasMore
            transcript = Transcript.empty(cut: cut).applying(entries).withTasks(snapshot?.tasks ?? [])
            settleSending()
        } catch {
            problem = (error as? LocalizedError)?.errorDescription
        }
    }

    // MARK: Turn controls

    private(set) var checks: [PhoneCheck] = []
    private(set) var supportsSteering = false
    private(set) var changingLimit = false
    private var checksRead = 0

    var activeTurn: String? {
        guard supportsSteering, ready, computer.offersPhoneWork, summary?.status == .running,
              !waiting, !stopping, let last = segments.last, last.end == nil else { return nil }
        return last.turnId
    }

    func readChecks() async {
        guard ready, computer.offersPhoneWork else { return }
        checksRead += 1
        let revision = checksRead
        do {
            let result = try await computer.connection.send(.checks(chatId), as: PhoneChecks.self)
            guard revision == checksRead, !Task.isCancelled, ready else { return }
            supportsSteering = result.steer
            checks = result.checks
        } catch {
            if revision == checksRead { supportsSteering = false }
        }
    }

    func followChecks() async {
        guard ready, computer.offersPhoneWork else { return }
        await readChecks()
        guard !running, segments.last?.end != nil else { return }
        // Automatic checks can start briefly after the turn ends. Stop asking when settled.
        for delay in [2, 5] {
            try? await Task.sleep(for: .seconds(delay))
            guard !Task.isCancelled, ready else { return }
            await readChecks()
        }
        while ready, checks.contains(where: { $0.state == "running" || $0.state == "waiting" }) {
            try? await Task.sleep(for: .seconds(6))
            guard !Task.isCancelled else { return }
            await readChecks()
        }
    }

    func answerLimit(_ at: Int64, now: Bool) async {
        guard ready, !changingLimit, computer.offersPhoneWork, summary?.goesOnAt == at else { return }
        changingLimit = true
        defer { changingLimit = false }
        do {
            try await computer.connection.perform(.limit(chatId, at: at, now: now), timeout: .act)
        } catch {
            problem = (error as? LocalizedError)?.errorDescription ?? "The computer did not confirm the change."
        }
        await computer.refresh()
    }

    /// A separate action from Queue. Its turn id can never silently follow a later turn.
    func steer(_ turn: String) async -> Bool {
        guard turn == activeTurn, !draft.sending, draft.photos.isEmpty else { return false }
        let written = draft.text
        let words = written.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return false }
        draft.sent = SentWords(written)
        draft.sending = true
        draft.problem = nil
        defer {
            draft.sending = false
            draft.sent = nil
        }
        do {
            let ack = try await computer.connection.send(
                .steer(chatId, turn: turn, text: words), as: PhoneSteering.self, timeout: .act)
            guard ack.state == .accepted || ack.state == .pending else {
                draft.problem = ack.detail ?? "Check the chat before trying again."
                return false
            }
            if let sent = draft.sent { draft.text = sent.remains(of: draft.text) }
            return true
        } catch {
            draft.problem = (error as? LocalizedError)?.errorDescription ?? "Delivery wasn’t confirmed. Check the chat before trying again."
            return false
        }
    }

    // MARK: Acting

    /// Keep text and photos in the draft until the computer takes the message.
    func send() async -> Bool {
        guard ready, !draft.sending else { return false }
        let written = draft.text
        let text = written.trimmingCharacters(in: .whitespacesAndNewlines)
        let photos = draft.photos
        guard !text.isEmpty || !photos.isEmpty else { return false }
        if let tooMany = PickedPhoto.overBudget(photos) {
            draft.problem = tooMany
            return false
        }
        let id = draft.id
        let entry = Sending(text: text, earlierTurns: Set(transcript.segments.compactMap(\.turnId)), photos: photos)
        let messageId = computer.features.contains("message_ids_v1") ? id : nil
        draft.sending = true
        draft.sent = SentWords(written)
        draft.problem = nil
        defer {
            draft.sending = false
            draft.sent = nil
        }
        var ids: [String] = []
        defer { computer.releaseUploads(ids) }
        do {
            ids = photos.isEmpty ? [] : try await computer.upload(photos)
            let op = RemoteOp.send(chatId, text: text, attachments: ids).identified(by: messageId)
            let ack = try await computer.connection.send(op, as: PromptAck.self, timeout: .act)
            // What came into the box while it went is the next message.
            if let sent = draft.sent { draft.text = sent.remains(of: draft.text) }
            draft.photos.removeAll(where: photos.contains)
            var accepted = entry
            accepted.promptId = ack.promptId
            accepted.queued = ack.queued
            sending.append(accepted)
            settleSending()
            problem = nil
            return true
        } catch {
            draft.problem = (error as? LocalizedError)?.errorDescription ?? "Delivery wasn’t confirmed. Check the chat before trying again."
            return false
        }
    }

    func stop() async {
        guard ready, running, !stopping, summary?.status != .cancelling else { return }
        stopping = true
        defer { stopping = false }
        do {
            try await computer.stopTurn(chatId)
        } catch {
            problem = (error as? LocalizedError)?.errorDescription
        }
    }

    func permission(_ request: String, option: String?) async {
        guard ready, answering.insert(request).inserted else { return }
        defer { answering.remove(request) }
        do {
            try await computer.allow(chatId, request: request, option: option)
        } catch {
            problem = (error as? LocalizedError)?.errorDescription
        }
    }

    /// Says whether the answer went, or is on its way already. Why it did not is the chat's `problem`.
    @discardableResult
    func answer(_ request: String, _ answer: UiAnswer?) async -> Bool {
        guard ready, answering.insert(request).inserted else { return true }
        defer { answering.remove(request) }
        problem = nil
        do {
            try await computer.connection.perform(.answer(chatId, request: request, answer: answer), timeout: .act)
            return true
        } catch {
            problem = (error as? LocalizedError)?.errorDescription
            return false
        }
    }

    /// Serialize preview reads so a history full of images leaves room for interactive requests.
    private var reading: Task<Void, Never>?
    func photo<T: Decodable & Sendable>(_ op: RemoteOp, as type: T.Type) async throws -> T {
        let previous = reading
        let ticket = generation
        let work = Task {
            await previous?.value
            try Task.checkCancellation()
            guard ready, generation == ticket else { throw RemoteFailure.sessionRestarted }
            return try await computer.connection.send(op, as: type)
        }
        reading = Task { _ = try? await work.value }
        return try await withTaskCancellationHandler {
            try await work.value
        } onCancel: { work.cancel() }
    }

    private var seenLegacy = Set<String>()

    /// A prompt id also identifies messages with the same words and photo-only messages.
    private func settleSending() {
        guard !sending.isEmpty else { return }
        var settled = Set<UUID>()
        for entry in sending {
            guard let prompt = entry.promptId else { continue }
            // Older hosts may omit the prompt id. Match only a new, unclaimed turn,
            // never a historical message containing the same words.
            let turn = transcript.segments.first { $0.promptId == prompt }
                ?? transcript.segments.first { candidate in
                    guard candidate.promptId == nil, let id = candidate.turnId, !entry.earlierTurns.contains(id),
                          !seenLegacy.contains(id) else { return false }
                    return candidate.itemKeys.contains { key in
                        guard case .user(let item) = transcript.items[key] else { return false }
                        return item.text == entry.text || (!entry.photos.isEmpty && item.text.hasPrefix(entry.text))
                    }
                }
            guard let turn else { continue }
            if !entry.photos.isEmpty {
                guard let key = turn.itemKeys.first(where: { $0.hasPrefix("user:") }) else { continue }
                sentPhotos[key] = entry.photos
            }
            if turn.promptId == nil, let id = turn.turnId { seenLegacy.insert(id) }
            settled.insert(entry.id)
        }
        sending.removeAll { settled.contains($0.id) }
    }
}

extension Entry {
    init(_ item: HistoryItem) {
        self = .event(seq: item.seq, turnId: item.turnId, event: item.event)
    }
}
