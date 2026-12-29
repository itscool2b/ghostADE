import CoreGraphics
import Foundation

/// Two numbers in the logo's own units, or shares of something: across, then down.
typealias Pair = SIMD2<Double>

/// The logo, alive: the ghost's shape at a moment, as a pure function, so it can be drawn, moved by
/// the frame clock (`LivingGhost`) and tested without a screen. It is the desktop's ghostPose.ts,
/// point for point, and `GhostGoldens` holds the two together.
///
/// It is the logo's flat parts, one on the other. The head keeps still under its cap and the feet are
/// cloth: a wave runs down the body and out along the hem, wider the further down it goes. The curves
/// are bent by a smooth field and their handles by that field's slope, so every join stays as smooth
/// as it is in the logo. Its eyes look about, shut to a line, and curve when it is glad. It can turn
/// round on the spot (`GhostTwirl`), its cap with it (`GhostCap`). With nothing going on it is
/// exactly the logo.
struct GhostPose: Sendable, Equatable {
    /// Its own clock, in seconds: where the waves in its hem have got to.
    var time = 0.0
    /// How much the hem moves: 0 hangs still, 1 drifts.
    var ripple = 0.0
    /// Where it looks, across and down, each from -1 to 1.
    var look = Pair(0, 0)
    /// How far its eyes are shut, from 0 to 1.
    var shut = 0.0
    /// How glad it is, from 0 to 1: its eyes curve up. Below 0 they curve down, asleep.
    var glad = 0.0
    /// How far round it has turned about its upright axis, in radians: its eyes go to the right.
    var turn = 0.0
    /// How far the turning has thrown its hem out, from 0 to 1.
    var flare = 0.0

    /// Hanging still, looking ahead: the logo.
    static let rest = GhostPose()
    /// Hanging still with its eyes shut.
    static let asleep = GhostPose(glad: -1)

    /// What the drawing turns and stretches about: the middle of its body, in the logo's units.
    static let middle = Pair(590, 520)

    /// The ghost at this moment. `small` has the small logo's larger eyes.
    func parts(small: Bool) -> GhostParts {
        let cap = turn == 0 ? GhostCap.worn : GhostCap.turned(by: turn)
        return GhostParts(
            back: cap.back, under: cap.under, body: outline(), eyes: eyes(small: small), cap: cap.cap)
    }

    // MARK: Its outline

    /// How far the ghost's body leans, head to feet, in radians.
    static let lean = 24.2 * Double.pi / 180
    /// Down the body from the crown, and across it.
    static let down = Pair(-sin(lean), cos(lean))
    static let across = Pair(cos(lean), sin(lean))
    /// The middle of its face, which the feet hang from.
    static let face = Pair(840, 360)

    /// How far the cloth has moved at a point of the logo.
    func moved(_ point: Pair) -> Pair {
        let dx = point.x - Self.face.x
        let dy = point.y - Self.face.y
        let below = dx * Self.down.x + dy * Self.down.y
        // Nothing moves where the cap sits, or it would come away from the head.
        let loose = Ease.smooth((below - 110) / 720)
        if loose == 0 { return Pair(0, 0) }
        let beside = dx * Self.across.x + dy * Self.across.y
        let beat = time * 2.1
        // The body sways and the sway runs down it; the hem lifts and falls and that runs along it.
        let swaying = beat - below / 300
        let lifting = beat * 1.6 - beside / 165 + 0.7
        let sway = 34 * loose * ripple * sin(swaying)
        let lift = 26 * loose * ripple * sin(lifting)
        let x = Self.across.x * sway + Self.down.x * lift
        let y = Self.across.y * sway + Self.down.y * lift
        return Pair(x, y)
    }

    private func at(_ point: Pair) -> Pair {
        let by = moved(point)
        return Pair(point.x + by.x, point.y + by.y)
    }

    /// A handle keeps to its knot: it turns and stretches as the cloth does just there.
    private func held(_ knot: Pair, _ handle: Pair, _ now: Pair) -> Pair {
        let hx = handle.x - knot.x
        let hy = handle.y - knot.y
        let step = 0.02
        let a = moved(Pair(knot.x + hx * step, knot.y + hy * step))
        let b = moved(Pair(knot.x - hx * step, knot.y - hy * step))
        let bentX = (a.x - b.x) / (2 * step)
        let bentY = (a.y - b.y) / (2 * step)
        return Pair(now.x + hx + bentX, now.y + hy + bentY)
    }

    /// The outline with its feet where the pose has them.
    private func outline() -> [SVGPathParser.Command] {
        if turn != 0 || flare != 0 {
            return GhostTwirl.outline(turn: turn, flare: flare) { moved($0) }
        }
        if ripple == 0 { return GhostShape.outline }
        var from = GhostShape.start
        var fromNow = at(from)
        var steps: [SVGPathParser.Command] = [.move(fromNow.cgPoint)]
        for curve in GhostShape.curves {
            let toNow = at(curve.to)
            let out = held(from, curve.out, fromNow)
            let back = held(curve.to, curve.back, toNow)
            steps.append(.curve(to: toNow.cgPoint, control1: out.cgPoint, control2: back.cgPoint))
            from = curve.to
            fromNow = toNow
        }
        steps.append(.close)
        return steps
    }

    // MARK: Its eyes

    /// How far a full look moves the eyes, across and down.
    static let reach = Pair(44, 30)

    /// Whether its eyes are the logo's: open, and looking ahead.
    private var ahead: Bool {
        look.x == 0 && look.y == 0 && shut == 0 && glad == 0 && turn == 0
    }

    private func eyes(small: Bool) -> [SVGPathParser.Command] {
        if ahead { return small ? GhostShape.smallEyes : GhostShape.eyes }
        let shapes = small ? GhostEye.small : GhostEye.full
        return eye(shapes[0], side: -1) + eye(shapes[1], side: 1)
    }

    private func eye(_ shape: GhostEye, side: Double) -> [SVGPathParser.Command] {
        // Turned, it has gone round the side with the rest of its face, or is behind.
        var middle = shape.middle
        var round = 1.0
        if turn != 0 {
            guard let gone = GhostTwirl.eye(shape.middle, turn: turn) else { return [] }
            middle = gone.at
            round = gone.narrow
        }
        // The eye on the far side of a look narrows a little, as on something round.
        let narrow = (1 - 0.1 * max(0, look.x * side)) * round
        let up = 1 - 0.93 * max(0, min(1, shut))
        // Curved, they stand a little further apart, so the two arches never meet.
        let apart = min(1, abs(glad)) * shape.wide * 0.32 * side
        let cx = middle.x + look.x * Self.reach.x + apart
        let cy = middle.y + look.y * Self.reach.y

        // A point of the eye, up it and across it, on the ghost.
        func place(_ point: Pair) -> CGPoint {
            CGPoint(x: cx + point.y * narrow, y: cy - point.x * up)
        }

        if glad == 0 {
            let points = shape.capsule.map(place)
            return [
                .move(points[0]),
                .curve(to: points[3], control1: points[1], control2: points[2]),
                .curve(to: points[6], control1: points[4], control2: points[5]),
                .line(points[7]),
                .curve(to: points[10], control1: points[8], control2: points[9]),
                .curve(to: points[13], control1: points[11], control2: points[12]),
                .close,
            ]
        }
        let way = glad < 0 ? -1.0 : 1.0
        let much = min(1, abs(glad))
        var points: [CGPoint] = []
        for (from, to) in zip(shape.open, shape.arch) {
            let along = from.x + (to.x * way - from.x) * much
            let beside = from.y + (to.y * way - from.y) * much
            points.append(place(Pair(along, beside)))
        }
        var steps: [SVGPathParser.Command] = [.move(points[0])]
        var next = 1
        for count in GhostEye.joints {
            if count == 1 {
                steps.append(.line(points[next]))
            } else {
                steps.append(.curve(to: points[next + 2], control1: points[next], control2: points[next + 1]))
            }
            next += count
        }
        steps.append(.close)
        return steps
    }
}

/// A part of the logo, by what it is. The palette has a colour for each (`GhostLogo`).
enum GhostPart: Sendable {
    case under, body, eyes, cap
}

/// The ghost at a moment: how each of its layers is drawn, from the furthest away to the nearest.
/// Every shape in one runs the same way round and what is cut out of it the other, so either of the
/// rules a drawing may fill by gives the same.
struct GhostParts: Sendable, Equatable {
    /// The brim's top while it is behind the head: nothing, unless the ghost has turned.
    var back: [SVGPathParser.Command] = []
    /// The brim's underside and the button on top.
    var under: [SVGPathParser.Command]
    var body: [SVGPathParser.Command]
    var eyes: [SVGPathParser.Command]
    /// The crown, its opening cut out, and the brim's top while it is in front.
    var cap: [SVGPathParser.Command]

    /// The layers in the order they are drawn, and what each is coloured as.
    var layers: [(part: GhostPart, steps: [SVGPathParser.Command])] {
        [(.cap, back), (.under, under), (.body, body), (.eyes, eyes), (.cap, cap)]
    }
}

extension Pair {
    init(_ point: CGPoint) { self.init(Double(point.x), Double(point.y)) }

    var cgPoint: CGPoint { CGPoint(x: x, y: y) }
}

/// The easings the ghost's parts share.
enum Ease {
    /// From 0 to 1 with a soft start and a soft end, and flat beyond them.
    static func smooth(_ value: Double) -> Double {
        let t = max(0, min(1, value))
        return t * t * (3 - 2 * t)
    }

    static func mix(_ from: Double, _ to: Double, _ k: Double) -> Double {
        from + (to - from) * k
    }

    /// How far `k` is from one moment to another, from 0 to 1.
    static func share(_ k: Double, _ from: Double, _ to: Double) -> Double {
        max(0, min(1, (k - from) / (to - from)))
    }

    /// Up between the first two moments, there until the third, and down by the fourth.
    static func hump(_ k: Double, _ a: Double, _ b: Double, _ c: Double, _ d: Double) -> Double {
        smooth(share(k, a, b)) * (1 - smooth(share(k, c, d)))
    }
}

/// The logo's own paths (logoPaths.ts), taken apart once, and what the ghost and its cap share when
/// they are moved (the desktop's ghostShape.ts).
enum GhostShape {
    struct Curve: Sendable {
        let out: Pair
        let back: Pair
        let to: Pair
    }

    static let outline = read(GhostLogoPaths.outline)
    static let cap = read(GhostLogoPaths.cap)
    static let under = read(GhostLogoPaths.under)
    static let eyes = GhostLogoPaths.eyes.flatMap(read)
    static let smallEyes = GhostLogoPaths.smallEyes.flatMap(read)

    /// Where the outline starts, and its curves from there.
    static let start = points(outline)[0]
    static let curves: [Curve] = {
        let all = points(outline)
        return stride(from: 1, to: all.count, by: 3).map { i in
            Curve(out: all[i], back: all[i + 1], to: all[i + 2])
        }
    }()

    /// The generated paths are the logo's and always read (`PathAndLogoTests`).
    static func read(_ data: String) -> [SVGPathParser.Command] {
        (try? SVGPathParser.commands(data)) ?? []
    }

    /// Every point of a path in the order its data gives them, a curve's handles before its end.
    static func points(_ steps: [SVGPathParser.Command]) -> [Pair] {
        steps.flatMap { step -> [Pair] in
            switch step {
            case .move(let point), .line(let point): [Pair(point)]
            case .quad(let to, let control): [Pair(control), Pair(to)]
            case .curve(let to, let c1, let c2): [Pair(c1), Pair(c2), Pair(to)]
            case .close: []
            }
        }
    }

    /// Points along curves that follow each other, so many for each: a start, then three a curve.
    static func walked(_ curves: [Pair], steps: Int) -> [Pair] {
        var walk: [Pair] = []
        for from in stride(from: 0, to: curves.count - 3, by: 3) {
            let a = curves[from]
            let b = curves[from + 1]
            let c = curves[from + 2]
            let d = curves[from + 3]
            for step in 0..<steps {
                let t = Double(step) / Double(steps)
                let u = 1 - t
                let i = u * u * u
                let j = 3 * t * u * u
                let k = 3 * t * t * u
                let l = t * t * t
                let x = i * a.x + j * b.x + k * c.x + l * d.x
                let y = i * a.y + j * b.y + k * c.y + l * d.y
                walk.append(Pair(x, y))
            }
        }
        return walk
    }

    /// Through the middle of every step, with its corner as the handle: smooth, whatever it bends to.
    static func rounded(_ points: [Pair]) -> [SVGPathParser.Command] {
        func halfway(_ i: Int) -> CGPoint {
            let a = points[i]
            let b = points[(i + 1) % points.count]
            return CGPoint(x: (a.x + b.x) / 2, y: (a.y + b.y) / 2)
        }
        var steps: [SVGPathParser.Command] = [.move(halfway(points.count - 1))]
        for i in points.indices { steps.append(.quad(to: halfway(i), control: points[i].cgPoint)) }
        steps.append(.close)
        return steps
    }
}

/// An eye of the logo: its middle, half its width, and half the length of its straight sides. Its
/// points are given up the eye and across it, about its middle.
struct GhostEye: Sendable {
    let middle: Pair
    let wide: Double
    let half: Double

    static let full = GhostLogoPaths.eyes.map(GhostEye.init)
    static let small = GhostLogoPaths.smallEyes.map(GhostEye.init)

    /// Reads an eye back from the logo's own path, so the two cannot disagree.
    init(_ data: String) {
        let points = GhostShape.points(GhostShape.read(data))
        let top = points[3]
        let bottom = points[10]
        wide = hypot(points[6].x - points[0].x, points[6].y - points[0].y) / 2
        middle = Pair((top.x + bottom.x) / 2, (top.y + bottom.y) / 2)
        half = hypot(top.x - bottom.x, top.y - bottom.y) / 2 - wide
    }

    /// A quarter and an eighth of a circle as cubic curves.
    static let quarter = 0.5522847498
    static let eighth = 0.2652164898

    /// The eye as the logo has it: two half circles and the two sides between them.
    var capsule: [Pair] {
        let r = wide
        let h = half
        let k = Self.quarter * r
        var points: [Pair] = []
        func add(_ along: Double, _ beside: Double) { points.append(Pair(along, beside)) }
        add(h, -r)
        add(h + k, -r)
        add(h + r, -k)
        add(h + r, 0)
        add(h + r, k)
        add(h + k, r)
        add(h, r)
        add(-h, r)
        add(-h - k, r)
        add(-h - r, k)
        add(-h - r, 0)
        add(-h - r, -k)
        add(-h - k, -r)
        add(-h, -r)
        return points
    }

    /// An open eye point for point with `arch`: the outside of the arch, one foot of it, the inside,
    /// the other foot.
    var open: [Pair] {
        let r = wide
        let h = half
        let k = Self.quarter * r
        let e = Self.eighth * r
        let s = r * 0.5.squareRoot()
        let d = e * 0.5.squareRoot()
        var points: [Pair] = []
        func add(_ along: Double, _ beside: Double) { points.append(Pair(along, beside)) }
        add(h, -r)
        add(h + k, -r)
        add(h + r, -k)
        add(h + r, 0)
        add(h + r, k)
        add(h + k, r)
        add(h, r)
        add(-h, r)
        add(-h - e, r)
        add(-h - s + d, s + d)
        add(-h - s, s)
        add(-h - s - d, s - d)
        add(-h - r, e)
        for _ in 0..<9 { add(-h - r, 0) }
        add(-h - r, -e)
        add(-h - s - d, -s + d)
        add(-h - s, -s)
        add(-h - s + d, -s - d)
        add(-h - e, -r)
        add(-h, -r)
        return points
    }

    /// A glad eye, or upside down a sleeping one: half a ring on two short legs.
    var arch: [Pair] {
        let line = wide * 0.5
        let middle = wide * 1.14
        let out = middle + line
        let inside = middle - line
        let q = Self.quarter
        let legs = -wide * 0.42
        var points: [Pair] = []
        func add(_ along: Double, _ beside: Double) { points.append(Pair(along, beside)) }
        add(0, -out)
        add(q * out, -out)
        add(out, -q * out)
        add(out, 0)
        add(out, q * out)
        add(q * out, out)
        add(0, out)
        add(legs, out)
        add(legs - q * line, out)
        add(legs - line, middle + q * line)
        add(legs - line, middle)
        add(legs - line, middle - q * line)
        add(legs - q * line, inside)
        add(legs, inside)
        add(0, inside)
        add(q * inside, inside)
        add(inside, q * inside)
        add(inside, 0)
        add(inside, -q * inside)
        add(q * inside, -inside)
        add(0, -inside)
        add(legs, -inside)
        add(legs - q * line, -inside)
        add(legs - line, -middle + q * line)
        add(legs - line, -middle)
        add(legs - line, -middle - q * line)
        add(legs - q * line, -out)
        add(legs, -out)
        return points
    }

    /// Whether each point of those two lists is reached by a line (1) or by a curve (3 points).
    static let joints = [3, 3, 1, 3, 3, 1, 3, 3, 1, 3, 3]
}
