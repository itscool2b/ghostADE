import GhostMarks
import SwiftUI

/// The message box: a glass capsule on the keyboard. It grows to six lines; while a turn runs it
/// queues the message, and Stop sits beside it.
struct Composer: View {
    @Environment(\.style) private var style
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Binding var text: String
    @Binding var photos: [PickedPhoto]
    /// The photo library and the camera, presented by the screen.
    @Binding var picking: Bool
    @Binding var shooting: Bool
    let running: Bool
    let waiting: Bool
    let enabled: Bool
    /// A message is on its way. The next one can be written meanwhile: a box that cannot be written in gives
    /// the keyboard away, and it went down and came back with every message.
    let sending: Bool
    /// The computer takes photos with a message.
    var offersPhotos = false
    /// "Opus 5.5 · High", when the computer lets the person choose.
    var chip: String?
    let onSend: () -> Void
    let onStop: () -> Void
    var onChip: () -> Void = {}
    @FocusState private var focused: Bool
    @Namespace private var glass

    private var hint: String {
        running
            ? dynamicTypeSize.hint("Add to the queue", or: "Queue")
            : dynamicTypeSize.hint("Message the agent", or: "Message")
    }

    private var empty: Bool { text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && photos.isEmpty }

    var body: some View {
        GlassEffectContainer(spacing: 10) {
            VStack(alignment: .leading, spacing: 8) {
                if let chip {
                    Button(action: onChip) {
                        HStack(spacing: 6) {
                            Image(systemName: "slider.horizontal.3")
                            Text(chip).lineLimit(1)
                        }
                        .ghostFont(.ui(12, weight: .medium))
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .glassEffect(.regular.interactive(), in: .capsule)
                        // The glass stays small; the finger gets the full 44 points.
                        .frame(minHeight: 44)
                        .contentShape(.rect)
                    }
                    .buttonStyle(.plain)
                    .disabled(!enabled)
                    .padding(.vertical, -8)
                    .accessibilityLabel("Model and agent: \(chip)")
                }
                VStack(alignment: .leading, spacing: 0) {
                    if !photos.isEmpty {
                        PhotoStrip(photos: $photos).disabled(sending)
                    }
                    HStack(alignment: .bottom, spacing: 8) {
                        if offersPhotos {
                            PhotoButton(picking: $picking, shooting: $shooting) { photos.append($0) }
                                .disabled(photos.count >= photoLimit)
                                .padding(.leading, 4)
                                .padding(.bottom, 1)
                        }
                        TextField(hint, text: $text, axis: .vertical)
                            .ghostFont(.composer)
                            .foregroundStyle(style.fg1)
                            .tint(style.accentLine)
                            .lineLimit(1...6)
                            .focused($focused)
                            .submitLabel(.return)
                            .padding(.leading, offersPhotos ? 0 : 16)
                            .padding(.vertical, 11)
                            .accessibilityLabel("Message")
                            .growingField()
                        if running {
                            // As on the desktop: Stop is the filled button while the box is empty,
                            // in ink; once there is a message to queue, Queue is, and Stop is glass. So it
                            // is while the agent waits: the answer is the button that acts.
                            Button(action: onStop) {
                                Image(systemName: "stop.fill")
                                    .font(.subheadline.weight(.bold))
                                    .foregroundStyle(empty && !waiting ? style.onPrimary : style.fg1)
                                    .frame(width: 36, height: 36)
                            }
                            .answerStyle(acts: empty && !waiting)
                            .disabled(!enabled)
                            .buttonBorderShape(.circle)
                            .glassEffectID("stop", in: glass)
                            .accessibilityLabel("Stop")
                            .padding(.bottom, 5)
                            .padding(.trailing, empty ? 5 : 0)
                        }
                        if !running || !empty {
                            // Send is the one button in the theme's accent: the ghost's blue in Ghost.
                            Button(action: onSend) {
                                Image(systemName: "arrow.up")
                                    .font(.body.weight(.bold))
                                    .foregroundStyle(style.onAccent)
                                    .frame(width: 36, height: 36)
                            }
                            .buttonStyle(.glassProminent)
                            .buttonBorderShape(.circle)
                            .tint(style.accentFill)
                            .disabled(empty || sending || !enabled)
                            .glassEffectID("send", in: glass)
                            .accessibilityLabel(running ? "Queue" : "Send")
                            .padding(.trailing, 5)
                            .padding(.bottom, 5)
                        }
                    }
                }
                // A bare box: no colour of its own. While something waits on the person it lifts a
                // little, in ink; the request's dot says what waits.
                .glassEffect(
                    waiting ? Glass.regular.tint(style.fg1.opacity(0.08)).interactive() : Glass.regular.interactive(),
                    in: .rect(cornerRadius: 24))
            }
        }
        .animation(.snappy(duration: 0.25), value: running)
        .animation(.snappy(duration: 0.25), value: empty)
        .animation(.snappy(duration: 0.25), value: photos.count)
    }
}

/// The activity the agent reports, and how long the current turn has been running.
struct WorkingLine: View {
    @Environment(\.style) private var style
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let since: Date
    var activity = "Working"

    var body: some View {
        TimelineView(.periodic(from: since, by: 1)) { context in
            let seconds = max(0, Int(context.date.timeIntervalSince(since)))
            HStack(spacing: 8) {
                WorkMark {
                    Circle()
                        .fill(style.accentLine)
                        .frame(width: 7, height: 7)
                        // Only the dot's light breathes; nothing around it moves with it.
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.9)) { dot in
                            dot.opacity(reduceMotion ? 1 : (seconds % 2 == 0 ? 1 : 0.35))
                        }
                }
                Text(activity).lineLimit(1).truncationMode(.middle)
                if seconds >= 1 {
                    Text(elapsedWords(Int64(seconds) * 1000))
                        .monospacedDigit()
                        .contentTransition(.numericText())
                        .foregroundStyle(style.fg3)
                }
            }
            .ghostFont(.meta)
            .foregroundStyle(style.fg2)
        }
        .accessibilityElement(children: .combine)
    }
}
