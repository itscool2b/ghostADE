import SwiftUI

/// A chat's list, as its reader moves in it.
///
/// Whoever is at its end keeps the end in view as words arrive; nobody else is moved by them. What a
/// press opens comes under the line that was pressed, and that line stays where it was: the list goes
/// along only as far as it takes to show what opens, and never carries the line into the upper quarter
/// of what is seen, for from there on there is something to read, and more of it below. The rule and
/// its measures are the desktop's (`opening.ts`, `stick.ts`).
@Observable
final class ChatList {
    /// The list's content, in which its lines say where they are.
    nonisolated static let space = "chat list"

    /// What is seen of the list, between its bars.
    nonisolated struct Window: Equatable {
        /// Where it begins in the list.
        let top: CGFloat
        let height: CGFloat
        /// The whole list, seen or not.
        let total: CGFloat
        /// How much of the screen stands over the list's foot: the message box, the keyboard.
        let covered: CGFloat

        init(_ geometry: ScrollGeometry) {
            // Not `visibleRect`, which reaches under the bars.
            top = geometry.contentOffset.y + geometry.contentInsets.top
            height = geometry.containerSize.height
            total = geometry.contentSize.height
            covered = geometry.contentInsets.bottom
        }

        var bottom: CGFloat { top + height }
        /// How much of the list comes after what is seen.
        var left: CGFloat { total - bottom }
    }

    /// Where a line that opens stands, with what it holds open.
    nonisolated struct Stand: Equatable {
        /// In the list.
        var frame = CGRect.zero
        /// Where its top is on the screen, in the measure `frame` is in; told only of what is open.
        var seen: CGFloat = 0
    }

    final class Place {
        fileprivate(set) var stand = Stand()
        /// How high the part was before it opened.
        fileprivate(set) var closed: CGFloat = 0
        var frame: CGRect { stand.frame }
    }

    /// Whoever scrolls this near to the end follows it, and has no way back to it to be offered.
    private static let near: CGFloat = 64
    /// Nearer than this is at the end. SwiftUI leaves a list that follows its end up to three points
    /// short of it, and nothing that opens is this small.
    private static let there: CGFloat = 8
    /// So often SwiftUI moves a list that changed without anybody's doing: to its new end, back to where
    /// it stood, and only then on its way there.
    private static let own = 3
    /// So often the list goes after rows that come to their real height as it gets to them.
    private static let after = 12

    private(set) var position = ScrollPosition(edge: .bottom)
    /// The end is in view or close by, or was as something began to open: "Latest" waits until that has
    /// come to rest.
    private(set) var atEnd = true
    /// Its reader follows the end.
    private(set) var follows = true
    /// The list keeps its place as it grows: something in it opens or closes, or its reader has opened
    /// something at the end and gone nowhere since. The end is theirs again once all of it is in view.
    private(set) var holds = false
    /// How far the list goes along with what opens. SwiftUI animates it in step with that.
    private(set) var gone: CGFloat = 0
    /// The agent is at work, and writes on at the end.
    @ObservationIgnored var working = false
    /// A finger scrolls the list, or what it set going does.
    @ObservationIgnored private var byHand = false
    /// How the list goes along with words, and whether some came while a finger had it.
    @ObservationIgnored private var glide: Animation?
    @ObservationIgnored private var missed = false
    /// How long the chat is: the list is no shorter than what is seen of it.
    @ObservationIgnored fileprivate var length: CGFloat = 0

    @ObservationIgnored private var window: Window?
    /// How often the list has moved since it changed, or since it was sent to its end.
    @ObservationIgnored private var moves = 0
    @ObservationIgnored private var turning: Turning?
    /// As much of `gone` as the list has come so far.
    @ObservationIgnored private var went: CGFloat = 0

    /// Something that opens or closes, as it stood when it was pressed.
    private struct Turning {
        let id = UUID()
        let place: Place
        /// Where the part stood, its line first.
        let line: CGRect
        /// Something opens under the line, and the list may go along with it.
        let along: Bool
        /// Where the list goes before the part closes, and how often it went.
        var back: Back?
        var times = 0
        /// How long the chat was.
        let length: CGFloat
        /// What was seen of the list.
        let window: Window
        /// Its reader followed the end, or has only opened things there since.
        let followed, stayed: Bool
        /// Where the list began before it went along with anything.
        let from: CGFloat
        let animation: Animation?
    }

    /// To the head of a part that closes from its foot: how far below the top of what is seen the head
    /// goes, where that top is on the screen, and the closing that is left to do.
    private struct Back {
        let head, top: CGFloat
        let close: () -> Void
    }

    func toEnd() {
        settle()
        moves = 0
        holds = false
        follows = true
        position.scrollTo(edge: .bottom)
    }

    /// Something came at the chat's end. Whoever follows it goes along, but not from under a finger.
    func grew(_ animation: Animation?) {
        glide = animation
        missed = byHand
        if follows, !byHand { withAnimation(animation) { toEnd() } }
    }

    /// A finger took the list, or let go of it.
    fileprivate func touched(_ now: ScrollPhase) {
        let had = byHand
        byHand = now == .interacting || now == .decelerating
        guard let window, had != byHand else { return }
        if byHand {
            // What was opening goes on, and no longer takes the list along.
            guard let turning else { return }
            holds = turning.stayed
            settle()
            withTransaction(Self.atOnce) { position.scrollTo(y: window.top) }
        } else if missed {
            missed = false
            if follows { withAnimation(glide) { toEnd() } }
        }
    }

    /// SwiftUI says where the list is each time it has gone there. That a person moved it is all that is
    /// news in that: taken for a change, the rest made SwiftUI ask and say again, on iOS 26 now and then
    /// without end, and the app stood still.
    fileprivate func told(_ position: ScrollPosition) {
        if position.isPositionedByUser, !self.position.isPositionedByUser { self.position = position }
    }

    /// The list was scrolled, changed its length, or something came to stand over its foot.
    func moved(from before: Window, to now: Window) {
        window = now
        let still = (before.height, before.total, before.covered) == (now.height, now.total, now.covered)
        moves = still ? moves + 1 : 0
        if let turning {
            if now.total > before.total { goAlong(with: turning, to: now.total) }
            return
        }
        // The end's anchor follows the list's length and the screen's size, not what stands over its
        // foot. As that grows (a longer message, photos, the keyboard), an end in view stays in view.
        if follows, now.covered > before.covered {
            if !byHand { return toEnd() }
            missed = true
        }
        // Words that arrive, rows that come to their real height and the keyboard take nobody from the
        // end. Whoever scrolls up from it leaves it: with a finger, with VoiceOver, or by a tap on the clock.
        let leaves = still && now.top < before.top && now.left > Self.near && (byHand || moves > Self.own)
        if leaves || still && byHand && now.top != before.top { holds = false }
        look(at: now, leaving: leaves)
    }

    /// Reads off what is seen whether its reader is at the end.
    private func look(at window: Window, leaving: Bool = false) {
        if leaving {
            follows = false
            // The end it was last sent to is not asked for any more: SwiftUI knows that of a finger alone.
            if !position.isPositionedByUser { position.isPositionedByUser = true }
        } else if window.left <= (holds ? Self.there : Self.near) {
            follows = true
            holds = false
        }
        atEnd = follows || window.left <= Self.near
    }

    /// Opens or closes what a line holds. `edge` is where the control stands: over what it opens, or at
    /// its foot, as "Show all" and "Fold the work" do.
    func turn(
        _ place: Place, opens: Bool, from edge: VerticalEdge, _ animation: Animation?, _ change: @escaping () -> Void
    ) {
        guard let window else { return withAnimation(animation, change) }
        // Another part that is about to close still does.
        if turning?.place !== place { fold() }
        if opens { place.closed = place.frame.height }
        let away = !opens && edge == .bottom && place.closed > 0 && place.frame.minY < window.top
        let turning = Turning(
            place: place, line: place.frame, along: opens && edge == .top, length: length,
            window: window, followed: follows, stayed: follows || turning?.stayed ?? holds,
            from: window.top - went, animation: away ? nil : animation)
        self.turning = turning
        follows = false
        holds = true
        // Sent to the end last, SwiftUI goes on to it now and then as the list grows, whatever the anchor
        // says. So it is sent to where it stands.
        withTransaction(Self.atOnce) { position.scrollTo(y: window.top) }
        guard away else {
            return withAnimation(animation, completionCriteria: .removed, change) { self.rest(turning.id) }
        }
        // Closed from its foot with its head out of view, what comes after it stays under the finger. How high
        // the rows above it are SwiftUI only guesses, and it guesses anew as a part of many screens closes:
        // sent to where it has to be by then, a list lands elsewhere, on iOS 26 now and then on nothing. So it
        // goes back to the head first, to where that will stand, and the part closes under it, all at once.
        let head = place.frame.maxY - place.closed - window.top
        self.turning?.back = Back(head: head, top: place.stand.seen - (place.frame.minY - window.top), close: change)
        withTransaction(Self.atOnce) { position.scrollTo(y: place.frame.minY - head) }
        Task {
            // There may not be as much above it: it closes where it is then.
            try? await Task.sleep(for: .milliseconds(80))
            if self.turning?.id == turning.id { fold() }
        }
    }

    /// A part of the chat came to stand elsewhere, or to another height.
    fileprivate func placed(_ place: Place, _ stand: Stand) {
        place.stand = stand
        guard let turning, turning.place === place, let back = turning.back else { return }
        if abs(stand.seen - back.top - back.head) <= 0.5 { return fold() }
        guard turning.times < Self.after else { return }
        // The rows above it, guessed until now, come to their real height as the list gets there.
        self.turning?.times += 1
        withTransaction(Self.atOnce) { position.scrollTo(y: stand.frame.minY - back.head) }
    }

    /// Closes the part to whose head the list went back.
    private func fold() {
        guard let turning, let back = turning.back else { return }
        self.turning?.back = nil
        withTransaction(Self.atOnce, back.close)
        Task { rest(turning.id) }
    }

    /// What opened has its height: the list goes with it from here, if it must.
    private func goAlong(with turning: Turning, to total: CGFloat) {
        let line = turning.line, window = turning.window
        // Nobody sees a line below what is seen, though VoiceOver may press it.
        guard turning.along, line.minY < window.bottom else { return }
        let below = turning.length - line.maxY
        // So little after the line is a turn's last words and the space under them: they stay in view too.
        // And whoever follows an agent at work goes on doing so past something small.
        let small: CGFloat = 96
        let last = turning.followed && (below <= small || working && total - turning.length <= small)
        let end = last ? total : total - below + 16
        let most = line.minY - window.top - window.height / 4
        let far = min(end - window.bottom, most) + window.top - turning.from
        if far > gone { withAnimation(turning.animation) { gone = far } }
    }

    /// Goes as far as the animation has come.
    fileprivate func go(_ far: CGFloat) {
        guard let turning else { return }
        went = far
        withTransaction(Self.atOnce) { position.scrollTo(y: turning.from + far) }
    }

    /// What was pressed has come to rest. Where the list stands with it is told a moment later.
    private func rest(_ id: UUID) {
        guard turning?.id == id else { return }
        if went != gone { go(gone) }
        Task {
            try? await Task.sleep(for: .milliseconds(60))
            guard let turning, turning.id == id, let window else { return }
            settle()
            holds = turning.stayed
            // Words may have arrived meanwhile, or the keyboard come up, over an end that would be in view.
            // What the chat holds after the part tells of words. All of its length does not: that is a guess
            // as long as there are rows nobody has seen.
            let turned = turning.place.frame.maxY - turning.line.maxY
            let since = max(0, length - turning.length - turned) + max(0, window.covered - turning.window.covered)
            if holds, since > 0, window.left - since <= Self.there {
                return withAnimation(turning.animation) { toEnd() }
            }
            look(at: window)
        }
    }

    private func settle() {
        fold()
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

    /// What a chat's list holds. It begins at the top of what is seen and fills it, however short it is:
    /// so nothing in it moves while there is room under it, and the list's end is where it always is as
    /// the first long answer comes. (On iOS 26 it does not grow as the tab bar goes away, and is that
    /// much shorter than what is seen.)
    func listed(in list: ChatList) -> some View {
        ZStack(alignment: .top) {
            Color.clear.containerRelativeFrame(.vertical)
            coordinateSpace(.named(ChatList.space))
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { list.length = $0 }
        }
    }

    /// The part of a chat that opens and closes, the line that is pressed with what it holds.
    func unfolds(_ one: Unfolds) -> some View {
        let open = one.wrappedValue
        return onGeometryChange(for: ChatList.Stand.self) {
            ChatList.Stand(
                frame: $0.frame(in: .named(ChatList.space)),
                seen: open ? $0.frame(in: .scrollView(axis: .vertical)).minY : 0)
        } action: {
            if let list = one.list { list.placed(one.place, $0) } else { one.place.stand = $0 }
        }
    }
}

private struct ChatScroll: ViewModifier {
    let list: ChatList

    func body(content: Content) -> some View {
        content
            .environment(list)
            .scrollPosition(Binding(get: { list.position }, set: { list.told($0) }))
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(.top, for: .alignment)
            .defaultScrollAnchor(list.holds ? nil : .bottom, for: .sizeChanges)
            .onScrollPhaseChange { list.touched($1) }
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
    @Environment(ChatList.self) fileprivate var list: ChatList?
    @State private var open = false
    @State fileprivate var place = ChatList.Place()

    var wrappedValue: Bool { open }
    var projectedValue: Unfolds { self }

    func toggle(from edge: VerticalEdge = .top) {
        // Not `.snappy`, which swings past its end: the foot of the chat swings with it, and the list
        // would stay as much too high.
        let animation: Animation? = reduceMotion ? nil : .smooth(duration: 0.35)
        guard let list else { return withAnimation(animation) { open.toggle() } }
        list.turn(place, opens: !open, from: edge, animation) { open.toggle() }
    }
}
