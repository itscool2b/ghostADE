import CoreGraphics
import Foundation

/// The ghost turning round on the spot, as a pure function (the desktop's ghostTwirl.ts, held to it
/// by `GhostGoldens`): its body is a sheet, so spun about its upright axis its hem flares and lifts,
/// the folds between its feet run round it, it sways from one side of the axis to the other as
/// something that leans does, and its eyes go round the side and come back. Its head is round and
/// keeps its shape, for its cap sits on it and turns with it (`GhostCap`). It stays one flat shape in
/// one colour all the way. Turned by nothing it is the logo.
enum GhostTwirl {
    /// Where the upright axis stands: the middle of the drawing's body.
    static let axis = 620.0
    /// How far down the cap comes on either side. Above that nothing flares.
    private static let rim = (left: 290.9, right: 268.9)
    /// The hem's corners: where a flank ends and the feet begin.
    private static let corner = (left: 836.6, right: 760.0)
    /// How finely each of the outline's curves is walked.
    private static let steps = 18
    /// The feet and those behind them that a still ghost hides: six folds all the way round.
    private static let folds = 6.0
    /// Where the feet stand in those, in radians of a fold.
    private static let foot = -0.91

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

    /// The outline from the top of the head: down the left side, round the feet, and up the right
    /// side. Where it comes out from under the cap and goes in again it has a corner, and those two
    /// points are there twice, which keeps them sharp (`GhostShape.rounded`).
    private static let walk: [Pair] = {
        // The path begins at the first of the two; its last curve leads there.
        let points = Array(GhostShape.points(GhostShape.outline).dropFirst())
        let curves = Array(points.suffix(4)) + Array(points.dropLast(3))
        return GhostShape.walked(curves, steps: steps).enumerated().flatMap { i, point in
            i == steps || i == 12 * steps ? [point, point] : [point]
        }
    }()

    /// Three curves down the left side, seven round the feet; the next turns up into the right side.
    private static let hemStart = 3 * steps + 1
    private static let hemEnd: Int = {
        for i in (10 * steps + 1)..<walk.count where walk[i].y < corner.right { return i }
        return walk.count - 1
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
            let left = i < hemStart
            let from = left ? rim.left : rim.right
            let to = left ? corner.left : corner.right
            let at = min(1, max(0, (point.y - from) / (to - from)))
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
        // A flank's points, from the crown down. The right one goes on round the last foot.
        func flank(_ side: Side) -> [Knot] {
            knots.filter { $0.side == side || ($0.side == .hem && side == .right && $0.x > 900) }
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
            let y = Double(i) / Double(levels) * corner.left
            let l = across(left, y)
            let r = across(right, y)
            return Pair((l + r) / 2, (r - l) / 2)
        }
    }()

    private static func body(_ y: Double) -> Pair {
        let level = min(1, max(0, y / corner.left)) * Double(levels)
        let low = min(levels - 1, Int(level.rounded(.down)))
        let a = bodies[low]
        let b = bodies[low + 1]
        let k = level - Double(low)
        return Pair(Ease.mix(a.x, b.x, k), Ease.mix(a.y, b.y, k))
    }

    /// The middle of the body, read below the crown, where its two sides still have one between them.
    private static func core(_ y: Double) -> Double {
        body(max(y, 170)).x
    }

    /// Where the body's middle is at a height, once it is turned: a leaning thing sways as it spins.
    private static func middle(_ y: Double, _ turn: Double) -> Double {
        axis + (core(y) - axis) * cos(turn)
    }

    /// The outline turned by `turn` radians, with its hem out by `flare`, from 0 (as it hangs) to 1
    /// (at full spin). `also` moves each point of the logo a little first: the ripple that runs
    /// through it.
    static func outline(turn: Double, flare: Double, also: (Pair) -> Pair) -> [SVGPathParser.Command] {
        let hem = 800.0
        let tilt = 44 * cos(turn)
        var points = knots.map { knot -> Pair in
            let by = also(Pair(knot.x, knot.y))
            // As it hangs, swayed over to where the turn has got to.
            let hung = knot.x + by.x + middle(knot.y, turn) - core(knot.y)
            let down = knot.y + by.y
            if flare == 0 || (knot.side != .hem && knot.at == 0) { return Pair(hung, down) }
            let x: Double
            var y: Double
            if knot.side == .hem {
                let front = cos(knot.at)
                let fold = cos(folds * (knot.at - turn) + foot)
                x = middle(corner.left, turn) + 1.24 * body(corner.left).y * sin(knot.at)
                y = hem - tilt * sin(knot.at)
                y += 64 * front + 60 * pow(max(0, front), 0.8) * fold
            } else {
                let side = knot.side == .left ? -1.0 : 1.0
                let from = knot.side == .left ? rim.left : rim.right
                let level = Ease.mix(from, corner.left, knot.at)
                let waist = 0.06 * sin(Double.pi * knot.at)
                let wide = 1 - waist + 0.24 * knot.at * knot.at * knot.at
                x = middle(level, turn) + side * wide * body(level).y
                y = Ease.mix(from, hem - tilt * side, knot.at)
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
        return GhostShape.rounded(points)
    }

    /// Where an eye has gone to, and how much of its width is left, or nil while it is behind.
    static func eye(_ point: Pair, turn: Double) -> (at: Pair, narrow: Double)? {
        let here = body(point.y)
        // It goes round a little inside the body's edge, so it never cuts through that.
        let reach = here.y * 0.82
        let own = asin(max(-1, min(1, (point.x - here.x) / reach)))
        let front = cos(own + turn)
        if front <= 0.1 { return nil }
        let x = middle(point.y, turn) + reach * sin(own + turn)
        return (at: Pair(x, point.y), narrow: min(1.15, front / cos(own)))
    }
}
