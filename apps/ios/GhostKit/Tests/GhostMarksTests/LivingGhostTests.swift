import CoreGraphics
import Foundation
@testable import GhostMarks
import Testing

/// What `node apps/ios/scripts/write-ghost-goldens.mts` read from the desktop's own ghost.
private struct Goldens: Decodable {
    struct Drawn: Decodable {
        let name: String
        let pose: [Double]
        let small: Bool
        /// The path of each of its layers, in the order they are drawn.
        let layers: [String]
    }

    struct Told: Decodable {
        let frame: Int
        let what: String
    }

    struct Kept: Decodable {
        let frame: Int
        let pose: [Double]
        let stance: [Double]
        let gone: Bool
        let quick: Bool
        let rest: Double
        let behind: String?
        let stars: String?
        let before: String?
    }

    struct Life: Decodable {
        let name: String
        let seed: Int
        let calm: Bool
        let frames: Int
        let told: [Told]
        let moments: [Kept]
    }

    let tricks: [String: Double]
    let framesPerSecond: Double
    let poses: [Drawn]
    let lives: [Life]

    static func load() throws -> Goldens {
        try JSONDecoder().decode(Goldens.self, from: Data(GhostGoldens.json.utf8))
    }
}

private func points(_ step: SVGPathParser.Command) -> [CGPoint] {
    switch step {
    case .move(let point), .line(let point): [point]
    case .quad(let to, let control): [to, control]
    case .curve(let to, let control1, let control2): [to, control1, control2]
    case .close: []
    }
}

/// Whether two steps are of one kind, with their points within `near` of each other.
private func same(_ a: SVGPathParser.Command, _ b: SVGPathParser.Command, near: CGFloat) -> Bool {
    switch (a, b) {
    case (.move, .move), (.line, .line), (.quad, .quad), (.curve, .curve), (.close, .close): break
    default: return false
    }
    return zip(points(a), points(b)).allSatisfy { abs($0.x - $1.x) <= near && abs($0.y - $1.y) <= near }
}

/// The first step of a drawing that is not the golden path's, in words, or nil when all are.
private func strayed(_ steps: [SVGPathParser.Command], from golden: String, near: CGFloat) throws -> String? {
    let expected = try SVGPathParser.commands(golden)
    if steps.count != expected.count { return "\(steps.count) steps, not \(expected.count)" }
    for (index, (mine, theirs)) in zip(steps, expected).enumerated() where !same(mine, theirs, near: near) {
        return "step \(index) is \(mine), not \(theirs)"
    }
    return nil
}

@Suite("The living ghost")
struct LivingGhostTests {
    /// The desktop writes its points to a tenth of a unit.
    private static let rounding: CGFloat = 0.06

    @Test("draws every pose as the desktop does")
    func poses() throws {
        for golden in try Goldens.load().poses {
            let n = golden.pose
            let pose = GhostPose(
                time: n[0], ripple: n[1], look: Pair(n[2], n[3]), shut: n[4], glad: n[5], turn: n[6], flare: n[7])
            let layers = pose.parts(small: golden.small).layers
            #expect(layers.count == golden.layers.count)
            for (index, (mine, theirs)) in zip(layers, golden.layers).enumerated() {
                let wrong = try strayed(mine.steps, from: theirs, near: Self.rounding)
                #expect(wrong == nil, "\(golden.name), layer \(index): \(wrong ?? "")")
            }
        }
    }

    @Test("leads the same life as the desktop's, told the same things")
    func lives() throws {
        let goldens = try Goldens.load()
        for golden in goldens.lives {
            var life = GhostLife(seed: golden.seed)
            life.calm = golden.calm
            var kept = golden.moments[...]
            var rest = 0.0
            for frame in 0..<golden.frames {
                for told in golden.told where told.frame == frame {
                    if let mood = GhostMood(rawValue: told.what) {
                        life.mood = mood
                        continue
                    }
                    switch told.what {
                    case "cheer": life.cheer()
                    case "twirl": life.twirl()
                    case "vanish": life.vanish()
                    case "appear": life.appear()
                    case "rest": life.skip(rest)
                    default: Issue.record("\(golden.name): nobody can be told to \(told.what)")
                    }
                }
                let moment = life.step(1 / goldens.framesPerSecond)
                rest = moment.rest
                guard let expected = kept.first, expected.frame == frame else { continue }
                kept.removeFirst()
                let wrong = try Self.difference(between: moment, and: expected)
                #expect(wrong == nil, "\(golden.name), frame \(frame): \(wrong ?? "")")
            }
            #expect(kept.isEmpty, "\(golden.name)")
        }
    }

    private static func difference(between moment: GhostMoment, and golden: Goldens.Kept) throws -> String? {
        let (pose, stance) = (moment.pose, moment.stance)
        let mine = [
            pose.time, pose.ripple, pose.look.x, pose.look.y, pose.shut, pose.glad, pose.turn, pose.flare,
            stance.y, stance.lean, stance.wide, stance.tall, moment.rest,
        ]
        let theirs = golden.pose + golden.stance + [golden.rest]
        for (index, (a, b)) in zip(mine, theirs).enumerated() where abs(a - b) > 1e-4 {
            return "number \(index) is \(a), not \(b)"
        }
        if moment.gone != golden.gone || moment.quick != golden.quick {
            return "gone \(moment.gone), quick \(moment.quick)"
        }
        let layers = [
            (moment.magic.behind, golden.behind), (moment.magic.stars, golden.stars),
            (moment.magic.before, golden.before),
        ]
        for (steps, path) in layers {
            // A dot's middle and size are both rounded, so its points are up to twice as far off.
            if let path, let wrong = try strayed(steps, from: path, near: 0.2) { return wrong }
        }
        return nil
    }

    @Test("takes as long over a trick as the desktop's")
    func tricks() throws {
        let goldens = try Goldens.load()
        let seconds = Dictionary(uniqueKeysWithValues: GhostTrick.allCases.map { ($0.rawValue, $0.seconds) })
        #expect(seconds == goldens.tricks)
    }

    @Test("a cue is new each time something is asked of the ghost")
    func cues() {
        var cue = GhostCue()
        #expect(cue.act == nil)
        cue.twirl()
        let first = cue
        #expect(first.act == .twirl)
        cue.twirl()
        #expect(cue.act == .twirl && cue != first)
        cue.cheer()
        #expect(cue.act == .cheer)
        cue.pop()
        #expect(cue.act == .pop)
    }
}
