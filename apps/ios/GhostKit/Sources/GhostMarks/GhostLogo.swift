public import CoreGraphics
import GhostTheme
public import SwiftUI

/// The Ghost logo standing still (logoPaths.ts): the ghost in one flat colour, its eyes holes
/// whatever the fill rule, fitted to the rect it is given and centred. It is a little wider than
/// tall. Fill it with its own blue (`Palette.ghost`), or with whatever the system tints. Alive, it
/// is `LivingGhost`.
public struct GhostLogo: Shape {
    /// Its eyes shut.
    public var asleep: Bool
    /// The small variant's eyes, which stay two at icon sizes: `smallEyesMaxWidth` and below.
    public var smallEyes: Bool

    public init(asleep: Bool = false, smallEyes: Bool = false) {
        self.asleep = asleep
        self.smallEyes = smallEyes
    }

    /// The ghost for a drawn width: with the small variant's eyes at `smallEyesMaxWidth` and below.
    public init(width: CGFloat, asleep: Bool = false) {
        self.init(asleep: asleep, smallEyes: width <= Self.smallEyesMaxWidth)
    }

    /// Width over height of the ghost's own box (1092 by 1000).
    public static let aspectRatio: CGFloat = GhostLogoPaths.viewBox.width / GhostLogoPaths.viewBox.height

    /// The widest the ghost is drawn with the small variant's eyes.
    public static let smallEyesMaxWidth: CGFloat = GhostLogoPaths.smallMaxWidth

    public func path(in rect: CGRect) -> Path {
        let box = GhostLogoPaths.viewBox
        let k = min(rect.width / box.width, rect.height / box.height)
        let x = rect.midX - box.width * k / 2
        let y = rect.midY - box.height * k / 2
        return unit.applying(CGAffineTransform(a: k, b: 0, c: 0, d: k, tx: x, ty: y))
    }

    public func sizeThatFits(_ proposal: ProposedViewSize) -> CGSize {
        let box = GhostLogoPaths.viewBox
        switch (proposal.width, proposal.height) {
        case let (width?, height?):
            let k = min(width / box.width, height / box.height)
            return CGSize(width: box.width * k, height: box.height * k)
        case let (width?, nil):
            return CGSize(width: width, height: width / Self.aspectRatio)
        case let (nil, height?):
            return CGSize(width: height * Self.aspectRatio, height: height)
        case (nil, nil):
            return box
        }
    }

    private var unit: Path {
        switch (asleep, smallEyes) {
        case (false, false): Self.awake
        case (false, true): Self.smallAwake
        case (true, false): Self.sleeping
        case (true, true): Self.smallSleeping
        }
    }

    private static let awake = unit(.rest, small: false)
    private static let smallAwake = unit(.rest, small: true)
    private static let sleeping = unit(.asleep, small: false)
    private static let smallSleeping = unit(.asleep, small: true)

    /// The ghost in its own coordinates, normalised so the default fill rule draws the eyes as
    /// holes too.
    private static func unit(_ pose: GhostPose, small: Bool) -> Path {
        SVGPathParser.path(pose.steps(small: small)).normalized(eoFill: true)
    }
}

/// "Ghost ADE" as the owner's sheet sets it (Logo.tsx's Wordmark): the ghost in its own blue and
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
                    GhostLogo(width: width).fill(Color(palette.ghost))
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
