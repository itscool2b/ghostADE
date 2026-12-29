import Foundation
import GhostTheme
public import SwiftUI

/// Something for a living ghost to do. Keep one in `@State`, hand it to the ghost, and call on it
/// what the ghost should do: every call is done once.
public struct GhostCue: Sendable, Equatable {
    enum Act: Sendable {
        case cheer, twirl, pop
    }

    private(set) var act: Act?
    private var count = 0

    public init() {}

    /// Glad for a moment: a hop, a turn, and its eyes curve up.
    public mutating func cheer() { say(.cheer) }

    /// Its magic twirl: twice round in a ribbon of its own, throwing off stars.
    public mutating func twirl() { say(.twirl) }

    /// Twirls out of the air in a burst of stars, and pops back in when the last star is out.
    public mutating func pop() { say(.pop) }

    private mutating func say(_ act: Act) {
        self.act = act
        count += 1
    }
}

/// The Ghost logo, alive (Ghost.tsx): the same flat shapes in the same colours, which float, ripple,
/// blink and look about, the cap on its head all the while. `GhostLife` says how and `GhostPose`
/// draws it.
///
/// It takes the logo's own proportion, and what it throws off in a trick flies past that without
/// moving anything. Under Reduce Motion it is the logo standing still, asleep or awake. Always
/// decorative: whatever shows it says what is going on in words.
public struct LivingGhost: View {
    private let mood: GhostMood
    private let cue: GhostCue
    private let calm: Bool

    @State private var spirit: Spirit
    /// Nothing about it changes for a while, so it asks for no frames.
    @State private var napping = false
    @Environment(\.ghostPalette) private var palette
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    /// A `calm` ghost neither floats nor ripples, and costs nothing between two blinks: for one in
    /// a drawing or beside somebody's work. One that is `arriving` is not there at first, and pops
    /// out of the air.
    public init(_ mood: GhostMood = .idle, cue: GhostCue = GhostCue(), calm: Bool = false, arriving: Bool = false) {
        self.mood = mood
        self.cue = cue
        self.calm = calm
        _spirit = State(initialValue: Spirit(arriving: arriving))
    }

    public var body: some View {
        Color.clear
            .aspectRatio(GhostLogo.aspectRatio, contentMode: .fit)
            .overlay {
                GeometryReader { area in
                    if reduceMotion {
                        GhostLogo(width: area.size.width, asleep: mood == .asleep)
                    } else {
                        alive(area.size)
                    }
                }
                .allowsHitTesting(false)
            }
            .accessibilityHidden(true)
    }

    /// How many times as large as the ghost what it is drawn on is, for its stars to fly over.
    private nonisolated static let reach: CGFloat = 2.5

    private func alive(_ size: CGSize) -> some View {
        let colors = palette
        let small = size.width <= GhostLogo.smallEyesMaxWidth
        return TimelineView(.animation(minimumInterval: 1.0 / 60, paused: napping)) { timeline in
            let moment = spirit.moment(at: timeline.date, mood: mood, calm: calm)
            Canvas { context, _ in
                Self.draw(moment, in: &context, size: size, small: small, colors: colors)
            }
            .onChange(of: timeline.date, initial: true) {
                if moment.rest > Spirit.nap { napping = true }
            }
        }
        .frame(width: size.width * Self.reach, height: size.height * Self.reach)
        .position(x: size.width / 2, y: size.height / 2)
        .onChange(of: mood) { napping = false }
        .onChange(of: calm) { napping = false }
        .onChange(of: cue) {
            spirit.hear(cue)
            napping = false
        }
        .task(id: napping) {
            guard napping else { return }
            try? await Task.sleep(for: .seconds(spirit.rest))
            if !Task.isCancelled { napping = false }
        }
    }

    /// Draws the ghost at a moment, `size` large, in the middle of a canvas `reach` times that.
    private nonisolated static func draw(
        _ moment: GhostMoment, in context: inout GraphicsContext, size: CGSize, small: Bool,
        colors: Palette
    ) {
        // What flies about it is in its own blue and in a deeper one.
        let blue = Color(colors.ghost)
        let deep = Color(colors.accentLine)
        let k = size.width / GhostLogoPaths.viewBox.width
        context.translateBy(x: size.width * (reach - 1) / 2, y: size.height * (reach - 1) / 2)
        context.scaleBy(x: k, y: k)
        let magic = moment.magic
        if !magic.behind.isEmpty { context.fill(SVGPathParser.path(magic.behind), with: .color(deep)) }
        if !magic.stars.isEmpty { context.fill(SVGPathParser.path(magic.stars), with: .color(blue)) }
        let stance = moment.stance
        // Edge on, or on its way out of the air, there is nothing of it to see.
        if !moment.gone && abs(stance.wide) > 0.001 && abs(stance.tall) > 0.001 {
            // It turns and stretches about the middle of its body.
            let middle = GhostPose.middle
            var body = context
            body.translateBy(x: middle.x, y: middle.y + stance.y)
            body.rotate(by: .degrees(stance.lean))
            body.scaleBy(x: stance.wide, y: stance.tall)
            body.translateBy(x: -middle.x, y: -middle.y)
            for (part, steps) in moment.pose.parts(small: small).layers where !steps.isEmpty {
                body.fill(SVGPathParser.path(steps), with: .color(Color(colors.color(of: part))))
            }
        }
        if !magic.before.isEmpty { context.fill(SVGPathParser.path(magic.before), with: .color(deep)) }
    }
}

/// A ghost's life from one frame to the next. It is a class SwiftUI does not watch, on purpose: the
/// timeline asks it for a moment, and what changes in it must not ask for another frame.
@MainActor
private final class Spirit {
    /// How long it must have nothing to do for a nap to be worth it, in seconds.
    static let nap = 0.1

    private var life = GhostLife(seed: .random(in: 1...10_000))
    private var moment = GhostMoment()
    private var last: Date?
    /// It popped out of the air, and comes back.
    private var returning = false

    init(arriving: Bool) {
        if arriving { life.appear() }
    }

    /// How many seconds nothing about it changes by itself.
    var rest: Double { moment.rest }

    func hear(_ cue: GhostCue) {
        switch cue.act {
        case .cheer: life.cheer()
        case .twirl: life.twirl()
        case .pop:
            life.vanish()
            returning = true
        case nil: break
        }
    }

    /// How it is at a time. Asked twice for the same one, it says the same.
    func moment(at time: Date, mood: GhostMood, calm: Bool) -> GhostMoment {
        life.mood = mood
        life.calm = calm
        guard let before = last else {
            last = time
            moment = life.step(0)
            return moment
        }
        var passed = time.timeIntervalSince(before)
        if passed <= 0 { return moment }
        last = time
        if moment.rest > Self.nap {
            // It slept through that, and goes on from here.
            life.skip(min(passed, moment.rest))
            passed = 1.0 / 60
        }
        moment = life.step(passed)
        if returning && moment.gone && moment.rest > 0 {
            returning = false
            life.appear()
            moment = life.step(0)
        }
        return moment
    }
}
