import SwiftUI
import UIKit

/// A chat's list, as its reader moves in it.
///
/// Whoever is at its end keeps the end in view as words arrive; nobody else is moved by them. What a
/// press opens comes under the line that was pressed, and that line stays where it was: the list goes
/// along only as far as it takes to show what opens, and never carries the line into the upper quarter
/// of what is seen, for from there on there is something to read, and more of it below. The rule and
/// its measures are the desktop's (`opening.ts`, `stick.ts`).
///
/// A field the keyboard writes into stays in view, with its question where there is room for it, and
/// nothing that arrives moves it: the rule of the phone's page (`remote.tsx`).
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

    /// A field of a card that asks, and where it stands in the list.
    final class Field {
        /// All of it: its question, what it is answered with and what is said about it.
        fileprivate(set) var part = CGRect.null
        /// What the keyboard writes into, where it does.
        fileprivate(set) var box = CGRect.null
    }

    /// What the keyboard writes into now, and the way from there.
    struct Writing {
        /// The card it is a field of, which has others to write into, or this one alone.
        let card: String
        let several: Bool
        let field: Field
        /// To the field before it and to the one after it, where there is one.
        let back, on: (() -> Void)?
        let done: () -> Void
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
    /// How far the list goes along with what opens, or up to the chat's start. SwiftUI animates it, the first
    /// in step with what opens.
    private(set) var gone: CGFloat = 0
    /// The list is on its way up to the chat's start.
    fileprivate private(set) var climb: Climb?
    private(set) var writing: Writing?
    /// Something to fill in is in view. It is often taller than that, and who is in the middle of it is not
    /// further up: over its fields there is no way back to offer.
    private(set) var asks = false
    @ObservationIgnored private var asking = Set<String>()
    /// The list is on its way to a field.
    @ObservationIgnored private var bringing: Task<Void, Never>?
    /// The agent is at work, and writes on at the end.
    @ObservationIgnored var working = false
    /// A finger scrolls the list, or what it set going does.
    @ObservationIgnored private var byHand = false
    /// Words came while a finger had the list, or VoiceOver.
    @ObservationIgnored private var missed = false
    /// How long the chat is: the list is no shorter than what is seen of it.
    @ObservationIgnored fileprivate var length: CGFloat = 0

    /// The list's own scroll view, which knows when something else scrolls it.
    @ObservationIgnored fileprivate weak var scroller: UIScrollView?
    @ObservationIgnored private var window: Window?
    /// How often the list has moved since it changed, or since it was sent to its end, and how often in a row
    /// it went up last.
    @ObservationIgnored private var moves = 0
    @ObservationIgnored private var rises = 0
    @ObservationIgnored private var turning: Turning?
    /// As much of `gone` as the list has come so far.
    @ObservationIgnored private var went: CGFloat = 0

    /// The list is at the chat's start since a moment ago, where a tap on the clock took it.
    @ObservationIgnored private var home: Home?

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

    /// The way up to the chat's start, and where it began.
    fileprivate struct Climb: Equatable {
        let id = UUID()
        let from: CGFloat
    }

    /// How long the list is kept at the chat's start, and how often it was brought back there.
    private struct Home {
        let until = ContinuousClock.now + .seconds(1)
        var times = 0
    }

    /// To the head of a part that closes from its foot: how far below the top of what is seen the head
    /// goes, where that top is on the screen, and the closing that is left to do.
    private struct Back {
        let head, top: CGFloat
        let close: () -> Void
    }

    /// How the list goes to its end, and up to its start. At once for whoever wants no motion, and for whoever
    /// has the screen read to them or moves by switches: SwiftUI takes up a glide again that something else
    /// broke off, and under words that come and come VoiceOver's cursor would not get away from the end.
    static var glide: Animation? {
        UIAccessibility.isReduceMotionEnabled || UIAccessibility.isVoiceOverRunning
            || UIAccessibility.isSwitchControlRunning ? nil : .smooth
    }

    func toEnd() {
        settle()
        halt()
        moves = 0
        holds = false
        follows = true
        position.scrollTo(edge: .bottom)
    }

    /// A tap on the clock takes the list to the chat's start. UIKit would, and SwiftUI bring it back to the end
    /// it was gliding to: so it goes there as it goes along with what opens.
    fileprivate func toTop() {
        guard climb == nil, let window, window.top > 0 else { return }
        halt()
        fold()
        turning = nil
        if gone != went { withTransaction(Self.atOnce) { gone = went } }
        climb = Climb(from: window.top - went)
        follows = false
        holds = true
        withTransaction(Self.atOnce) { position.scrollTo(y: window.top) }
    }

    /// The list stands still, and sets out. Asked for in the same moment as that, the way up is one jump.
    fileprivate func setOut() {
        guard let climb else { return }
        withAnimation(Self.glide, completionCriteria: .removed) { gone = -climb.from } completion: {
            guard self.climb?.id == climb.id else { return }
            if self.went != self.gone { self.go(self.gone) }
            Task {
                try? await Task.sleep(for: .milliseconds(60))
                guard self.climb?.id == climb.id else { return }
                self.stay()
                self.home = Home()
                if let window = self.window, !self.goesHome(from: window) { self.look(at: window) }
            }
        }
    }

    /// SwiftUI takes up now and then the glide to the end that the way up broke off, a moment after the list
    /// has come to the chat's start, and has it back at the end in one jump. Nobody asked for that: the list
    /// goes up again. Earlier messages that come in over the start push it down as well, and leave as much
    /// after what is seen as there was.
    private func goesHome(from now: Window, before: Window? = nil) -> Bool {
        let thrown = if let before { before.left - now.left > Self.near } else { now.left < now.height / 2 }
        guard let home, thrown, now.top > Self.near, !byHand, !taken, home.times < Self.after,
            ContinuousClock.now < home.until
        else { return false }
        self.home?.times += 1
        follows = false
        holds = true
        atEnd = now.total - now.height <= Self.near
        // Asked for the place it was sent to last SwiftUI stays where it is.
        withTransaction(Self.atOnce) { position.scrollTo(y: position.y == 0 ? 0.1 : 0) }
        return true
    }

    /// Ends the way up where the list is.
    private func stay() {
        settle()
        holds = false
        letGo()
    }

    /// The place the list was last sent to is not asked for any more: SwiftUI knows that of a finger alone.
    private func letGo() {
        if !position.isPositionedByUser { position.isPositionedByUser = true }
    }

    /// VoiceOver's cursor scrolls the list, to what is out of view. UIKit says the same of a way of the list's
    /// own, but there is none where nothing glides.
    private var taken: Bool { Self.glide == nil && scroller?.isScrollAnimating == true }

    /// Something came at the chat's end. Whoever follows it goes along, but not from under a finger, nor
    /// away from VoiceOver. A chat that `opens` is at its end at once: there is nothing to go along with, and on
    /// the way through all of a long one the list lost its end.
    func grew(opens: Bool = false) {
        missed = byHand || taken
        // The end the list was sent to last would hold it there in every frame that brings words.
        if taken { letGo() }
        if follows, !missed, writing == nil { withAnimation(opens ? nil : Self.glide) { toEnd() } }
    }

    /// Goes after words that came meanwhile.
    private func catchUp() {
        guard missed, !byHand, !taken else { return }
        missed = false
        if follows, writing == nil { withAnimation(Self.glide) { toEnd() } }
    }

    /// A finger took the list, or let go of it.
    fileprivate func touched(_ now: ScrollPhase) {
        let had = byHand
        byHand = now == .interacting || now == .decelerating
        if now == .tracking || byHand {
            home = nil
            if climb != nil { stay() }
        }
        if byHand { halt() }
        guard let window, had != byHand else { return catchUp() }
        if byHand {
            // What was opening goes on, and no longer takes the list along.
            guard let turning else { return }
            holds = turning.stayed
            settle()
            withTransaction(Self.atOnce) { position.scrollTo(y: window.top) }
        } else {
            catchUp()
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
        rises = still && now.top < before.top ? rises + 1 : 0
        if goesHome(from: now, before: before) { return }
        if let turning {
            if now.total > before.total { goAlong(with: turning, to: now.total) }
            return
        }
        if climb != nil {
            atEnd = now.left <= Self.near
            return
        }
        if let writing {
            atEnd = now.left <= Self.near
            if still, byHand, now.top != before.top { follows = atEnd }
            // Only the keyboard moves what is written in: into view, and at the chat's end with what comes after it.
            if now.covered > before.covered, !byHand {
                show(writing.field, in: now, from: follows ? now.total - now.height : now.top)
            }
            return
        }
        if bringing != nil {
            atEnd = now.left <= Self.near
            return
        }
        // A check can give a finished turn its final height after the first scroll to the end.
        // Correct only a measured gap that opened under a reader already at the very end.
        if follows, !holds, !working, !byHand, !taken, now.total > before.total,
           before.left <= Self.there, now.left > Self.there {
            return toEnd()
        }
        // The end's anchor follows the list's length and the screen's size, not what stands over its
        // foot. As that grows (a longer message, photos, the keyboard), an end in view stays in view.
        if follows, now.covered > before.covered {
            if !byHand { return toEnd() }
            missed = true
        }
        // Words that arrive, rows that come to their real height and the keyboard take nobody from the
        // end. Whoever scrolls up from it leaves it: with a finger, with VoiceOver, or with a keyboard's keys.
        // On its way down SwiftUI takes the list back by itself now and then, for one frame.
        let itself = moves <= Self.own || rises == 1 && scroller?.isScrollAnimating == true
        let leaves = rises > 0 && now.left > Self.near && (byHand || taken || !itself)
        if leaves || still && byHand && now.top != before.top { holds = false }
        look(at: now, leaving: leaves)
    }

    /// Reads off what is seen whether its reader is at the end.
    private func look(at window: Window, leaving: Bool = false) {
        if leaving {
            follows = false
            letGo()
        } else if window.left <= (holds ? Self.there : Self.near) {
            follows = true
            holds = false
        }
        atEnd = follows || window.left <= Self.near
    }

    /// The keyboard writes into a field of a card, or no longer does.
    func write(in now: Writing) {
        home = nil
        if writing == nil, let window {
            holds = true
            withTransaction(Self.atOnce) { position.scrollTo(y: window.top) }
        }
        writing = now
        bring(now.field)
    }

    func written(in card: String) {
        guard writing?.card == card else { return }
        writing = nil
        if bringing == nil { leave() }
    }

    /// Whether a card with something to fill in is in view.
    func shows(_ card: String, _ seen: Bool) {
        if seen { asking.insert(card) } else { asking.remove(card) }
        if asks == asking.isEmpty { asks = !asking.isEmpty }
    }

    /// Something in a card is about to change its height under a press, which keeps its place.
    func hold() {
        guard let window, turning == nil, climb == nil else { return }
        home = nil
        follows = false
        holds = true
        withTransaction(Self.atOnce) { position.scrollTo(y: window.top) }
    }

    /// Takes the list to a field. What is said at the fields and the keyboard have their places a moment later,
    /// and SwiftUI goes to what is written in by itself, without its question: so the list looks again.
    func bring(_ field: Field) {
        if writing == nil { hold() }
        bringing?.cancel()
        bringing = Task {
            for wait in [20, 330, 400] {
                try? await Task.sleep(for: .milliseconds(wait))
                guard !Task.isCancelled, let window else { return }
                show(field, in: window, from: window.top)
            }
            bringing = nil
            leave()
        }
    }

    /// Goes from `start` to where a field is in view with its question and what is said about it, or with as
    /// much of that as there is room for. The keyboard leaves less than half of the screen, and a form is often
    /// taller than that.
    private func show(_ field: Field, in window: Window, from start: CGFloat) {
        guard !field.part.isNull else { return }
        let head = CGRect(origin: field.part.origin, size: CGSize(width: 0, height: min(44, field.part.height)))
        var top = start
        for (box, room) in [(field.part, 12), (field.box.isNull ? head : field.box, 2)] as [(CGRect, CGFloat)] {
            top = min(box.minY - room, max(box.maxY + room - window.height, top))
        }
        top = max(0, top)
        guard abs(top - window.top) > 0.5 else { return }
        // Asked for the place it was sent to last SwiftUI stays, though something moved the list since.
        withAnimation(Self.glide) { position.scrollTo(y: position.y == top ? top + 0.1 : top) }
    }

    /// Nothing is written in any more, and no field gone to: whoever is at the end by then follows it.
    private func leave() {
        guard writing == nil, let window else { return }
        follows = false
        holds = false
        look(at: window)
    }

    /// Ends the way to a field where the list is, and lets it go from the chat's start.
    private func halt() {
        home = nil
        guard let way = bringing else { return }
        way.cancel()
        bringing = nil
        if writing == nil { holds = false }
    }

    /// Opens or closes what a line holds. `edge` is where the control stands: over what it opens, or at
    /// its foot, as "Show all" and "Fold the work" do.
    func turn(
        _ place: Place, opens: Bool, from edge: VerticalEdge, _ animation: Animation?, _ change: @escaping () -> Void
    ) {
        guard let window else { return withAnimation(animation, change) }
        halt()
        if climb != nil {
            climb = nil
            holds = false
        }
        // Another part that is about to close still does. And a press ends the way the list was on with what
        // opened before it: that may be the very part that closes now.
        if turning?.place !== place { fold() }
        if gone != went { withTransaction(Self.atOnce) { gone = went } }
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
        let top = Self.top(for: place.frame, head)
        guard abs(top - window.top) > 0.5 else { return fold() }
        withTransaction(Self.atOnce) { position.scrollTo(y: top) }
        Task {
            // Nothing more may be told of it: it closes where it is then.
            try? await Task.sleep(for: .milliseconds(80))
            if self.turning?.id == turning.id { fold() }
        }
    }

    /// Where the list begins with the head of a part that far below the top of what is seen: at the chat's
    /// start where there is not as much above it.
    private static func top(for part: CGRect, _ head: CGFloat) -> CGFloat { max(0, part.minY - head) }

    /// A part of the chat came to stand elsewhere, or to another height.
    fileprivate func placed(_ place: Place, _ stand: Stand) {
        place.stand = stand
        guard let turning, turning.place === place, let back = turning.back else { return }
        let top = Self.top(for: stand.frame, back.head)
        if abs(stand.seen - back.top - (stand.frame.minY - top)) <= 0.5 { return fold() }
        guard turning.times < Self.after else { return }
        // The rows above it, guessed until now, come to their real height as the list gets there.
        self.turning?.times += 1
        withTransaction(Self.atOnce) { position.scrollTo(y: top) }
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
        guard let from = climb?.from ?? turning?.from else { return }
        went = far
        withTransaction(Self.atOnce) { position.scrollTo(y: from + far) }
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
                return withAnimation(Self.glide == nil ? nil : turning.animation) { toEnd() }
            }
            look(at: window)
        }
    }

    private func settle() {
        fold()
        turning = nil
        if climb != nil { climb = nil }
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
            Color.clear.containerRelativeFrame(.vertical).background(Scroller(list: list))
            coordinateSpace(.named(ChatList.space))
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { list.length = $0 }
        }
    }

    /// All of a field of a card that asks: its question, what it is answered with, what is said about it.
    func part(of field: ChatList.Field) -> some View {
        onGeometryChange(for: CGRect.self) { $0.frame(in: .named(ChatList.space)) } action: { field.part = $0 }
    }

    /// What the keyboard writes into of that field.
    func box(of field: ChatList.Field) -> some View {
        onGeometryChange(for: CGRect.self) { $0.frame(in: .named(ChatList.space)) } action: { field.box = $0 }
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
            .onChange(of: list.climb) { list.setOut() }
            .overlay {
                VStack(spacing: 0) {
                    Clock(list: list).frame(height: 1)
                    Spacer(minLength: 0)
                }
                .ignoresSafeArea()
                .accessibilityHidden(true)
            }
    }
}

/// Hears a tap on the clock. UIKit asks the scroll view nearest to it that has left its own top: this one always
/// has, goes nowhere and tells the list, whose own scroll view stays out of it.
private struct Clock: UIViewRepresentable {
    let list: ChatList

    func makeUIView(context: Context) -> Taps {
        let taps = Taps()
        taps.list = list
        return taps
    }

    func updateUIView(_ taps: Taps, context: Context) {}

    final class Taps: UIScrollView, UIScrollViewDelegate {
        weak var list: ChatList?

        override init(frame: CGRect) {
            super.init(frame: frame)
            contentInsetAdjustmentBehavior = .never
            contentSize = CGSize(width: 1, height: 1000)
            contentOffset = CGPoint(x: 0, y: 500)
            accessibilityElementsHidden = true
            delegate = self
        }

        @available(*, unavailable)
        required init?(coder: NSCoder) { fatalError("made in code") }

        func scrollViewShouldScrollToTop(_ scrollView: UIScrollView) -> Bool {
            list?.toTop()
            return false
        }
    }
}

/// Stands in what a list's scroll view holds, and finds it.
private struct Scroller: UIViewRepresentable {
    let list: ChatList

    func makeUIView(context: Context) -> Finder {
        let finder = Finder()
        finder.list = list
        finder.isUserInteractionEnabled = false
        return finder
    }

    func updateUIView(_ finder: Finder, context: Context) {}

    final class Finder: UIView {
        weak var list: ChatList?

        override func didMoveToWindow() {
            super.didMoveToWindow()
            guard window != nil else { return }
            var above = superview
            while let one = above, !(one is UIScrollView) { above = one.superview }
            let scroller = above as? UIScrollView
            scroller?.scrollsToTop = false
            list?.scroller = scroller
        }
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
