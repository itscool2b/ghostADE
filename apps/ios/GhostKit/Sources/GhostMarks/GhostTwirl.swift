import CoreGraphics
import Foundation

/// The ghost turning round on the spot, as a pure function (the desktop's ghostTwirl.ts, held to it
/// by `GhostGoldens`): its body is a sheet, so spun about its upright axis its hem flares and lifts,
/// the folds between its feet run round it, it sways from one side of the axis to the other as
/// something that leans does, and its eyes go round the side and come back. It stays one flat shape
/// in one colour all the way. Turned by nothing it is the logo.
enum GhostTwirl {
    /// Where the upright axis stands: the middle of the drawing's body.
    private static let axis = 560.0
    /// The hem's corners: where a flank ends and the feet begin.
    private static let leftCorner = 856.0
    private static let rightCorner = 880.0
    /// How finely each of the outline's nine curves is walked.
    private static let walked = 22
    /// The feet and those behind them that a still ghost hides: six folds all the way round.
    private static let folds = 6.0
    /// Where the middle foot stands, in radians of a fold.
    private static let foot = 0.31

    private enum Side: Sendable {
        case left, hem, right
    }

    /// A place on the outline: on a flank, `at` is how far down it (0 to 1); on the hem, its angle.
    private struct Knot: Sendable {
        let x: Double
        let y: Double
        let side: Side
        let at: Double
        /// How much it takes part in rounding the hem's corners: those near one do.
        let pull: Double
    }

    /// The outline walked from its start, in order: the left flank, five curves round the feet, then
    /// up the right side.
    private static let walk: [Pair] = {
        var walk: [Pair] = []
        var a = GhostShape.start
        for curve in GhostShape.curves {
            for step in 0..<walked {
                let t = Double(step) / Double(walked)
                let u = 1 - t
                let i = u * u * u
                let j = 3 * t * u * u
                let k = 3 * t * t * u
                let l = t * t * t
                let x = i * a.x + j * curve.out.x + k * curve.back.x + l * curve.to.x
                let y = i * a.y + j * curve.out.y + k * curve.back.y + l * curve.to.y
                walk.append(Pair(x, y))
            }
            a = curve.to
        }
        return walk
    }()

    private static let hemStart = walked
    /// The right foot's outside turns up into the flank where it first passes the corner's height.
    private static let hemEnd: Int = {
        for i in (6 * walked)..<walk.count where walk[i].x > 880 && walk[i].y < rightCorner { return i }
        return 6 * walked
    }()

    private static let knots: [Knot] = {
        var along = 0.0
        var lengths: [Double] = []
        for (i, point) in walk.enumerated() {
            if i > hemStart && i <= hemEnd {
                along += hypot(point.x - walk[i - 1].x, point.y - walk[i - 1].y)
            }
            lengths.append(along)
        }
        return walk.enumerated().map { i, point in
            if i >= hemStart && i <= hemEnd {
                let at = (lengths[i] / along * 2 - 1) * (Double.pi / 2)
                let near = 1 - (Double.pi / 2 - abs(at)) / 0.5
                return Knot(x: point.x, y: point.y, side: .hem, at: at, pull: max(0, min(1, near)) * 0.9)
            }
            let left = i < hemStart || i >= 8 * walked
            let at = min(1, max(0, point.y / (left ? leftCorner : rightCorner)))
            let near = 1 - (1 - at) / 0.16
            return Knot(
                x: point.x, y: point.y, side: left ? .left : .right, at: at, pull: max(0, min(1, near)) * 0.9)
        }
    }()

    /// How many times the corners are rounded.
    private static let rounds = 18

    /// The body's middle and half its width at `levels` heights, read back from the two flanks.
    private static let levels = 44
    private static let bodies: [Pair] = {
        // A flank's points, from the crown down, with the hem's own corner at its foot.
        func flank(_ side: Side) -> [Knot] {
            knots.filter { knot in
                if knot.side == .hem { return side == .left ? knot.x < 60 : knot.x > 860 }
                return knot.side == side
            }
            .sorted { $0.y < $1.y }
        }
        func across(_ line: [Knot], _ y: Double) -> Double {
            guard let next = line.firstIndex(where: { $0.y >= y }) else { return line[line.count - 1].x }
            if next == 0 { return line[0].x }
            let a = line[next - 1]
            let b = line[next]
            return Ease.mix(a.x, b.x, (y - a.y) / max(1e-6, b.y - a.y))
        }
        let left = flank(.left)
        let right = flank(.right)
        return (0...levels).map { i in
            let y = Double(i) / Double(levels) * leftCorner
            let l = across(left, y)
            let r = across(right, y)
            return Pair((l + r) / 2, (r - l) / 2)
        }
    }()

    private static func body(_ y: Double) -> Pair {
        let level = min(1, max(0, y / leftCorner)) * Double(levels)
        let low = min(levels - 1, Int(level.rounded(.down)))
        let a = bodies[low]
        let b = bodies[low + 1]
        let k = level - Double(low)
        return Pair(Ease.mix(a.x, b.x, k), Ease.mix(a.y, b.y, k))
    }

    /// The middle of the body, read below the crown, where its two sides still have one between them.
    private static func core(_ y: Double) -> Double {
        body(max(y, 130)).x
    }

    /// Where the body's middle is at a height, once it is turned: a leaning thing sways as it spins.
    private static func middle(_ y: Double, _ turn: Double) -> Double {
        axis + (core(y) - axis) * cos(turn)
    }

    /// The outline turned by `turn` radians, with its hem out by `flare`, from 0 (as it hangs) to 1
    /// (at full spin). `also` moves each point of the logo a little first: the ripple that runs
    /// through it.
    static func outline(turn: Double, flare: Double, also: (Pair) -> Pair) -> [SVGPathParser.Command] {
        let round = cos(turn)
        let rim = 838.0
        let tilt = 46 * round
        func wide(_ at: Double) -> Double {
            let half = body(at * leftCorner).y
            let waist = 0.06 * sin(Double.pi * at)
            let bent = 1 - waist + 0.36 * at * at * at
            return half * bent
        }
        var points = knots.map { knot -> Pair in
            let by = also(Pair(knot.x, knot.y))
            // As it hangs, swayed over to where the turn has got to.
            let hung = knot.x + by.x + middle(knot.y, turn) - core(knot.y)
            let down = knot.y + by.y
            if flare == 0 { return Pair(hung, down) }
            let x: Double
            var y: Double
            if knot.side == .hem {
                let front = cos(knot.at)
                let fold = cos(folds * (knot.at - turn) + foot)
                x = middle(leftCorner, turn) + wide(1) * sin(knot.at)
                y = rim - tilt * sin(knot.at)
                y += 64 * front + 56 * max(0, front).squareRoot() * fold
            } else {
                let side = knot.side == .left ? -1.0 : 1.0
                x = middle(knot.at * leftCorner, turn) + side * wide(knot.at)
                y = knot.at * (rim - tilt * side)
            }
            return Pair(Ease.mix(hung, x, flare), Ease.mix(down, y, flare))
        }
        // The corners of the hem are as round as the logo's feet, the more so the further out it is.
        let count = points.count
        if flare > 0 {
            for _ in 0..<rounds {
                let before = points
                for i in 0..<count {
                    let pull = knots[i].pull * flare
                    if pull == 0 { continue }
                    let a = before[(i == 0 ? count : i) - 1]
                    let b = before[i]
                    let c = before[(i + 1) % count]
                    points[i] = Pair(Ease.mix(b.x, (a.x + c.x) / 2, pull), Ease.mix(b.y, (a.y + c.y) / 2, pull))
                }
            }
        }
        // Through the middle of every step, with its corner as the handle: smooth, whatever it bends to.
        func halfway(_ i: Int) -> CGPoint {
            let a = points[i]
            let b = points[(i + 1) % count]
            return CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)
        }
        var steps: [SVGPathParser.Command] = [.move(halfway(count - 1))]
        for i in 0..<count { steps.append(.quad(to: halfway(i), control: points[i].cgPoint)) }
        steps.append(.close)
        return steps
    }

    /// Where an eye has gone to, and how much of its width is left, or nil while it is behind.
    static func eye(_ point: Pair, turn: Double) -> (at: Pair, narrow: Double)? {
        let here = body(point.y)
        // It goes round a little inside the body's edge, so it never cuts through that.
        let reach = here.y * 0.84
        let own = asin(max(-1, min(1, (point.x - here.x) / reach)))
        let front = cos(own + turn)
        if front <= 0.06 { return nil }
        let x = middle(point.y, turn) + reach * sin(own + turn)
        return (at: Pair(x, point.y), narrow: min(1.15, front / cos(own)))
    }
}
