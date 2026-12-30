import GhostMarks
import GhostTranscript
import GhostWire
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

/// One item of a turn, drawn as its kind is drawn on the desktop.
struct ItemView: View {
    @Environment(\.style) private var style
    let item: RenderedItem
    let chat: ChatStore
    let turnId: String?
    /// Its turn is over, or its agent gone.
    let settled: Bool

    var body: some View {
        switch item.content {
        case .user(let user):
            // What Ghost sent (a Software Factory event, the continuation after a usage limit) is
            // one quiet line that opens to what was sent; only the person's words are a bubble.
            switch sentPrompt(user.text, origin: user.origin) {
            case .event(let event):
                // A phone has no tooltip to say whose it is, so the words do, as the queue's.
                SentEventRow(
                    title: event.origin != nil || event.title == "Software Factory" ? event.title : "Software Factory: \(event.title)",
                    sent: event.body, icon: event.origin == nil ? "square.stack.3d.up" : "bolt")
            case .continuation:
                SentEventRow(title: "Carry on after the usage limit", sent: user.text, icon: "arrow.uturn.forward")
            case .person:
                if let sender = user.sender {
                    Text("From \(seen(sender.name))").font(.caption).foregroundStyle(.secondary)
                }
                let delivery = steeringState(user, settled: settled)
                if chat.computer.features.contains("chat_images_v1"), let turnId {
                    let context: PhotoContext = user.steering == nil
                        ? .turn(turnId) : .steering(String(user.key.dropFirst("user:".count)))
                    MessageWithPhotos(chat: chat, user: user, delivery: delivery, context: context).id(context)
                } else {
                    UserBubble(text: user.text, photos: chat.sentPhotos[user.key] ?? [], steering: delivery)
                }
            }
        case .message(let message):
            StoredMessage(text: message.text, chat: chat).equatable(message)
        case .thought(let thought, let thinking):
            ThoughtRow(thought: thought, thinking: thinking)
        case .tool:
            StepsGroup(steps: [item], chat: chat)
        case .permission(let card):
            PermissionCard(card: card, chat: chat)
        case .question(let card):
            QuestionCard(card: card, chat: chat)
        case .notice(let notice):
            Text(notice.message)
                .ghostFont(.meta)
                .foregroundStyle(notice.level == .error ? style.red : notice.level == .warning ? style.amber : style.fg3)
                .frame(maxWidth: .infinity, alignment: .leading)
        case .error(let error):
            ErrorCard(error: error)
        case .gap:
            Text("Part of this turn is still being saved on the computer.")
                .ghostFont(.meta)
                .foregroundStyle(style.fg3)
        }
    }
}

/// The person's own words, on the right: ink on a plain grey.
struct UserBubble: View {
    @Environment(\.style) private var style
    let text: String
    /// The photos it carried, when this phone sent them.
    var photos: [PickedPhoto] = []
    var steering: SteeringState?
    var pending: String?
    var hasPreviews = false

    var body: some View {
        VStack(alignment: .trailing, spacing: 4) {
            if !photos.isEmpty {
                HStack(spacing: 6) {
                    ForEach(photos) { photo in
                        Image(uiImage: photo.image)
                            .resizable()
                            .scaledToFill()
                            .frame(width: photos.count == 1 ? 180 : 88, height: photos.count == 1 ? 180 : 88)
                            .clipShape(.rect(cornerRadius: 14))
                            .accessibilityLabel("Photo")
                    }
                }
                .opacity(pending == nil ? 1 : 0.6)
            }
            if !text.isEmpty {
                Text(text)
                    .ghostFont(.prose)
                    .foregroundStyle(style.onPaper)
                    .textSelection(.enabled)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(style.paper, in: .rect(cornerRadius: 20))
                    .opacity(pending == nil ? 1 : 0.6)
            } else if photos.isEmpty && !hasPreviews {
                // Images sent from the computer: the history carries words only.
                Label("Images", systemImage: "photo")
                    .ghostFont(.meta)
                    .foregroundStyle(style.onPaper)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(style.paper, in: .rect(cornerRadius: 20))
            }
            if let pending {
                Text(pending).ghostFont(.small).foregroundStyle(style.fg3)
            } else if let words = steeringWords(steering) {
                Text(words).ghostFont(.small).foregroundStyle(steering == .rejected ? style.red : style.fg3)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 44)
    }
}

/// A prompt Ghost sent, not the person: its title on one quiet line in the person's lane, as on the
/// desktop and the remote page, opening to what was sent.
struct SentEventRow: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let title: String
    let sent: String
    let icon: String
    @Unfolds private var open

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            Button {
                $open.toggle()
            } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: icon).font(.footnote).foregroundStyle(style.fg3)
                        .accessibilityHidden(true)
                    Text(title).ghostFont(.meta).foregroundStyle(style.fg3)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize ? nil : 1)
                        .multilineTextAlignment(.leading)
                    if !sent.isEmpty { Chevron(open: open) }
                }
                .fingerRoom()
            }
            .buttonStyle(.plain)
            .disabled(sent.isEmpty)
            .accessibilityHint(sent.isEmpty ? "" : open ? "Hides what Ghost sent" : "Shows what Ghost sent")
            if open {
                Text(sent)
                    .ghostFont(.chat)
                    .foregroundStyle(style.fg3)
                    .multilineTextAlignment(.leading)
                    .copyMenu(sent)
                    .transition(.opacity)
            }
        }
        .unfolds($open)
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 44)
    }
}

/// A stored photo reference is useful only to this computer in this chat. The phone
/// never opens a network URL or asks the host for a file path.
struct StoredMessage: View {
    let text: String
    let chat: ChatStore

    var body: some View {
        if chat.computer.features.contains("chat_images_v1") && text.contains("aura-image:") {
            let parsed = StoredMarkdown(text)
            if !parsed.text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                MarkdownView(parsed.text)
            }
            ForEach(Array(parsed.hashes.prefix(8).enumerated()), id: \.offset) { _, hash in
                StoredPhoto(chat: chat, source: .stored(hash)).id(hash)
            }
        } else {
            MarkdownView(text)
        }
    }
}

private struct MessageWithPhotos: View {
    @Environment(\.style) private var style
    let chat: ChatStore
    let user: UserItem
    let delivery: SteeringState?
    let context: PhotoContext
    @State private var media: PhotoCount?
    @State private var failed = false

    var body: some View {
        let count = min(max(media?.count ?? 0, 0), 8)
        VStack(alignment: .trailing, spacing: 6) {
            UserBubble(text: media?.prose(user.text) ?? user.text,
                       photos: count > 0 ? [] : chat.sentPhotos[user.key] ?? [],
                       steering: delivery, hasPreviews: count > 0)
            if count > 0 {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 100))], alignment: .trailing, spacing: 8) {
                    ForEach(0..<count, id: \.self) { index in
                        StoredPhoto(chat: chat, source: .message(context, index))
                    }
                }
                .padding(.leading, 44)
            } else if failed {
                Button("Retry images") { Task { await load() } }.tint(style.accent).disabled(!chat.ready)
            }
        }
        .task(id: chat.ready) { await load() }
    }

    private func load() async {
        guard media == nil, chat.ready else { return }
        failed = false
        do {
            let value = try await chat.photo(.messageImages(chat.chatId, context: context), as: PhotoCount.self)
            if !Task.isCancelled { media = value }
        } catch {
            failed = !Task.isCancelled && chat.ready
        }
    }
}

private struct StoredPhoto: View {
    @Environment(\.style) private var style
    let chat: ChatStore
    let source: PhotoSource
    var full = false
    @State private var image: UIImage?
    @State private var showing = false
    @State private var failed = false

    var body: some View {
        Group {
            if let image {
                if full {
                    Image(uiImage: image).resizable().scaledToFit().accessibilityLabel("Chat image")
                } else {
                    Button { showing = true } label: {
                        Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 180)
                            .clipShape(.rect(cornerRadius: 14))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Open chat image")
                }
            } else if failed {
                Button { Task { await load() } } label: {
                    PillLabel(title: "Retry image", systemImage: "arrow.clockwise")
                }
                .tint(style.accent)
                .disabled(!chat.ready)
            } else {
                ProgressView("Loading image").ghostFont(.meta)
            }
        }
        .task(id: chat.ready) { await load() }
        .sheet(isPresented: $showing) {
            NavigationStack {
                StoredPhoto(chat: chat, source: source, full: true)
                    .navigationTitle("Chat image")
                    .navigationBarTitleDisplayMode(.inline)
                    .toolbar {
                        ToolbarItem(placement: .confirmationAction) {
                            Button("Done", systemImage: "checkmark") { showing = false }
                        }
                    }
            }
            .ghostLook(style)
        }
    }

    private func load() async {
        guard image == nil, chat.ready else { return }
        failed = false
        do {
            let picture = try await chat.photo(.image(chat.chatId, source: source, full: full), as: ChatPhoto.self)
            guard !Task.isCancelled else { return }
            let type = picture.mime == "image/png" ? UTType.png : UTType.jpeg
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceThumbnailMaxPixelSize: full ? 2048 : 400,
            ]
            guard let bytes = picture.bytes, let input = CGImageSourceCreateWithData(bytes as CFData, nil),
                  let format = CGImageSourceGetType(input), format as String == type.identifier,
                  let decoded = CGImageSourceCreateThumbnailAtIndex(input, 0, options as CFDictionary)
            else { failed = true; return }
            image = UIImage(cgImage: decoded)
        } catch {
            failed = !Task.isCancelled && chat.ready
        }
    }
}

extension View {
    /// Copy on a press and hold, for words a control just above opens and closes. Not
    /// `.textSelection(.enabled)`: on iOS 27 selectable text takes the taps near it, so the control
    /// above could open the words and never close them again.
    func copyMenu(_ text: String) -> some View {
        contextMenu {
            Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = text }
        }
    }

    /// Redraws only when `value` changes.
    fileprivate func equatable<V: Equatable>(_ value: V) -> some View {
        EquatableBox(value: value, content: self).equatable()
    }
}

private struct EquatableBox<V: Equatable, Content: View>: View, Equatable {
    let value: V
    let content: Content
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.value == rhs.value }
    var body: some View { content }
}

/// A thought: "Thinking" while it runs, "Thought for 8s" after; opens to its words, dimmed, where its
/// agent says them.
struct ThoughtRow: View {
    @Environment(\.style) private var style
    let thought: ThoughtItem
    let thinking: Bool
    @Unfolds private var open

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if thought.isWordless {
                line(open: nil)
            } else {
                Button {
                    $open.toggle()
                } label: {
                    line(open: open)
                }
                .buttonStyle(.plain)
            }
            if open {
                Text(thought.text)
                    .ghostFont(.chat)
                    .foregroundStyle(style.fg3)
                    .copyMenu(thought.text)
                    .transition(.opacity)
            }
        }
        .unfolds($open)
    }

    private func line(open: Bool?) -> some View {
        WorkLine(open: open) {
            Text(title)
        } mark: {
            if thinking { PixelLoader(size: 12, tempo: .thinking) } else { Image(systemName: "brain") }
        }
        .foregroundStyle(style.fg3)
    }

    private var title: String {
        if thinking { return "Thinking" }
        guard let duration = thought.durationMs, duration >= 1000 else { return "Thought" }
        return "Thought for \(formatElapsed(Double(duration)))"
    }
}

/// A stretch of the agent's work under one line. One call reads as itself, more as a sentence ("Read 3 files
/// and ran 1 command"), with what did not get done said at its end. It opens to one row per call and the
/// reasoning between them, and a call that stands alone to its details.
struct StepsGroup: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let steps: [RenderedItem]
    let chat: ChatStore
    @Unfolds private var open
    @State private var shown: ToolItem?

    private var calls: [(tool: ToolItem, display: ToolDisplayStatus)] {
        steps.compactMap { if case .tool(let tool, let display) = $0.content { (tool, display) } else { nil } }
    }

    var body: some View {
        let calls = self.calls, one = calls.count == 1 ? calls.first : nil
        let opens = calls.isEmpty ? steps.contains { !$0.isWordless } : steps.count > 1
        VStack(alignment: .leading, spacing: 4) {
            if opens || one != nil {
                Button {
                    if opens { $open.toggle() } else { shown = one?.tool }
                } label: {
                    line(calls, one: one, open: opens ? open : nil)
                }
                .buttonStyle(.plain)
            } else {
                line(calls, one: one, open: nil)
            }
            if open {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(steps) { item in
                        if case .tool(let tool, let display) = item.content {
                            ToolRow(tool: tool, display: display) { shown = tool }
                        } else if case .thought(let thought, _) = item.content, !thought.isWordless {
                            Text(thought.text).ghostFont(.chat).foregroundStyle(style.fg3).copyMenu(thought.text)
                        }
                    }
                }
                .padding(.leading, 6)
                .transition(.opacity)
            }
        }
        .unfolds($open)
        .sheet(item: $shown) { tool in
            ToolSheet(tool: tool, chat: chat)
                .presentationDetents([.medium, .large])
        }
    }

    private func line(
        _ calls: [(tool: ToolItem, display: ToolDisplayStatus)], one: (tool: ToolItem, display: ToolDisplayStatus)?,
        open: Bool?
    ) -> some View {
        let grouped = calls.map { GroupedTool($0.tool, display: $0.display) }, result = groupResult(grouped)
        return WorkLine(open: open) {
            Beside {
                // Ghost's own sentence is read whole. A call's title may be a command of any length.
                Text(one.map { name($0.tool, $0.display) } ?? (calls.isEmpty ? "Agent thoughts" : toolsSummary(grouped)))
                    .foregroundStyle(style.fg2)
                    .lineLimit(one == nil ? nil : dynamicTypeSize.isAccessibilitySize ? 3 : 1)
                if result.tone != .quiet {
                    Text(result.text).foregroundStyle(result.tone == .failed ? style.red : style.fg3)
                }
            }
        } mark: {
            Image(systemName: calls.isEmpty ? "brain" : icon(one?.tool.toolKind)).foregroundStyle(style.fg3)
        }
    }

    private func name(_ tool: ToolItem, _ display: ToolDisplayStatus) -> String {
        let phrase = toolPhrase(tool.title, kind: tool.toolKind, display: display)
        return [phrase.verb, phrase.object].compactMap { $0 }.joined(separator: " ")
    }
}

/// One call: its kind's symbol, what it did, and how it ended.
struct ToolRow: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let tool: ToolItem
    let display: ToolDisplayStatus
    let open: () -> Void

    var body: some View {
        let phrase = toolPhrase(tool.title, kind: tool.toolKind, display: display)
        Button(action: open) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                WorkMark { Image(systemName: icon(tool.toolKind)) }
                    .foregroundStyle(style.fg3)
                Beside {
                    if let verb = phrase.verb {
                        Text(verb).ghostFont(.meta).foregroundStyle(style.fg2)
                    }
                    // A path or a command keeps its beginning and its end.
                    Text(phrase.object)
                        .ghostFont(phrase.literal ? .mono(12) : .meta)
                        .foregroundStyle(style.fg1)
                        .lineLimit(dynamicTypeSize.isAccessibilitySize && !phrase.literal ? 3 : 1)
                        .truncationMode(.middle)
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 4)
                if let delta = diffDelta(tool) {
                    Text("+\(delta.added)").ghostFont(.small).foregroundStyle(style.green)
                    Text("−\(delta.removed)").ghostFont(.small).foregroundStyle(style.red)
                }
                statusMark
            }
            .padding(.vertical, 6)
            .contentShape(.rect)
        }
        .buttonStyle(.plain)
    }

    @ViewBuilder private var statusMark: some View {
        switch display {
        case .pending, .inProgress: PixelLoader(size: 10, tempo: .tool)
        case .failed: Image(systemName: "xmark").font(.caption2.weight(.bold)).foregroundStyle(style.redLine)
        case .stopped: Image(systemName: "stop.fill").font(.caption2).foregroundStyle(style.fg4)
        case .declined: Image(systemName: "circle.slash").font(.caption2).foregroundStyle(style.fg4)
        case .completed: EmptyView()
        }
    }
}

/// The symbol for a tool's kind.
func icon(_ kind: ToolKind?) -> String {
    switch kind {
    case .read: "doc.text"
    case .edit: "pencil"
    case .delete: "trash"
    case .move: "arrow.right.doc.on.clipboard"
    case .search: "magnifyingglass"
    case .execute: "terminal"
    case .think: "brain"
    case .fetch: "globe"
    case .switchMode: "arrow.triangle.swap"
    case .other, .none: "puzzlepiece.extension"
    }
}

extension ToolItem: @retroactive Identifiable {}

/// An error the agent or Ghost reported: its words in ink beside a red sign, on a plain card, with the
/// detail behind a tap.
struct ErrorCard: View {
    @Environment(\.style) private var style
    let error: ErrorItem
    @Unfolds private var open

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            FailureWords(words: error.message).ghostFont(.chat)
            if let detail = error.detail, !detail.isEmpty {
                Button {
                    $open.toggle()
                } label: {
                    Text(open ? "Hide the detail" : "Show the detail")
                        .ghostFont(.small)
                        .foregroundStyle(style.fg2)
                        .fingerRoom()
                }
                .buttonStyle(.plain)
                if open {
                    Text(detail).ghostFont(.mono(12)).foregroundStyle(style.fg2).copyMenu(detail)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
        .unfolds($open)
    }
}
