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

    var body: some View {
        switch item.content {
        case .user(let user):
            // What Ghost sent (a Software Factory event, the continuation after a usage limit) is
            // one quiet line that opens to what was sent; only the person's words are a bubble.
            switch sentPrompt(user.text, origin: user.origin) {
            case .event(let event):
                // A phone has no tooltip to say whose it is, so the words do, as the queue's.
                SentEventRow(
                    title: event.title == "Software Factory" ? event.title : "Software Factory: \(event.title)",
                    sent: event.body, icon: "square.stack.3d.up")
            case .continuation:
                SentEventRow(title: "Carry on after the usage limit", sent: user.text, icon: "arrow.uturn.forward")
            case .person:
                if chat.computer.features.contains("chat_images_v1"), let turnId {
                    let context: PhotoContext = user.steering == nil
                        ? .turn(turnId) : .steering(String(user.key.dropFirst("user:".count)))
                    MessageWithPhotos(chat: chat, user: user, context: context).id(context)
                } else {
                    UserBubble(text: user.text, photos: chat.sentPhotos[user.key] ?? [], steering: user.steering?.state)
                }
            }
        case .message(let message):
            StoredMessage(text: message.text, chat: chat).equatable(message)
        case .thought(let thought, let thinking):
            ThoughtRow(thought: thought, thinking: thinking)
        case .tool:
            StepsGroup(tools: [item], chat: chat)
        case .permission(let card):
            PermissionCard(card: card, chat: chat).disabled(!chat.ready)
        case .question(let card):
            QuestionCard(card: card, chat: chat).disabled(!chat.ready)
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

/// The person's own words, on the right: ink on a wash of the theme's accent.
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
                    .background(style.paper, in: .rect(cornerRadius: 16))
                    .opacity(pending == nil ? 1 : 0.6)
            } else if photos.isEmpty && !hasPreviews {
                // Images sent from the computer: the history carries words only.
                Label("Images", systemImage: "photo")
                    .ghostFont(.meta)
                    .foregroundStyle(style.onPaper)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 9)
                    .background(style.paper, in: .rect(cornerRadius: 16))
            }
            if let pending {
                Text(pending).ghostFont(.small).foregroundStyle(style.fg3)
            } else if let steering, steering != .accepted {
                Text(steeringWords(steering)).ghostFont(.small).foregroundStyle(steering == .rejected ? style.red : style.fg3)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.leading, 44)
    }

    private func steeringWords(_ state: SteeringState) -> String {
        switch state {
        case .pending: "Steering the turn"
        case .accepted: ""
        case .rejected: "The agent did not take this mid-turn"
        case .unconfirmed: "Sent while the turn ran"
        }
    }
}

/// A prompt Ghost sent, not the person: its title on one quiet line in the person's lane, as on the
/// desktop and the remote page, opening to what was sent.
struct SentEventRow: View {
    @Environment(\.style) private var style
    let title: String
    let sent: String
    let icon: String
    @State private var open = false

    var body: some View {
        VStack(alignment: .trailing, spacing: 6) {
            Button {
                withAnimation(.snappy) { open.toggle() }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: icon).font(.footnote).foregroundStyle(style.fg3)
                        .accessibilityHidden(true)
                    Text(title).ghostFont(.meta).foregroundStyle(style.fg3).lineLimit(1)
                    if !sent.isEmpty {
                        Image(systemName: open ? "chevron.up" : "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(style.fg4)
                            .accessibilityHidden(true)
                    }
                }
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
    let context: PhotoContext
    @State private var media: PhotoCount?
    @State private var failed = false

    var body: some View {
        let count = min(max(media?.count ?? 0, 0), 8)
        VStack(alignment: .trailing, spacing: 6) {
            UserBubble(text: media?.prose(user.text) ?? user.text,
                       photos: count > 0 ? [] : chat.sentPhotos[user.key] ?? [],
                       steering: user.steering?.state, hasPreviews: count > 0)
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
    fileprivate func copyMenu(_ text: String) -> some View {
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

/// A thought: "Thinking" while it runs, "Thought for 8s" after; opens to its words, dimmed.
struct ThoughtRow: View {
    @Environment(\.style) private var style
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let thought: ThoughtItem
    let thinking: Bool
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                withAnimation(reduceMotion ? nil : .snappy) { open.toggle() }
            } label: {
                HStack(spacing: 8) {
                    if thinking {
                        PixelLoader(size: 12, tempo: .thinking)
                    } else {
                        Image(systemName: "brain").font(.footnote).foregroundStyle(style.fg3)
                    }
                    Text(title).ghostFont(.meta).foregroundStyle(style.fg3)
                    Image(systemName: open ? "chevron.up" : "chevron.down")
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(style.fg4)
                }
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            if open {
                Text(thought.text)
                    .ghostFont(.chat)
                    .foregroundStyle(style.fg3)
                    .copyMenu(thought.text)
                    .transition(.opacity)
            }
        }
    }

    private var title: String {
        if thinking { return "Thinking" }
        guard let duration = thought.durationMs, duration >= 1000 else { return "Thought" }
        return "Thought for \(formatElapsed(Double(duration)))"
    }
}

/// A stretch of tool calls under one header: "Read 3 files and ran 1 command", with a loader while
/// one runs and failures said at its end. It opens to one row per call.
struct StepsGroup: View {
    @Environment(\.style) private var style
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .footnote) private var mark: CGFloat = 14
    let tools: [RenderedItem]
    let chat: ChatStore
    @State private var open = false
    @State private var shown: ToolItem?

    private var grouped: [GroupedTool] {
        tools.compactMap { item in
            guard case .tool(let tool, let display) = item.content else { return nil }
            return GroupedTool(toolKind: tool.toolKind, display: display)
        }
    }

    var body: some View {
        let result = groupResult(grouped)
        VStack(alignment: .leading, spacing: 4) {
            Button {
                if tools.count == 1, case .tool(let tool, _) = tools[0].content {
                    shown = tool
                } else {
                    withAnimation(reduceMotion ? nil : .snappy) { open.toggle() }
                }
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: grouped.isEmpty ? "brain" : icon(tools.count == 1 ? grouped.first?.toolKind : nil))
                        .font(.footnote)
                        .foregroundStyle(style.fg3)
                        .frame(width: mark)
                    Text(header)
                        .ghostFont(.meta)
                        .foregroundStyle(style.fg2)
                        .lineLimit(1)
                    if result.tone != .quiet {
                        Text(result.text)
                            .ghostFont(.meta)
                            .foregroundStyle(result.tone == .failed ? style.red : style.fg3)
                    }
                    Spacer(minLength: 0)
                    if tools.count > 1 || grouped.isEmpty {
                        Image(systemName: open ? "chevron.up" : "chevron.down")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(style.fg4)
                    }
                }
                .frame(minHeight: 44)
                .contentShape(.rect)
            }
            .buttonStyle(.plain)
            if open {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(tools) { item in
                        if case .tool(let tool, let display) = item.content {
                            ToolRow(tool: tool, display: display) { shown = tool }
                        } else if case .thought(let thought, _) = item.content, !thought.text.isEmpty {
                            Text(thought.text).ghostFont(.chat).foregroundStyle(style.fg3).copyMenu(thought.text)
                        }
                    }
                }
                .padding(.leading, 6)
                .transition(.opacity)
            }
        }
        .sheet(item: $shown) { tool in
            ToolSheet(tool: tool, chat: chat)
                .presentationDetents([.medium, .large])
        }
    }

    private var header: String {
        if tools.count == 1, case .tool(let tool, let display) = tools[0].content {
            let phrase = toolPhrase(tool.title, kind: tool.toolKind, display: display)
            return [phrase.verb, phrase.object].compactMap { $0 }.joined(separator: " ")
        }
        return grouped.isEmpty ? "Agent thoughts" : toolsSummary(grouped)
    }
}

/// One call: its kind's symbol, what it did, and how it ended.
struct ToolRow: View {
    @Environment(\.style) private var style
    @ScaledMetric(relativeTo: .footnote) private var mark: CGFloat = 16
    let tool: ToolItem
    let display: ToolDisplayStatus
    let open: () -> Void

    var body: some View {
        let phrase = toolPhrase(tool.title, kind: tool.toolKind, display: display)
        Button(action: open) {
            HStack(spacing: 8) {
                Image(systemName: icon(tool.toolKind))
                    .font(.footnote)
                    .foregroundStyle(style.fg3)
                    .frame(width: mark)
                if let verb = phrase.verb {
                    Text(verb).ghostFont(.meta).foregroundStyle(style.fg2)
                }
                Text(phrase.object)
                    .ghostFont(phrase.literal ? .mono(12) : .meta)
                    .foregroundStyle(style.fg1)
                    .lineLimit(1)
                    .truncationMode(.middle)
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

/// An error the agent or Ghost reported: its words in ink on red's own ground, with the detail
/// behind a tap.
struct ErrorCard: View {
    @Environment(\.style) private var style
    let error: ErrorItem
    @State private var open = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label {
                Text(error.message).foregroundStyle(style.fg1)
            } icon: {
                Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(style.redLine)
            }
            .ghostFont(.chat)
            if let detail = error.detail, !detail.isEmpty {
                Button(open ? "Hide the detail" : "Show the detail") { withAnimation(.snappy) { open.toggle() } }
                    .ghostFont(.small)
                    .foregroundStyle(style.fg2)
                    .buttonStyle(.plain)
                if open {
                    Text(detail).ghostFont(.mono(12)).foregroundStyle(style.fg2).copyMenu(detail)
                }
            }
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .failureCard()
    }
}
