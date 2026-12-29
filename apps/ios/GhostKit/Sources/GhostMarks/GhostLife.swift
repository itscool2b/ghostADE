import Foundation

/// What a ghost is up to.
public enum GhostMood: String, CaseIterable, Sendable {
    /// It floats and looks about.
    case idle
    /// It bobs a little quicker: something is on its way.
    case wait
    /// It has its eyes shut.
    case asleep
}

/// The ghost's three tricks.
enum GhostTrick: String, CaseIterable, Sendable {
    /// Spins round twice in a ribbon of its own and comes to rest where it was.
    case twirl
    /// Twirls away into nothing, in a burst of stars.
    case vanish
    /// Pops out of nothing in a burst of stars, still turning, and settles.
    case appear

    /// How long it takes, in seconds.
    var seconds: Double {
        switch self {
        case .twirl: 1.5
        case .vanish: 0.78
        case .appear: 1.15
        }
    }
}

/// How the ghost hangs in the air: in the logo's own units, degrees and shares of its size.
struct GhostStance: Sendable, Equatable {
    var y = 0.0
    var lean = 0.0
    var wide = 1.0
    var tall = 1.0
}

/// The ghost at a moment: all there is to draw.
struct GhostMoment: Sendable, Equatable {
    var pose = GhostPose.rest
    var stance = GhostStance()
    /// The ribbon and the stars about it, while there are any.
    var magic = GhostMagic()
    /// It has popped out of the air: there is nothing of it to draw.
    var gone = false
    /// Something quick is going on.
    var quick = false
    /// How many seconds nothing about it will change by itself: until the next blink or glance, for
    /// a calm ghost that has settled. 0 for one that floats, which is never quite still.
    var rest = 0.0
}

/// How the ghost behaves, without a screen: it hears what to be glad about and answers with its pose
/// (`GhostPose`) and how it hangs in the air, a moment at a time. `LivingGhost` draws it.
///
/// It floats, its hem ripples, it glances about and blinks when it likes. It has a trick, too: it
/// twirls, and at the end of a twirl it can pop out of the air or into it, with a ribbon round it
/// and a burst of stars (`GhostMagic`). Everything goes through a spring or an easing, so nothing it
/// does can jump.
///
/// It is the desktop's ghostLife.ts, number for number (`GhostGoldens`), without what only the
/// desktop's ghost does: following a pointer and being carried across the window.
struct GhostLife: Sendable {
    /// `idle` floats and looks about, `wait` bobs a little quicker, `asleep` has its eyes shut.
    var mood = GhostMood.idle
    /// It neither floats nor ripples, and only looks and blinks.
    var calm = false
    /// Out of the air altogether, until it appears again.
    private(set) var gone = false

    private var state: UInt32
    private var clock = 0.0
    /// The wave's own clock.
    private var wave = 0.0
    private var glance = 0
    private var nextGlance = 0.0
    private var nextBlink = 0.0
    private var blinkAt = -Double.infinity
    private var cheerAt = -Double.infinity
    private var trick: GhostTrick?
    private var trickAt = 0.0
    private var sparks: [GhostMagic.Spark] = []
    /// How far round it is turned, and how far out that has thrown its hem.
    private var round = 0.0
    private var flare = 0.0
    private var eyes = Pair(0, 0)
    private var ripple = 0.0
    private var drowsy = 0.0
    private var glad = 0.0
    /// It stays pleased with a trick for a moment after it.
    private var gladUntil = -Double.infinity
    private var lean = Spring()
    private var give = Spring()

    private struct Spring: Sendable {
        var at = 0.0
        var speed = 0.0

        /// Moves on. Stepped finely, so a long frame cannot make it fly apart.
        mutating func move(to: Double, stiff: Double, damp: Double, passed: Double) {
            var left = passed
            while left > 0 {
                let dt = min(left, 1.0 / 240)
                speed += ((to - at) * stiff - speed * damp) * dt
                at += speed * dt
                left -= dt
            }
        }

        func settled(near: Double) -> Bool {
            abs(at) < near && abs(speed) < near * 12
        }
    }

    /// What it glances at when nothing asks for its attention.
    private static let glances = [
        Pair(0, 0), Pair(-0.7, 0.2), Pair(0, 0), Pair(0.75, 0.15), Pair(0.15, -0.35), Pair(0, 0.1),
    ]
    /// How long a blink and a cheer take, in seconds.
    private static let blink = 0.19
    private static let cheering = 1.1
    /// Once round, and how fast it turns, in radians a second, when its hem is all the way out.
    private static let once = 2 * Double.pi
    private static let spun = 12.0
    /// The share of a trick after which it is set down.
    private static let landing = 0.74
    /// Where it is when nothing is left of it, for its stars to fly from.
    private static let vanished = GhostPose.middle - Pair(0, 150)

    /// Two ghosts of different seeds never move in step.
    init(seed: Int = 1) {
        let start = UInt32(truncatingIfNeeded: seed &* 2_654_435_761)
        state = start == 0 ? 1 : start
        wave = chance() * 6
        nextGlance = 1.6 + chance() * 2
        nextBlink = 1.2 + chance() * 3
    }

    private mutating func chance() -> Double {
        state = state &* 1_664_525 &+ 1_013_904_223
        return Double(state) / 4_294_967_296
    }

    /// A share of the way toward something, the same however long the frames are.
    private static func toward(_ from: Double, _ to: Double, _ rate: Double, _ passed: Double) -> Double {
        from + (to - from) * (1 - exp(-rate * passed))
    }

    /// Rests on nothing instead of a hair beside it, so a ghost at rest is the logo again.
    private static func tidy(_ value: Double) -> Double {
        abs(value) < 0.0005 ? 0 : value
    }

    // MARK: What it is told

    /// Glad for a moment: a hop, a turn, and its eyes curve up.
    mutating func cheer() {
        if clock > cheerAt + Self.cheering && trick == nil && !gone { cheerAt = clock }
    }

    mutating func twirl() {
        if trick != nil || gone { return }
        start(.twirl)
        for i in 0..<9 { shed(after: 0.4 + Double(i) * 0.08, side: i % 2 == 1 ? -1 : 1) }
    }

    mutating func vanish() {
        if gone || trick == .vanish { return }
        start(.vanish)
        burst(from: Self.vanished, many: 11, hard: 2100, late: GhostTrick.vanish.seconds - 0.05, wide: 90)
    }

    mutating func appear() {
        gone = false
        cheerAt = -Double.infinity
        start(.appear)
        // A glint first, where it is about to be.
        let middle = GhostPose.middle
        sparks.append(
            GhostMagic.Spark(
                born: clock, lives: 0.4, from: middle, speed: Pair(0, -200), size: 330, spin: 3.4, dot: false,
                pale: false))
        burst(from: middle, many: 12, hard: 2000, late: 0.17, wide: 330)
    }

    /// Time went by with nothing drawn, while it was at rest.
    mutating func skip(_ seconds: Double) {
        clock += seconds
    }

    private mutating func start(_ name: GhostTrick) {
        trick = name
        trickAt = clock
        round = 0
    }

    /// Throws stars and dots out all round a point of the ghost, from `wide` away from it.
    private mutating func burst(from: Pair, many: Int, hard: Double, late: Double, wide: Double) {
        let lean = chance() * Self.once
        for i in 0..<many {
            let angle = lean + (Double(i) + chance() * 0.6) / Double(many) * Self.once
            let speed = hard * (0.62 + chance() * 0.6)
            let dot = i % 3 == 2
            let born = clock + late + chance() * 0.05
            let lives = 0.5 + chance() * 0.45
            let size = (dot ? 34.0 : 128.0) * (0.65 + chance() * 0.65)
            let spin = (chance() - 0.5) * 5
            let across = sin(angle)
            let up = cos(angle)
            sparks.append(
                GhostMagic.Spark(
                    born: born, lives: lives,
                    from: Pair(from.x + across * wide, from.y - up * wide),
                    speed: Pair(across * speed, -up * speed - hard * 0.12),
                    size: size, spin: spin, dot: dot, pale: i % 2 == 0))
        }
    }

    /// Throws one off the hem on the side that is coming round.
    private mutating func shed(after: Double, side: Double) {
        let lives = 0.55 + chance() * 0.35
        let fromX = 570 + side * (400 + chance() * 90)
        let fromY = 440 + chance() * 420
        let speedX = side * (900 + chance() * 1100)
        let speedY = -(200 + chance() * 1500)
        let size = 104 * (0.6 + chance() * 0.7)
        let spin = side * (2 + chance() * 3)
        sparks.append(
            GhostMagic.Spark(
                born: clock + after, lives: lives, from: Pair(fromX, fromY), speed: Pair(speedX, speedY),
                size: size, spin: spin, dot: false, pale: sparks.count % 2 == 0))
    }

    // MARK: A moment on

    /// Where a trick has it: how far round it is, how big it is meanwhile, and how high.
    private struct Turned {
        var round = 0.0
        var wide = 1.0
        var tall = 1.0
        var high = 0.0
    }

    /// Each trick as a function of how far into it it is, from 0 to 1.
    private static func turned(_ trick: GhostTrick, _ k: Double) -> Turned {
        switch trick {
        case .twirl:
            // Winds up, spins round twice a little too far, and comes back to looking ahead.
            let wind = Ease.smooth(Ease.share(k, 0, 0.15))
            let spin = Ease.smooth(pow(Ease.share(k, 0.15, 0.8), 0.88))
            let back = Ease.smooth(Ease.share(k, 0.8, 1))
            let up = Ease.hump(k, 0.12, 0.42, 0.5, 0.8)
            let wound = -0.55 * wind * (1 - spin)
            let broad = 0.05 * wind * (1 - up) * (1 - spin)
            let low = 0.09 * wind * (1 - Ease.share(k, 0.15, 0.3))
            let spun = (2 * once + 0.24) * spin
            return Turned(
                round: wound + spun - 0.24 * back,
                wide: 1 + broad - 0.03 * up,
                tall: 1 - low + 0.07 * up,
                high: 120 * up)
        case .vanish:
            // Winds up, spins ever faster, and is drawn up into a line and gone.
            let wind = Ease.smooth(Ease.share(k, 0, 0.2))
            let spin = Ease.share(k, 0.2, 1)
            let thin = Ease.share(k, 0.52, 1)
            let last = Ease.share(k, 0.86, 1)
            let low = 1 - 0.11 * wind * (1 - Ease.share(k, 0.2, 0.36))
            let long = 1 + 0.42 * Ease.smooth(spin)
            let spun = (2.25 * once + 0.55) * spin * spin
            let broad = 1 + 0.06 * wind * (1 - spin)
            let left = 1 - pow(thin, 2.2)
            return Turned(
                round: spun - 0.55 * wind,
                wide: broad * left,
                tall: low * long * (1 - last * last),
                high: 150 * spin * spin)
        case .appear:
            // Bursts out bigger than it is, still turning, slows down and settles.
            let out = Ease.share(k, 0.1, 0.5)
            let o = out - 1
            let over = 1 + 2.4 * o * o * o
            let big = out == 0 ? 0 : over + 1.4 * o * o
            let left = 1 - Ease.share(k, 0.1, 0.94)
            return Turned(
                round: -2 * once * left * left * left,
                wide: big,
                tall: Ease.mix(1.25, 1, Ease.smooth(out)) * big,
                high: 110 * Ease.hump(k, 0.1, 0.3, 0.42, 0.76))
        }
    }

    /// The ribbon while a trick turns it, and every star that is still about.
    private func magic() -> GhostMagic {
        var magic = GhostMagic()
        if let trick {
            let k = (clock - trickAt) / trick.seconds
            // It comes out of the wind-up, runs as long as the turn is quick, and is drawn in after.
            let much = trick == .appear
                ? Ease.hump(k, 0.06, 0.2, 0.44, 0.86)
                : Ease.hump(k, 0.14, 0.4, 0.6, 0.94)
            magic.addRibbon(turn: round + 0.9, long: 3.9 * much, thick: 62 * much)
        }
        magic.add(sparks, clock: clock)
        return magic
    }

    /// Lives on for some seconds, and answers with how it is by then.
    mutating func step(_ passed: Double) -> GhostMoment {
        let dt = max(0, min(0.1, passed))
        clock += dt
        let haste = mood == .wait ? 1.35 : 1.0
        let ease = mood == .asleep ? 0.6 : 1.0
        wave += dt * haste * ease

        // Its eyes: about, as it likes.
        if clock > nextGlance {
            glance = Int((chance() * Double(Self.glances.count)).rounded(.down))
            nextGlance = clock + 1.8 + chance() * 3
        }
        let ahead = mood == .asleep ? Pair(0, 0) : Self.glances[glance]
        let was = eyes
        eyes = Pair(Self.toward(eyes.x, ahead.x, 6, dt), Self.toward(eyes.y, ahead.y, 6, dt))
        let looking = hypot(eyes.x - was.x, eyes.y - was.y)

        if clock > nextBlink {
            blinkAt = clock
            // Now and then twice.
            nextBlink = clock + (chance() < 0.24 ? 0.3 : 2.4 + chance() * 3.6)
        }
        let lid = (clock - blinkAt) / Self.blink
        let blink = lid >= 0 && lid < 1 ? pow(sin(Double.pi * lid), 0.7) : 0

        // Its tricks, and a cheer.
        let before = round
        let cheer = (clock - cheerAt) / Self.cheering
        let cheering = cheer >= 0 && cheer < 1
        var turned = Turned()
        if let name = trick {
            let k = min(1, (clock - trickAt) / name.seconds)
            let wasAt = (k * name.seconds - dt) / name.seconds
            turned = Self.turned(name, k)
            round = turned.round
            if name != .vanish && wasAt <= Self.landing && k > Self.landing { give.speed += 2.6 }
            if k == 1 {
                gone = name == .vanish
                trick = nil
                round = 0
            }
        } else {
            round = cheering ? Self.once * Ease.smooth((cheer - 0.08) / 0.6) : 0
        }
        if round >= Self.once && trick == nil { round = 0 }
        // Its hem is thrown out as fast as it turns, and takes longer to come down again.
        let spinning = trick != nil || cheering
        let spun = spinning ? min(1, abs(round - before) / max(dt, 1e-4) / Self.spun) : 0
        flare = Self.toward(flare, spun, spun > flare ? 13 : 7.5, dt)
        if flare < 0.004 && spun == 0 { flare = 0 }
        let now = clock
        sparks.removeAll { now >= $0.born + $0.lives }
        let hop = cheering ? pow(sin(Double.pi * min(1, cheer / 0.72)), 0.9) : 0
        if cheering && cheer > 0.7 && cheer - dt / Self.cheering <= 0.7 { give.speed += 3.2 }
        let dozing = mood == .asleep ? 1.0 : 0.0
        drowsy = Self.toward(drowsy, dozing, 3, dt)
        let pleased = trick != nil ? clock - trickAt > 0.3 : clock < gladUntil
        if trick != nil { gladUntil = clock + 0.5 }
        glad = Self.toward(glad, (cheering && cheer < 0.86) || pleased ? 1 : 0, 16, dt)

        ripple = Self.toward(ripple, calm ? 0 : mood == .asleep ? 0.55 : 1, 3.4, dt)
        lean.move(to: calm ? 0 : 2 * sin(clock * 0.8 + 0.6), stiff: 150, damp: 17, passed: dt)
        give.move(to: 0, stiff: 330, damp: 15, passed: dt)

        let float = calm ? 0 : sin(clock * (mood == .wait ? 2.5 : 1.35))
        let squash = max(-0.2, min(0.24, give.at))
        // Falling asleep its eyes close to a line, which then curves down and stays; no blinks there.
        let shut = max(blink * (1 - drowsy), sin(Double.pi * drowsy)) * (1 - glad)
        let magical = spinning || !sparks.isEmpty || flare > 0
        let looksAlive = blink > 0 || looking > 0.0025 || abs(glad) > 0.01
        let quick = magical || looksAlive || !give.settled(near: 0.004)
        let settled = looking < 0.0004 && ripple < 0.001 && abs(drowsy - dozing) < 0.002
        let still = calm && !quick && settled && lean.settled(near: 0.01)

        var moment = GhostMoment()
        moment.pose = GhostPose(
            time: wave, ripple: Self.tidy(ripple),
            look: Pair(Self.tidy(eyes.x), Self.tidy(eyes.y)),
            shut: Self.tidy(shut), glad: Self.tidy(glad - drowsy * (1 - glad)),
            turn: round, flare: flare)
        let bobbing = float * 20 - hop * 190
        moment.stance.y = Self.tidy(bobbing - turned.high + squash * 210)
        moment.stance.lean = Self.tidy(lean.at)
        moment.stance.wide = Self.tidy(turned.wide * (1 + squash * 0.8))
        moment.stance.tall = Self.tidy(turned.tall * (1 - squash + hop * 0.04))
        moment.magic = magic()
        moment.gone = gone
        moment.quick = gone ? !sparks.isEmpty : quick
        // Gone, it is at rest until somebody has it appear.
        if gone {
            moment.rest = sparks.isEmpty ? 3600 : 0
        } else if still {
            moment.rest = max(0, min(nextGlance, nextBlink) - clock)
        }
        return moment
    }
}
