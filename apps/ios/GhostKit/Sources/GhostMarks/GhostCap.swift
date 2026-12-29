import CoreGraphics
import Foundation

/// The ghost's cap while the ghost turns round, as a pure function (the desktop's ghostCap.ts, held to
/// it by `GhostGoldens`). The logo shows it from one side, and what the others look like follows from
/// that one drawing. Its crown is round, so it is as wide from every side and only leans the other way
/// from behind. The opening over the strap is a patch on the crown. The brim is a plate, bent down
/// along its two edges, which comes round over the face and goes away behind the head. All of it stays
/// flat: two colours, and nothing shaded. Turned by nothing it is the logo's own cap.
struct GhostCap: Sendable, Equatable {
    /// The brim's top while it is behind the head, in the cap's own colour.
    var back: [SVGPathParser.Command] = []
    /// The brim's underside and the button, behind the ghost, in the darker one.
    var under: [SVGPathParser.Command]
    /// The crown, its opening cut out, and the brim's top while it is in front.
    var cap: [SVGPathParser.Command]

    /// The logo's own cap, on a ghost that has not turned.
    static let worn = GhostCap(under: GhostShape.under, cap: GhostShape.cap)

    /// The middle of the crown, which it turns about, and which sways round the ghost's own axis.
    private static let head = 782.0
    /// How far up a thing on the crown goes, for each unit it comes nearer: the cap is seen from below.
    private static let tilt = 0.164

    private static let drawn = GhostShape.points(GhostShape.cap)
    private static let drawnUnder = GhostShape.points(GhostShape.under)

    /// The same line in so many even steps.
    private static func evenly(_ line: [Pair], steps: Int) -> [Pair] {
        var far = [0.0]
        for i in 1..<line.count {
            far.append(far[i - 1] + hypot(line[i].x - line[i - 1].x, line[i].y - line[i - 1].y))
        }
        let whole = far[far.count - 1]
        var even: [Pair] = []
        var next = 1
        for step in 0...steps {
            let at = Double(step) / Double(steps) * whole
            while next < line.count - 1 && far[next] < at { next += 1 }
            let k = min(1, (at - far[next - 1]) / max(1e-6, far[next] - far[next - 1]))
            even.append(mix(line[next - 1], line[next], k))
        }
        return even
    }

    /// Curves that follow each other, as a line in so many even steps, its end included.
    private static func line(_ curves: [Pair], steps: Int) -> [Pair] {
        evenly(GhostShape.walked(curves, steps: 24) + curves.suffix(1), steps: steps)
    }

    private static func mix(_ from: Pair, _ to: Pair, _ k: Double) -> Pair {
        Pair(Ease.mix(from.x, to.x, k), Ease.mix(from.y, to.y, k))
    }

    /// The crown's edge from one end of the rim over the top to the other, and the rim back again.
    /// Where the brim hides the crown's side in the logo, the side goes on as the rest of the crown
    /// does. Its two corners are there twice, which keeps them sharp (`GhostShape.rounded`).
    private static let over: [Pair] = {
        var curves = Array(drawn[21..<25])
        curves += [Pair(470, 222), Pair(478, 192.5)]
        curves += drawn[0..<13]
        return line(curves, steps: 44)
    }()
    private static let rim = line(Array(drawn[12..<22]), steps: 24)
    private static let crown = over + rim
    /// Where each point of the crown is once the cap has gone half round: the one across from it.
    private static let across: [Pair] = {
        func other(_ line: [Pair]) -> [Pair] { line.reversed().map { Pair(2 * head - $0.x, $0.y) } }
        return other(over) + other(rim)
    }()

    /// How far from its middle the crown goes at a height.
    private static func reach(_ y: Double) -> Double {
        let up = (280 - y) / 253
        return 318 * max(0, 1 - up * up).squareRoot()
    }

    /// The opening over the strap, on the crown: how far round it each of its points is, and how high.
    private static let opening: [Pair] = {
        let edge = line(Array(drawn[37..<41]), steps: 10) + line(Array(drawn[40..<47]), steps: 16)
        return edge.map { point in Pair(asin((point.x - head) / reach(point.y)), point.y) }
    }()

    /// As much of a shape as is on the near side of `most` across.
    private static func until(_ shape: [Pair], _ most: Double) -> [Pair] {
        var kept: [Pair] = []
        for (i, to) in shape.enumerated() {
            let from = shape[(i == 0 ? shape.count : i) - 1]
            if (from.x > most) != (to.x > most) {
                kept.append(Pair(most, Ease.mix(from.y, to.y, (most - from.x) / (to.x - from.x))))
            }
            if to.x <= most { kept.append(to) }
        }
        return kept
    }

    /// A point of the brim: how far it stands out from the middle, how far to its side, how high.
    private struct Plate: Sendable {
        let out: Double
        let aside: Double
        let high: Double
    }

    /// How many steps of the brim there are from the crown to its tip.
    private static let long = 14
    /// How far to its side the brim goes, so far out: rounded off toward its tip.
    private static let brim = (root: 252.0, tip: 493.6, half: 200.0)
    private static func half(_ out: Double) -> Double {
        let k = max(0, min(1, (out - brim.root) / (brim.tip - brim.root)))
        return brim.half * (1 - k * k).squareRoot()
    }

    /// Each line of the brim begins inside the crown, where nothing of it is ever seen.
    private static let inside = (out: 150.0, aside: 140.0, middle: 140.0, edge: 200.0)
    /// An edge of the brim from the drawing: `side` is 1 for the near one, -1 for the far one.
    private static func edge(_ curves: [Pair], side: Double) -> [Plate] {
        var plates = [Plate(out: inside.out, aside: inside.aside, high: inside.edge)]
        for point in line(curves, steps: long) {
            let aside = half(head - point.x)
            plates.append(Plate(out: head - point.x, aside: aside, high: point.y + side * tilt * aside))
        }
        return plates
    }

    /// Its middle, from where it leaves the crown to its tip.
    private static let ridge: [Plate] = {
        var plates = [Plate(out: inside.out, aside: 0, high: inside.middle)]
        for point in line(drawn[33..<37].reversed(), steps: long) {
            plates.append(Plate(out: head - point.x, aside: 0, high: point.y))
        }
        return plates
    }()
    /// Its near edge, from in front of the crown, where the logo has them in one, to the tip.
    private static let near: [Plate] = {
        var curves = [Pair(530, 247), Pair(507, 248), Pair(484, 249.5)]
        curves += drawn[24..<34]
        return edge(curves, side: 1)
    }()
    /// Its far edge, from behind the head, where the rim is as low as it gets.
    private static let far: [Plate] = {
        var curves = [Pair(530, 313), Pair(492, 334), Pair(440, 343.7)]
        curves += drawnUnder[0..<4].reversed()
        curves += drawn[31..<34]
        return edge(curves, side: -1)
    }()

    /// So far round either way, the brim is beside the head, and what is under it behind the ghost.
    private static let beside = 0.55

    /// One line and then another as a shape, their ends there twice, which keeps the corners sharp.
    private static func cornered(_ there: [Pair], _ home: [Pair]) -> [Pair] {
        [there, home].flatMap { [$0[0]] + $0 + [$0[$0.count - 1]] }
    }

    /// How much a shape covers, below nothing when it runs against the clock.
    private static func covers(_ shape: [Pair]) -> Double {
        var sum = 0.0
        for (i, point) in shape.enumerated() {
            let next = shape[(i + 1) % shape.count]
            sum += point.x * next.y - next.x * point.y
        }
        return sum
    }

    /// The cap turned by `turn` radians about the ghost's upright axis, as its eyes go: to the right
    /// first. Every shape in a layer runs the same way round, and the opening the other.
    static func turned(by turn: Double) -> GhostCap {
        let front = cos(turn)
        let side = sin(turn)
        let middle = GhostTwirl.axis + (head - GhostTwirl.axis) * front
        let round = (1 - front) / 2
        let turnedCrown = zip(crown, across).map { here, there in
            Pair(middle + Ease.mix(here.x, there.x, round) - head, Ease.mix(here.y, there.y, round))
        }
        var turned = GhostCap(under: [], cap: GhostShape.rounded(turnedCrown))
        turned.cut(middle: middle, facing: atan2(side, front))
        turned.addBrim(middle: middle, front: front, side: side, round: round)
        turned.addButton(middle: middle)
        return turned
    }

    /// Cuts out as much of the opening as has not gone round the side, or has come back from there
    /// already.
    private mutating func cut(middle: Double, facing round: Double) {
        let quarter = Double.pi / 2
        let there = Self.until(Self.opening, quarter - round).map { Pair(-$0.x, $0.y) }
        let shown = Self.until(there, quarter + round).map { point -> Pair in
            let at = point.x
            let wide = Self.reach(point.y)
            let x = middle + wide * sin(round - at)
            let y = point.y + Self.tilt * wide * (cos(at) - cos(round - at))
            return Pair(x, y)
        }
        // At the very side it is a sliver that shows its other face: nothing to see through yet.
        if Self.covers(shown) < 0 { cap += GhostShape.rounded(shown) }
    }

    /// Coming round over the face the brim hangs in a bow from one side of the crown to the other, a
    /// little larger, as what is near is.
    private mutating func addBrim(middle: Double, front: Double, side: Double, round: Double) {
        let brim = Self.brim
        let tilt = Self.tilt
        let close = max(0, side)
        func place(_ plate: Plate, _ way: Double) -> Pair {
            let far = max(0, (plate.out - brim.root) / (brim.tip - brim.root))
            let root = plate.out == Self.inside.out
                ? plate.high : plate.aside > 0 ? 243 : Ease.mix(plate.high, 243, far)
            let x = middle - plate.out * front + way * plate.aside * side * (1 + 0.25 * close)
            let up = tilt * (way * plate.aside * front + (1 - far) * plate.out * side)
            return Pair(x, Ease.mix(plate.high - up, root + 88 * far * far, close))
        }
        let ridge = Self.ridge.map { place($0, 1) }
        for way in [1.0, -1.0] {
            // Half round the far edge is the near one, and has its shape by then.
            let own = way > 0 ? Self.near : Self.far
            let other = way > 0 ? Self.far : Self.near
            let rim = zip(own, other).map { here, there in
                place(
                    Plate(
                        out: Ease.mix(here.out, there.out, round),
                        aside: Ease.mix(here.aside, there.aside, round),
                        high: Ease.mix(here.high, there.high, round)), way)
            }
            // Strip by strip its top is seen or its underside, and strips that go together are one
            // shape.
            var from = 0
            var top = false
            for i in 0...Self.long {
                let strip = [ridge[i], ridge[i + 1], rim[i + 1], rim[i]]
                let seen = Self.covers(strip) * way < 0
                if i > 0 && seen != top {
                    add(ridge: ridge[from...i], rim: rim[from...i], top: top, side: side)
                    from = i
                }
                top = seen
            }
            add(ridge: ridge[from...(Self.long + 1)], rim: rim[from...(Self.long + 1)], top: top, side: side)
        }
    }

    /// Adds strips of the brim, their top or their underside, to the layer they belong to.
    private mutating func add(ridge: ArraySlice<Pair>, rim: ArraySlice<Pair>, top: Bool, side: Double) {
        var strip = Self.cornered(Array(ridge), rim.reversed())
        if Self.covers(strip) < 0 { strip.reverse() }
        let steps = GhostShape.rounded(strip)
        if !top {
            under += steps
        } else if side < -Self.beside {
            back += steps
        } else {
            cap += steps
        }
    }

    /// The button on top, a little off the middle: two straight sides and a round top, always the same
    /// way round.
    private mutating func addButton(middle: Double) {
        let points = Self.drawnUnder[13...].map { Pair(middle + $0.x - Self.head, $0.y).cgPoint }
        under += [
            .move(points[0]), .line(points[1]),
            .curve(to: points[4], control1: points[2], control2: points[3]),
            .curve(to: points[7], control1: points[5], control2: points[6]),
            .line(points[8]), .close,
        ]
    }
}
