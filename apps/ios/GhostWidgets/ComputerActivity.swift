import ActivityKit
import GhostMarks
import GhostPush
import GhostTheme
import SwiftUI
import WidgetKit

/// The Lock Screen and the Dynamic Island while work runs on a computer: counts, the leading
/// chat's line, and a timer. Its updates arrive sealed; one that cannot be opened shows Ghost only.
struct ComputerActivity: Widget {
    var body: some WidgetConfiguration {
        ActivityConfiguration(for: GhostActivityAttributes.self) { context in
            LockScreenActivity(state: context.state, name: name(context.attributes))
                .activityBackgroundTint(Color.black.opacity(0.6))
                .activitySystemActionForegroundColor(.white)
                .widgetURL(URL(string: "ghost://inbox"))
        } dynamicIsland: { context in
            DynamicIsland {
                DynamicIslandExpandedRegion(.leading) {
                    Mark(state: context.state, width: 26).padding(.leading, 4)
                }
                DynamicIslandExpandedRegion(.trailing) {
                    if let since = context.state.since {
                        Text(timerInterval: since...Date.distantFuture, countsDown: false)
                            .monospacedDigit()
                            .font(.caption)
                            .multilineTextAlignment(.trailing)
                            .frame(minWidth: 44, maxWidth: 90, alignment: .trailing)
                    }
                }
                DynamicIslandExpandedRegion(.center) {
                    Text(summary(context.state, name: name(context.attributes)))
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                }
                DynamicIslandExpandedRegion(.bottom) {
                    if context.state.opened, let lead = context.state.lead {
                        Text(lead).font(.caption).foregroundStyle(.secondary).lineLimit(2)
                    }
                }
            } compactLeading: {
                Mark(state: context.state, width: 20)
            } compactTrailing: {
                Count(state: context.state)
            } minimal: {
                if context.state.opened, context.state.asking > 0 {
                    Count(state: context.state)
                } else {
                    Mark(state: context.state, width: 20)
                }
            }
            .widgetURL(URL(string: "ghost://inbox"))
        }
    }

    private func name(_ attributes: GhostActivityAttributes) -> String {
        PushOpener().hostName(device: attributes.device) ?? "Ghost"
    }
}

private func summary(_ state: GhostActivityAttributes.ContentState, name: String) -> String {
    guard state.opened else { return "Ghost" }
    var parts: [String] = []
    if state.asking > 0 { parts.append("\(state.asking) need\(state.asking == 1 ? "s" : "") you") }
    if state.working > 0 { parts.append("\(state.working) working") }
    return "\(name): " + (parts.isEmpty ? "all done" : parts.joined(separator: " · "))
}

/// The colours of an activity, which stands on black in light and in dark: Ghost's own.
private let look = Palettes.palette(.default, dark: true)

/// The ghost standing still in its own blue: up while work runs or something waits, asleep when all
/// is done. A Live Activity does not animate.
private struct Mark: View {
    let state: GhostActivityAttributes.ContentState
    let width: CGFloat

    var body: some View {
        GhostLogo(width: width, asleep: state.opened && state.asking == 0 && state.working == 0)
            .fill(Color(look.ghost))
            .frame(width: width, height: width / GhostLogo.aspectRatio)
            .accessibilityHidden(true)
    }
}

/// How many wait for the person, in ink on the ghost's blue; while none does, how many work.
private struct Count: View {
    let state: GhostActivityAttributes.ContentState

    var body: some View {
        if state.opened {
            if state.asking > 0 {
                Text("\(state.asking)")
                    .monospacedDigit()
                    .font(.caption.weight(.bold))
                    .foregroundStyle(Color(look.onAccent))
                    .padding(.horizontal, 6)
                    .frame(minWidth: 20, minHeight: 20)
                    .background(Color(look.ghost), in: .capsule)
                    .accessibilityLabel("\(state.asking) need\(state.asking == 1 ? "s" : "") you")
            } else {
                Text("\(state.working)")
                    .monospacedDigit()
                    .font(.caption.weight(.semibold))
                    .accessibilityLabel("\(state.working) working")
            }
        }
    }
}

private struct LockScreenActivity: View {
    let state: GhostActivityAttributes.ContentState
    let name: String

    var body: some View {
        HStack(spacing: 14) {
            Mark(state: state, width: 36)
            VStack(alignment: .leading, spacing: 2) {
                Text(summary(state, name: name)).font(.subheadline.weight(.semibold))
                if state.opened, let lead = state.lead {
                    Text(lead).font(.caption).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            Spacer(minLength: 0)
            if let since = state.since {
                Text(timerInterval: since...Date.distantFuture, countsDown: false)
                    .monospacedDigit()
                    .font(.caption)
                    .multilineTextAlignment(.trailing)
                    .frame(minWidth: 44, maxWidth: 90, alignment: .trailing)
            }
        }
        .padding(14)
        // Its ground is dark in both appearances, so its words are light in both.
        .environment(\.colorScheme, .dark)
    }
}
