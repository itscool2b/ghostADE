import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct PasteControl: UIViewRepresentable {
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
