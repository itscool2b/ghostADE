import GhostMarks
import GhostPush
import GhostTheme
import SwiftUI
import WidgetKit

/// What needs you and what works, on every paired computer, from what the app and the
/// notification extension last wrote to the App Group. Never a chat's words beyond its title.
struct NeedsYouWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "ghost.needs-you", provider: SnapshotProvider()) { entry in
            NeedsYouView(entry: entry)
                .containerBackground(for: .widget) { WidgetGround(snapshot: entry.snapshot) }
        }
        .configurationDisplayName("Needs you")
        .description("What waits on you and what works on your computers.")
        .supportedFamilies([
            .systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline,
        ])
    }
}

struct SnapshotEntry: TimelineEntry {
    let date: Date
    let snapshot: SharedSnapshot
}

struct SnapshotProvider: TimelineProvider {
    func placeholder(in context: Context) -> SnapshotEntry {
        SnapshotEntry(date: .now, snapshot: .example)
    }

    func getSnapshot(in context: Context, completion: @escaping (SnapshotEntry) -> Void) {
        completion(SnapshotEntry(date: .now, snapshot: context.isPreview ? .example : SharedSnapshot.load()))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SnapshotEntry>) -> Void) {
        // The app and the notification extension ask for a new timeline when the counts change;
        // this one only keeps the times fresh.
        let entry = SnapshotEntry(date: .now, snapshot: SharedSnapshot.load())
        completion(Timeline(entries: [entry], policy: .after(.now.addingTimeInterval(30 * 60))))
    }
}

enum WidgetLook {
    /// The first computer's look, as the app wears it: white until there is one, and as the phone is
    /// where its system decides.
    static func palette(_ snapshot: SharedSnapshot, _ scheme: ColorScheme) -> Palette {
        guard let first = snapshot.computers.first else { return Palettes.palette(dark: false) }
        return Palettes.palette(dark: first.dark ?? (scheme == .dark))
    }
}

/// What a widget stands on.
private struct WidgetGround: View {
    @Environment(\.colorScheme) private var scheme
    let snapshot: SharedSnapshot

    var body: some View { Color(WidgetLook.palette(snapshot, scheme).window) }
}

struct NeedsYouView: View {
    @Environment(\.widgetFamily) private var family
    @Environment(\.widgetRenderingMode) private var rendering
    @Environment(\.colorScheme) private var scheme
    let entry: SnapshotEntry

    var body: some View {
        let snapshot = entry.snapshot
        let palette = WidgetLook.palette(snapshot, scheme)
        switch family {
        case .accessoryInline:
            Text(inline(snapshot))
        case .accessoryCircular:
            ZStack {
                AccessoryWidgetBackground()
                if snapshot.asking > 0 {
                    VStack(spacing: 1) {
                        still(width: 18, asleep: false)
                        Text("\(snapshot.asking)").font(.title3.weight(.semibold)).monospacedDigit()
                    }
                } else {
                    still(width: 30, asleep: snapshot.working == 0)
                }
            }
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(inline(snapshot))
            .widgetURL(URL(string: "ghost://inbox"))
        case .accessoryRectangular:
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    still(width: 17, asleep: false)
                    Text("Ghost").font(.headline).widgetAccentable()
                }
                Text(counts(snapshot)).font(.caption)
                if let chat = snapshot.computers.flatMap(\.chats).first {
                    Text(chat.title).font(.caption).lineLimit(1)
                }
            }
            .widgetURL(URL(string: "ghost://inbox"))
        case .systemMedium:
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 6) {
                    header(snapshot, palette)
                    Spacer(minLength: 8)
                    if snapshot.asking > 0 { waitingDot(palette, size: 6) }
                    Text(counts(snapshot))
                        .font(.caption)
                        .monospacedDigit()
                        .foregroundStyle(Color(snapshot.asking > 0 ? palette.fg1 : palette.fg3))
                        .lineLimit(1)
                }
                let chats = Array(snapshot.computers.flatMap { computer in
                    computer.chats.map { (computer, $0) }
                }.prefix(3))
                if chats.isEmpty {
                    Text("Nothing needs you.")
                        .font(.footnote)
                        .foregroundStyle(Color(palette.fg2))
                } else {
                    ForEach(chats, id: \.1.id) { computer, chat in
                        Link(destination: URL(string: "ghost://chat/\(computer.hostId)/\(chat.id)")!) {
                            ChatLine(chat: chat, palette: palette)
                        }
                    }
                }
                Spacer(minLength: 0)
            }
            .environment(\.ghostPalette, palette)
        default:
            VStack(alignment: .leading, spacing: 4) {
                if snapshot.asking > 0 {
                    header(snapshot, palette)
                    Spacer(minLength: 0)
                    HStack(alignment: .firstTextBaseline, spacing: 7) {
                        Text("\(snapshot.asking)")
                            .font(.system(size: 40, weight: .semibold))
                            .monospacedDigit()
                            .foregroundStyle(Color(palette.fg1))
                        waitingDot(palette, size: 10)
                    }
                    Text(snapshot.asking == 1 ? "needs you" : "need you")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(Color(palette.fg1))
                    Text("\(snapshot.working) working")
                        .font(.caption)
                        .foregroundStyle(Color(palette.fg3))
                } else {
                    // Nothing waits: the ghost has the widget to itself, up while agents work and
                    // asleep when all is quiet.
                    still(width: 56, asleep: snapshot.working == 0)
                    Spacer(minLength: 0)
                    Text(snapshot.working == 0 ? "All quiet" : "\(snapshot.working) working")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(Color(palette.fg1))
                    Text("Nothing needs you")
                        .font(.caption)
                        .foregroundStyle(Color(palette.fg3))
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .environment(\.ghostPalette, palette)
            .widgetURL(URL(string: "ghost://inbox"))
        }
    }

    /// The ghost standing still in its own colours. On the Lock Screen, and where the person gave their
    /// widgets a tint, there is one colour for all of it, and it is the drawing made for one.
    private func still(width: CGFloat, asleep: Bool) -> some View {
        Group {
            if rendering == .fullColor {
                GhostLogo(width: width, asleep: asleep)
            } else {
                GhostInk(asleep: asleep)
            }
        }
        .frame(width: width, height: width / GhostLogo.aspectRatio)
        .widgetAccentable()
        .accessibilityHidden(true)
    }

    /// Something waits for the person: a dot in the ghost's blue, as in the app. The words are ink.
    private func waitingDot(_ palette: Palette, size: CGFloat) -> some View {
        Circle().fill(Color(palette.accentLine)).frame(width: size, height: size).widgetAccentable()
    }

    private func header(_ snapshot: SharedSnapshot, _ palette: Palette) -> some View {
        HStack(spacing: 6) {
            still(width: 18, asleep: false)
            Text(snapshot.computers.count == 1 ? snapshot.computers[0].hostName : "Ghost")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Color(palette.fg2))
                .lineLimit(1)
        }
    }

    private func counts(_ snapshot: SharedSnapshot) -> String {
        "\(snapshot.asking) need\(snapshot.asking == 1 ? "s" : "") you · \(snapshot.working) working"
    }

    private func inline(_ snapshot: SharedSnapshot) -> String {
        snapshot.asking > 0 ? "Ghost: \(snapshot.asking) need\(snapshot.asking == 1 ? "s" : "") you" : "Ghost: \(snapshot.working) working"
    }
}

private struct ChatLine: View {
    let chat: SharedSnapshot.Chat
    let palette: Palette

    var body: some View {
        HStack(spacing: 8) {
            AgentMark(agent: chat.agent, state: state, size: 18, animated: false)
            Text(chat.title)
                .font(.footnote.weight(.medium))
                .foregroundStyle(Color(palette.fg1))
                .lineLimit(1)
            Spacer(minLength: 0)
        }
    }

    private var state: AgentState {
        switch chat.state {
        case "asking": .waiting
        case "working": .tool
        case "failed": .error
        case "done": .done
        default: .idle
        }
    }
}

extension SharedSnapshot {
    static let example = SharedSnapshot(computers: [
        .init(
            hostId: "example", hostName: "Studio", asking: 1, working: 2,
            chats: [
                .init(id: "c1", title: "Tidy the changelog", agent: "claude-code", state: "asking", updatedAt: 0),
                .init(id: "c2", title: "Ship the iPhone app", agent: "codex", state: "working", updatedAt: 0),
            ], dark: false)
    ])
}
