import GhostMarks
import SwiftUI
import UIKit
import UniformTypeIdentifiers

/// The first screen, before any computer is paired: what the app is for, and the two ways to pair.
struct WelcomeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.style) private var style
    @State private var arrived = false
    @State private var cue = GhostCue()
    @State private var taps = 0

    var body: some View {
        GeometryReader { space in
            ScrollView {
                welcome.frame(minHeight: space.size.height)
            }
            // It fills the screen, and scrolls only once large text needs more than that.
            .scrollBounceBehavior(.basedOnSize)
        }
        .background(style.window.ignoresSafeArea())
        .onAppear { arrived = true }
    }

    private var welcome: some View {
        VStack(spacing: 0) {
            Spacer(minLength: 24)
            // It pops out of the air, and the words come up under it. A tap has it twirl; the next
            // has it pop out and in again.
            LivingGhost(cue: cue, arriving: true)
                .frame(width: 112, height: 112 / GhostLogo.aspectRatio)
                .contentShape(.rect)
                .onTapGesture {
                    if taps.isMultiple(of: 2) { cue.twirl() } else { cue.pop() }
                    taps += 1
                }
                .accessibilityHidden(true)
                .padding(.bottom, 28)
            // Two lines on every iPhone, and the line under them in two halves: broken here, not
            // wherever the screen ends.
            Text("Ghost on\nyour iPhone")
                .ghostFont(.opening)
                .foregroundStyle(style.fg1)
                .multilineTextAlignment(.center)
                .accessibilityLabel("Ghost on your iPhone")
                .fixedSize(horizontal: false, vertical: true)
                .modifier(ComingUp(arrived: arrived, delay: 0.45))
            Text("Follow and steer the agents\non your computer.")
                .ghostFont(.ui(16))
                .foregroundStyle(style.fg2)
                .multilineTextAlignment(.center)
                .accessibilityLabel("Follow and steer the agents on your computer.")
                .fixedSize(horizontal: false, vertical: true)
                .padding(.top, 12)
                .modifier(ComingUp(arrived: arrived, delay: 0.55))
            Spacer(minLength: 32)
            actions.modifier(ComingUp(arrived: arrived, delay: 0.7))
        }
        .padding(.horizontal, 24)
        .padding(.bottom, 20)
        .frame(maxWidth: 520)
        .frame(maxWidth: .infinity)
    }

    private var actions: some View {
        VStack(spacing: 0) {
            VStack(spacing: 12) {
                ProminentButton(title: "Scan pairing code", systemImage: "qrcode.viewfinder") {
                    model.scanning = true
                }
                HStack(spacing: 10) {
                    Text("Copied the link instead?")
                        .ghostFont(.meta)
                        .foregroundStyle(style.fg3)
                    PasteLinkButton()
                }
                if model.backend.mock != nil {
                    QuietButton(title: "Use the demo computer", systemImage: "desktopcomputer") {
                        Task { await model.pairDemo() }
                    }
                }
            }
            Text("On your computer:\nGhost Settings, Remote access, Pair a device.")
                .ghostFont(.meta)
                .foregroundStyle(style.fg3)
                .multilineTextAlignment(.center)
                .accessibilityLabel("On your computer: Ghost Settings, Remote access, Pair a device.")
                .padding(.top, 18)
        }
        // The room above and below gives way, never the words: they were cut to a line of their two.
        .fixedSize(horizontal: false, vertical: true)
    }
}

/// Comes up into its place under the ghost, in its turn. Under Reduce Motion it is simply there.
private struct ComingUp: ViewModifier {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let arrived: Bool
    let delay: Double

    func body(content: Content) -> some View {
        let there = arrived || reduceMotion
        content
            .opacity(there ? 1 : 0)
            .offset(y: there ? 0 : 14)
            .animation(reduceMotion ? nil : .smooth(duration: 0.6).delay(delay), value: arrived)
    }
}

/// Pastes a pairing link from the clipboard without the system asking first: the person taps the
/// system's own paste control. It is quiet, ink on a solid step off the screen, so the one filled
/// button there stays the only one, and its label reads in every theme.
struct PasteLinkButton: View {
    @Environment(AppModel.self) private var model
    @Environment(\.style) private var style

    var body: some View {
        PasteControl(foreground: UIColor(style.fg1), background: UIColor(style.row)) { text in
            model.propose(text, pasted: true)
        }
        // The control takes its colours as it is made, so a new look makes a new one.
        .id("\(style.theme) \(style.dark)")
        .fixedSize()
        .accessibilityHint("Pastes a pairing link you copied from Ghost on your computer")
    }
}

/// The system's paste control (`UIPasteControl`) in colours of Ghost's choosing. SwiftUI's
/// `PasteButton` takes only a tint, fills itself with it and picks its own label colour over it,
/// so a quiet tint could leave its label unread.
///
/// The control's target is the view that holds it. With a plain object as its target the control
/// drew itself as off and a tap pasted nothing, though it told accessibility it was on (seen on a
/// simulator with text on the clipboard); with a view, a responder, it pastes. The UI tests tap it.
private struct PasteControl: UIViewRepresentable {
    let foreground: UIColor
    let background: UIColor
    let onPaste: (String) -> Void

    func makeUIView(context: Context) -> Holder {
        let configuration = UIPasteControl.Configuration()
        configuration.displayMode = .iconAndLabel
        configuration.cornerStyle = .capsule
        configuration.baseForegroundColor = foreground
        configuration.baseBackgroundColor = background
        let holder = Holder(control: UIPasteControl(configuration: configuration))
        holder.onPaste = onPaste
        return holder
    }

    func updateUIView(_ holder: Holder, context: Context) {
        holder.onPaste = onPaste
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: Holder, context: Context) -> CGSize? {
        uiView.intrinsicContentSize
    }

    /// Holds the control and takes what it pastes: the first piece of text, or a link copied as
    /// an address alone, a pairing link or not.
    ///
    /// The control is measured and drawn outside the app, and has no size until that is done, some
    /// time after it is made. SwiftUI asks once and hears nothing of it: the button had no size and
    /// was not there. So it has room from the start, stands in the middle of it at its own width and
    /// no less than a finger needs, and says so when its own size comes or changes.
    final class Holder: UIView {
        /// The least a finger needs, both ways.
        private static let finger: CGFloat = 44
        let control: UIPasteControl
        var onPaste: (String) -> Void = { _ in }
        private var measured = CGSize.zero

        init(control: UIPasteControl) {
            self.control = control
            super.init(frame: .zero)
            control.target = self
            control.translatesAutoresizingMaskIntoConstraints = false
            addSubview(control)
            NSLayoutConstraint.activate([
                control.centerXAnchor.constraint(equalTo: centerXAnchor),
                control.centerYAnchor.constraint(equalTo: centerYAnchor),
                control.widthAnchor.constraint(greaterThanOrEqualToConstant: Self.finger),
                control.heightAnchor.constraint(greaterThanOrEqualToConstant: Self.finger),
            ])
        }

        override var intrinsicContentSize: CGSize {
            let size = control.intrinsicContentSize
            // About what the control measures at this text size, until it says so itself.
            let text = UIFontMetrics(forTextStyle: .body)
            let width = size.width > 0 ? size.width : text.scaledValue(for: 88, compatibleWith: traitCollection)
            return CGSize(width: max(Self.finger, width), height: max(Self.finger, size.height))
        }

        override func layoutSubviews() {
            super.layoutSubviews()
            let size = control.intrinsicContentSize
            guard size != measured else { return }
            measured = size
            invalidateIntrinsicContentSize()
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) {
            fatalError("The paste control is made in code")
        }

        override var pasteConfiguration: UIPasteConfiguration? {
            get { UIPasteConfiguration(acceptableTypeIdentifiers: [UTType.plainText.identifier, UTType.url.identifier]) }
            set {}
        }

        override func paste(itemProviders: [NSItemProvider]) {
            // What is pasted arrives off the main thread, so each handler is held to no actor;
            // the person's paste then goes on on the main one.
            let textType = UTType.plainText.identifier
            let addressType = UTType.url.identifier
            if let provider = itemProviders.first(where: { $0.hasItemConformingToTypeIdentifier(textType) }) {
                _ = provider.loadObject(ofClass: NSString.self) { @Sendable [weak self] object, _ in
                    guard let self, let text = object as? NSString else { return }
                    let string = text as String
                    Task { @MainActor in self.onPaste(string) }
                }
            } else if let provider = itemProviders.first(where: { $0.hasItemConformingToTypeIdentifier(addressType) }) {
                _ = provider.loadObject(ofClass: NSURL.self) { @Sendable [weak self] object, _ in
                    guard let self, let url = object as? NSURL, let string = url.absoluteString else { return }
                    Task { @MainActor in self.onPaste(string) }
                }
            }
        }
    }
}
