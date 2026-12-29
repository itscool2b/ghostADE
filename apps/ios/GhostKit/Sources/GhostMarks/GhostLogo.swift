public import CoreGraphics
import GhostTheme
public import SwiftUI

/// The Ghost logo standing still (logoPaths.ts): the ghost in its navy cap, in its own colours
/// (`Palette.ghost` and those after it), fitted to the room it is given and centred. It is a little
/// wider than tall. Where there is only one colour it is `GhostInk`, and alive it is `LivingGhost`.
public struct GhostLogo: View {
    /// Its eyes shut.
    let asleep: Bool
    /// The small variant's eyes, which stay two at icon sizes: `smallEyesMaxWidth` and below.
    let smallEyes: Bool
    @Environment(\.ghostPalette) private var palette

    public init(asleep: Bool = false, smallEyes: Bool = false) {
        self.asleep = asleep
        self.smallEyes = smallEyes
    }

    /// The ghost for a drawn width: with the small variant's eyes at `smallEyesMaxWidth` and below.
    public init(width: CGFloat, asleep: Bool = false) {
        self.init(asleep: asleep, smallEyes: width <= Self.smallEyesMaxWidth)
    }

    /// Width over height of the box the ghost fills with its cap (1145 by 1000).
    public nonisolated static let aspectRatio: CGFloat =
        GhostLogoPaths.viewBox.width / GhostLogoPaths.viewBox.height

    /// The widest the ghost is drawn with the small variant's eyes.
    public nonisolated static let smallEyesMaxWidth: CGFloat = GhostLogoPaths.smallMaxWidth

    public var body: some View {
        let parts = (asleep ? GhostPose.asleep : .rest).parts(small: smallEyes)
        ZStack {
            ForEach(Array(parts.layers.enumerated()), id: \.offset) { _, layer in
                Fitted(unit: SVGPathParser.path(layer.steps)).fill(Color(palette.color(of: layer.part)))
            }
        }
        .aspectRatio(Self.aspectRatio, contentMode: .fit)
        .accessibilityHidden(true)
    }
}

/// The logo in one colour, for the few places that have only one: a widget in the tint a person gave
/// theirs, the Lock Screen. Its cap is set off from the ghost by a gap, and its eyes are cut right
/// through. Fill it with whatever the system tints.
public struct GhostInk: Shape {
    /// Its eyes shut.
    public var asleep: Bool

    public init(asleep: Bool = false) {
        self.asleep = asleep
    }

    public func path(in rect: CGRect) -> Path {
        Fitted(unit: asleep ? Self.sleeping : Self.awake).path(in: rect)
    }

    private static let steps = GhostShape.read(GhostLogoPaths.ink)
    private static let awake = SVGPathParser.path(steps)

    /// Its eyes are the last two of its shapes, a little under the logo's own: the shut ones take
    /// their place. Normalised, so they are holes by the default fill rule too.
    private static let sleeping: Path = {
        let ends = steps.indices.filter { steps[$0] == .close }
        let eyes = steps[(ends[ends.count - 3] + 1)...]
        let lower = GhostShape.points(Array(eyes))[0].y - GhostShape.points(GhostShape.eyes)[0].y
        var path = SVGPathParser.path(Array(steps[..<eyes.startIndex]))
        path.addPath(
            SVGPathParser.path(GhostPose.asleep.parts(small: false).eyes),
            transform: CGAffineTransform(translationX: 0, y: lower))
        return path.normalized(eoFill: true)
    }()
}

/// A path in the logo's own units, fitted to the rect it is given and centred.
private struct Fitted: Shape {
    let unit: Path

    func path(in rect: CGRect) -> Path {
        let box = GhostLogoPaths.viewBox
        let k = min(rect.width / box.width, rect.height / box.height)
        let x = rect.midX - box.width * k / 2
        let y = rect.midY - box.height * k / 2
        return unit.applying(CGAffineTransform(a: k, b: 0, c: 0, d: k, tx: x, ty: y))
    }
}

extension Palette {
    /// The colour of a part of the ghost.
    func color(of part: GhostPart) -> RGBA {
        switch part {
        case .under: ghostUnder
        case .body: ghost
        case .eyes: ghostEyes
        case .cap: ghostCap
        }
    }
}

/// "Ghost ADE" as the owner's sheet sets it (Logo.tsx's Wordmark): the ghost in its own colours and
/// the lettering in the ink of the words, beside each other or stacked. The lettering is an outline
/// and not type, so the name looks the same everywhere.
public struct Wordmark: View {
    private let size: CGFloat
    private let stacked: Bool
    private let cue: GhostCue?
    @Environment(\.ghostPalette) private var palette

    /// The name lettered at `size` points, with the ghost before it, or above it when `stacked`.
    /// Given a cue, the ghost in it is alive and does what the cue says.
    public init(size: CGFloat = 16, stacked: Bool = false, cue: GhostCue? = nil) {
        self.size = size
        self.stacked = stacked
        self.cue = cue
    }

    public var body: some View {
        let sheet = stacked ? GhostLogoPaths.over : GhostLogoPaths.before
        let width = size * sheet.ghost
        let layout =
            stacked
            ? AnyLayout(VStackLayout(spacing: size * (sheet.gap - Lettering.capitals)))
            : AnyLayout(HStackLayout(spacing: size * sheet.gap))
        layout {
            Group {
                if let cue {
                    LivingGhost(cue: cue)
                } else {
                    GhostLogo(width: width)
                }
            }
            .frame(width: width, height: width / GhostLogo.aspectRatio)
            Lettering()
                .fill(Color(palette.fg1))
                .frame(width: size * GhostLogoPaths.wordmarkWidth / Lettering.em, height: size)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Text(verbatim: "Ghost ADE"))
        .accessibilityAddTraits(.isImage)
    }
}

/// The lettering in a box one em high, on the line the sheet gives it.
private struct Lettering: Shape {
    static let em: CGFloat = 1000
    /// How far above the line it stands on its box begins, in the same units.
    private static let above: CGFloat = 855
    /// How far under the top of its box the capitals begin, in em: they are 0.71 high.
    static let capitals: CGFloat = 0.145

    func path(in rect: CGRect) -> Path {
        let k = rect.height / Self.em
        return Self.unit.applying(
            CGAffineTransform(a: k, b: 0, c: 0, d: k, tx: rect.minX, ty: rect.minY + Self.above * k))
    }

    private static let unit = (try? SVGPathParser.path(GhostLogoPaths.wordmark)) ?? Path()
}
