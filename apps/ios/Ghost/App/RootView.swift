import GhostTheme
import GhostWire
import SwiftUI

/// The app's one screen tree: the welcome until a computer is paired, then the tabs; the pairing
/// sheet over either whenever a link arrives.
struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.colorScheme) private var systemScheme
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        @Bindable var model = model
        let style = GhostStyle.make(dark: model.look.dark ?? (systemScheme == .dark))
        Group {
            if model.computers.isEmpty {
                WelcomeView()
            } else {
                RootTabs()
            }
        }
        .modifier(LockGate())
        .ghostLook(style)
        // What acts is ink, as on the desktop, and so is what is chosen or on. The ghost's blue is
        // Send and what goes on or waits; as words it is a link, or what a row of a list does. Each
        // says so for itself.
        .tint(style.primary)
        .preferredColorScheme(model.look.dark == nil ? nil : style.scheme)
        .animation(.smooth(duration: 0.35), value: style)
        // The widgets wear the same look.
        .onChange(of: model.look) { model.scheduleSnapshot() }
        .fullScreenCover(isPresented: $model.scanning) {
            ScannerView().ghostLook(style)
        }
        .sheet(item: $model.proposed, onDismiss: { model.cancelPairing() }) { link in
            PairSheet(link: link)
                .ghostLook(style)
                // At the accessibility sizes half a screen holds little more than the question's
                // title, so the sheet opens whole.
                .presentationDetents(typeSize.isAccessibilitySize ? [.large] : [.medium, .large])
                .presentationBackground(style.raised)
                .interactiveDismissDisabled(model.pairing != nil && model.pairing?.isPaired == false)
        }
        .alert(
            "Not a Ghost code",
            isPresented: Binding(get: { model.notice != nil }, set: { if !$0 { model.notice = nil } })
        ) {
            Button("OK", role: .cancel) { model.notice = nil }
        } message: {
            Text(model.notice ?? "")
        }
    }
}
