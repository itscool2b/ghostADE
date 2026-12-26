import SwiftUI

/// A chat's list, as its reader moves in it.
///
/// Whoever is at its end keeps the end in view as words arrive; nobody else is moved by them. What a
/// press opens comes under the line that was pressed, and that line stays where it was: the list goes
/// along only as far as it takes to show what opens, and never carries the line into the upper quarter
/// of what is seen, for from there on there is something to read, and more of it below. The rule and
/// its measures are the desktop's (`opening.ts`).
@Observable
final class ChatList {
    /// The list's content, in which its lines say where they are.
    nonisolated static let space = "chat list"

    /// What is seen of the list, between its bars.
    nonisolated struct Window: Equatable {
        /// Where it begins and ends in the list.
        let top, bottom: CGFloat
        /// The whole list, seen or not.
        let total: CGFloat
        /// How much of the screen stands over the list's foot: the message box, the keyboard.
        let covered: CGFloat

        init(_ geometry: ScrollGeometry) {
            top = geometry.visibleRect.minY
            bottom = geometry.visibleRect.maxY
            total = geometry.contentSize.height
            covered = geometry.contentInsets.bottom
        }

        /// The end counts as in view this near to it.
        var atEnd: Bool { total - bottom <= 64 }
    }

    /// Where a line that opens stands in the list, with what it holds open.
    final class Place {
        var frame = CGRect.zero
        /// Its height as it opened.
        var closed: CGFloat = 0
    }

    var position = ScrollPosition(edge: .bottom)
    /// The end is in view, or was as something began to open: "Latest" waits until that has come to rest.
    private(set) var atEnd = true
    /// The end stays in view as the list grows.
    private(set) var follows = true
    /// Earlier messages come in at the list's top, over whoever reads there.
    private(set) var growsAtTop = false
    /// How far the list has gone along with what opens or closes. SwiftUI animates it in step with that.
    private(set) var gone: CGFloat = 0

    @ObservationIgnored private var window: Window?
    @ObservationIgnored private var turning: Turning?
    /// As much of `gone` as the list has come so far.
    @ObservationIgnored private var went: CGFloat = 0
    @ObservationIgnored private var loadsEarlier = false

    /// Something that opens or closes, as it stood when it was pressed.
    private struct Turning {
        let id = UUID()
        /// What was seen of the list.
        let window: Window
        /// Where the list began before it went along with anything.
        let from: CGFloat
        /// The line something opens under; nil where the list only holds still.
        let line: CGRect?
        let animation: Animation?
    }

    /// The end's anchor as the list changes its length: held to the end, or to nothing.
    var anchor: UnitPoint? { follows || growsAtTop ? .bottom : nil }

    func toEnd() {
        settle()
        follows = true
        position.scrollTo(edge: .bottom)
    }

    /// The list was scrolled, changed its length, or something came to stand over its foot.
    func moved(from before: Window, to now: Window) {
        window = now
        if growsAtTop, !loadsEarlier { growsAtTop = false }
        if let turning {
            if now.total > before.total { goAlong(with: turning, to: now.total) }
            return
        }
        // The anchor follows the list's length and the screen's size, not what stands over its foot. As
        // that grows (a longer message, photos, the keyboard), an end that was in view stays in view.
        let held = before.atEnd && now.covered > before.covered
        if held { toEnd() }
        atEnd = now.atEnd || held
        follows = atEnd
    }

    /// Whoever reads at the top as earlier messages come in stays at what they read.
    func earlier(_ loading: Bool) {
        loadsEarlier = loading
        if loading { growsAtTop = true }
    }

    /// Opens or closes what a line holds. `edge` is where the control stands: over what it opens, or at
    /// its foot, as "Show all" and "Fold the work" do.
    func turn(
        _ place: Place, opens: Bool, from edge: VerticalEdge, _ animation: Animation?, _ change: @escaping () -> Void
    ) {
        guard let window else { return withAnimation(animation, change) }
        let line = opens && edge == .top ? place.frame : nil
        let turning = Turning(window: window, from: window.top - went, line: line, animation: animation)
        self.turning = turning
        follows = false
        position.isPositionedByUser = true
        if opens { place.closed = place.frame.height }
        // Closed from its foot with its head out of view, what comes after stays under the finger.
        let back = !opens && edge == .bottom && place.frame.minY < window.top ? place.closed - place.frame.height : 0
        withAnimation(animation) {
            change()
            gone = back
        } completion: {
            self.rest(turning.id)
        }
    }

    /// What opened has its height: the list goes with it from here, if it must.
    private func goAlong(with turning: Turning, to total: CGFloat) {
        guard let line = turning.line else { return }
        let window = turning.window
        // So little after the line is a turn's last words and the space under them: they stay in view too.
        let below = window.total - line.maxY
        let end = below <= 96 ? total : total - below + 16
        let most = line.minY - window.top - (window.bottom - window.top) / 4
        let far = min(end - window.bottom, most) + window.top - turning.from
        if far > gone { withAnimation(turning.animation) { gone = far } }
    }

    /// Goes as far as the animation has come.
    fileprivate func go(_ far: CGFloat) {
        guard let turning else { return }
        went = far
        withTransaction(Self.atOnce) { position.scrollTo(y: turning.from + far) }
    }

    /// What was pressed has come to rest.
    private func rest(_ id: UUID) {
        guard turning?.id == id else { return }
        settle()
        guard let window else { return }
        atEnd = window.atEnd
        follows = atEnd
    }

    private func settle() {
        turning = nil
        went = 0
        withTransaction(Self.atOnce) { gone = 0 }
    }

    private static var atOnce: Transaction {
        var transaction = Transaction()
        transaction.disablesAnimations = true
        return transaction
    }
}

extension View {
    /// A scroll view that holds a chat.
    func scrolls(_ list: ChatList) -> some View { modifier(ChatScroll(list: list)) }

    /// The part of a chat that opens and closes, the line that is pressed with what it holds.
    func unfolds(_ one: Unfolds) -> some View {
        onGeometryChange(for: CGRect.self) { $0.frame(in: .named(ChatList.space)) } action: { one.place.frame = $0 }
    }
}

private struct ChatScroll: ViewModifier {
    @Bindable var list: ChatList

    func body(content: Content) -> some View {
        content
            .environment(list)
            .scrollPosition($list.position)
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(list.anchor, for: .sizeChanges)
            .onScrollGeometryChange(for: ChatList.Window.self, of: ChatList.Window.init) { list.moved(from: $0, to: $1) }
            .modifier(GoingAlong(far: list.gone, go: list.go))
    }
}

/// Tells how far an animated distance has come, in every frame of it.
private struct GoingAlong: ViewModifier, Animatable {
    var far: CGFloat
    let go: (CGFloat) -> Void

    var animatableData: CGFloat {
        get { far }
        set { far = newValue }
    }

    func body(content: Content) -> some View {
        content.onChange(of: far) { go(far) }
    }
}

/// Whether something in a chat is open: `@Unfolds private var open`. `$open.toggle()` opens or closes it
/// as the chat's list does, and the part that opens wears `.unfolds($open)` to say where it stands.
@propertyWrapper
struct Unfolds: DynamicProperty {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(ChatList.self) private var list: ChatList?
    @State private var open = false
    @State fileprivate var place = ChatList.Place()

    var wrappedValue: Bool { open }
    var projectedValue: Unfolds { self }

    func toggle(from edge: VerticalEdge = .top) {
        let animation: Animation? = reduceMotion ? nil : .snappy
        guard let list else { return withAnimation(animation) { open.toggle() } }
        list.turn(place, opens: !open, from: edge, animation) { open.toggle() }
    }
}
