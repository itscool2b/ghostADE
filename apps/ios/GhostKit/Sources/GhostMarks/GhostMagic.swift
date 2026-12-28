import CoreGraphics
import Foundation

/// What flies about the ghost when it does its magic, as flat as the ghost itself: a ribbon that
/// runs round it as it turns, and the stars and dots it throws off when it twirls, pops out of the
/// air or pops into it. Pure, in the logo's own units: the desktop's ghostMagic.ts, held to it by
/// `GhostGoldens`.
struct GhostMagic: Sendable, Equatable {
    /// The far half of the ribbon and the stars in the deeper blue, behind the ghost.
    var behind: [SVGPathParser.Command] = []
    /// The stars in the ghost's own blue, behind it too.
    var stars: [SVGPathParser.Command] = []
    /// The near half of the ribbon, before the ghost.
    var before: [SVGPathParser.Command] = []

    var isEmpty: Bool { behind.isEmpty && stars.isEmpty && before.isEmpty }

    /// Something thrown off: where from, how fast, how big, for how long.
    struct Spark: Sendable, Equatable {
        /// When it was thrown, by the ghost's own clock, and how long it lives, in seconds.
        let born: Double
        let lives: Double
        let from: Pair
        /// Units a second at the start. The air slows it, and it sinks a little.
        let speed: Pair
        let size: Double
        let spin: Double
        let dot: Bool
        /// In the ghost's own blue, or in the deeper one that shows on it.
        let pale: Bool
    }

    /// How quickly the air stops a spark, and how much it sinks, in units a second squared.
    private static let drag = 3.4
    private static let sink = 620.0

    /// A star of four points with its sides drawn in.
    static func star(_ at: Pair, size: Double, lean: Double) -> [SVGPathParser.Command] {
        func point(_ step: Int, _ far: Double) -> CGPoint {
            let angle = lean + Double(step) * Double.pi / 4
            let x = at.x + sin(angle) * far
            let y = at.y - cos(angle) * far
            return CGPoint(x: x, y: y)
        }
        var steps: [SVGPathParser.Command] = [.move(point(0, size))]
        for i in 0..<4 {
            steps.append(.quad(to: point(i * 2 + 2, size), control: point(i * 2 + 1, size * 0.17)))
        }
        steps.append(.close)
        return steps
    }

    /// A dot, from its left side round under it and back over it.
    static func dot(_ at: Pair, size r: Double) -> [SVGPathParser.Command] {
        let k = GhostEye.quarter * r
        func point(_ x: Double, _ y: Double) -> CGPoint { CGPoint(x: at.x + x, y: at.y + y) }
        return [
            .move(point(-r, 0)),
            .curve(to: point(0, r), control1: point(-r, k), control2: point(-k, r)),
            .curve(to: point(r, 0), control1: point(k, r), control2: point(r, k)),
            .curve(to: point(0, -r), control1: point(r, -k), control2: point(k, -r)),
            .curve(to: point(-r, 0), control1: point(-k, -r), control2: point(-r, -k)),
            .close,
        ]
    }

    /// Adds the sparks alive at this moment, the blue ones and the deeper ones.
    mutating func add(_ sparks: [Spark], clock: Double) {
        for spark in sparks {
            let age = clock - spark.born
            let k = age / spark.lives
            if k <= 0 || k >= 1 { continue }
            let gone = (1 - exp(-Self.drag * age)) / Self.drag
            let fallen = Self.sink * age * age / 2
            let x = spark.from.x + spark.speed.x * gone
            let y = spark.from.y + spark.speed.y * gone + fallen
            // Out quickly, and away slowly.
            let fading = (1 - max(0, (k - 0.3) / 0.7)).squareRoot()
            let size = spark.size * min(1, k / 0.16) * fading
            if size < 1.5 { continue }
            let steps = spark.dot
                ? Self.dot(Pair(x, y), size: size)
                : Self.star(Pair(x, y), size: size, lean: spark.spin * age)
            if spark.pale { stars += steps } else { behind += steps }
        }
    }

    /// The ribbon's path round the ghost: its middle, how wide and how deep the ring is, its tilt.
    private static let ring = (x: 520.0, y: 640.0, wide: 690.0, deep: 170.0, tilt: -0.16)
    private static let ribs = 34

    /// Adds the ribbon with its head at `turn` and `long` radians of tail, `thick` units wide at its
    /// fullest. The half of the ring in front of the ghost and the half behind it are apart.
    mutating func addRibbon(turn: Double, long: Double, thick: Double) {
        if long < 0.05 || thick < 0.5 { return }
        let ring = Self.ring
        var front = true
        var top: [CGPoint] = []
        var foot: [CGPoint] = []
        func strip() -> [SVGPathParser.Command] {
            guard top.count > 1 else { return [] }
            var steps: [SVGPathParser.Command] = [.move(top[0])]
            for point in top.dropFirst() { steps.append(.line(point)) }
            for point in foot.reversed() { steps.append(.line(point)) }
            steps.append(.close)
            return steps
        }
        for i in 0...Self.ribs {
            let k = Double(i) / Double(Self.ribs)
            let angle = turn - long * (1 - k)
            let x = ring.x + ring.wide * sin(angle)
            let y = ring.y + ring.deep * cos(angle) + (x - ring.x) * ring.tilt
            // A thin tail, full near the head, and round at its very end.
            let end = max(0, (k - 0.92) / 0.08)
            let half = thick / 2 * pow(k, 0.8) * (1 - end * end).squareRoot()
            let above = CGPoint(x: x, y: y - half)
            let below = CGPoint(x: x, y: y + half)
            let facing = cos(angle) > 0
            if facing != front && !top.isEmpty {
                // Both halves share the place where it goes round the side, so there is no gap.
                top.append(above)
                foot.append(below)
                if front { before += strip() } else { behind += strip() }
                top = []
                foot = []
            }
            front = facing
            top.append(above)
            foot.append(below)
        }
        if front { before += strip() } else { behind += strip() }
    }
}
