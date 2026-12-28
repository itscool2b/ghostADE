import CoreGraphics
import GhostTheme
public import SwiftUI

/// A line of a drawing: its path in the drawing's own units, how it is inked, and when it draws
/// itself.
struct DrawingLine: Sendable, Equatable {
    enum Tone: Sendable, Equatable {
        /// The drawing's line: the theme's ink a step back from the words beside it.
        case plain
        /// What the eye should land on: the ink of the words.
        case ink
        /// What only fills the picture in: the plain line at 40%.
        case faded
    }

    let tone: Tone
    /// It goes round something made of paper, which hides what is behind it.
    let sheet: Bool
    /// Its turn as the drawing arrives.
    let turn: Int
    /// Path data that `SVGPathParser` reads.
    let path: String
}

/// Where a drawing's ghost is at home, its top left corner and its width in the drawing's own
/// units, and what it is up to.
struct DrawingGhost: Sendable, Equatable {
    let x: CGFloat
    let y: CGFloat
    let width: CGFloat
    let mood: GhostMood
}

/// One of the desktop's drawings (Drawings.tsx, through `write-drawings.mts`): the thing a page is
/// about in its hand-drawn line, and the ghost at home in it, the one spot of colour. As it
/// arrives its lines draw themselves once, each in its turn, and the ghost rises into its place
/// from behind them. After that only the ghost moves, and it only looks about and blinks. Under
/// Reduce Motion the drawing is there, complete and still. It is hidden from VoiceOver: the words
/// beside it say what it shows.
public struct HandDrawing: View {
    private let drawing: GhostDrawing
    @State private var arrived: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    public init(_ drawing: GhostDrawing) {
        self.init(drawing, arrived: false)
    }

    /// With `arrived` it is complete from its first frame.
    init(_ drawing: GhostDrawing, arrived: Bool) {
        self.drawing = drawing
        _arrived = State(initialValue: arrived)
    }

    public var body: some View {
        let box = drawing.viewBox
        GeometryReader { area in
            let scale = min(area.size.width / box.width, area.size.height / box.height)
            ZStack(alignment: .topLeading) {
                lines(drawing.behind, scale: scale)
                ghost(scale: scale)
                lines(drawing.before, scale: scale)
            }
        }
        .aspectRatio(box.width / box.height, contentMode: .fit)
        .accessibilityHidden(true)
        .onAppear { arrived = true }
    }

    private var there: Bool { arrived || reduceMotion }

    private func lines(_ lines: [DrawingLine], scale: CGFloat) -> some View {
        ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
            DrawnLine(line: line, scale: scale, there: there, still: reduceMotion)
        }
    }

    /// The ghost comes up once most of the lines stand, with a little spring to it.
    private func ghost(scale: CGFloat) -> some View {
        let home = drawing.ghost
        let width = home.width * scale
        let height = width / GhostLogo.aspectRatio
        return LivingGhost(home.mood, calm: true)
            .frame(width: width, height: height)
            .opacity(there ? 1 : 0)
            .animation(reduceMotion ? nil : .easeOut(duration: 0.12).delay(0.54), value: there)
            .offset(y: there ? 0 : height * 0.55)
            .animation(reduceMotion ? nil : .spring(duration: 0.42, bounce: 0.2).delay(0.54), value: there)
            .offset(x: home.x * scale, y: home.y * scale)
    }
}

/// A line that draws itself in its turn, over the paper it goes round, if there is any. The paper is
/// there as its line goes round it.
private struct DrawnLine: View {
    let line: DrawingLine
    let scale: CGFloat
    let there: Bool
    let still: Bool
    @Environment(\.ghostPalette) private var palette

    var body: some View {
        // Read here, once for the drawing, and not again for every frame of the line's way.
        let trace = Trace(line: (try? SVGPathParser.path(line.path)) ?? Path(), scale: scale)
        let turn = Double(line.turn) * 0.11
        ZStack {
            if line.sheet {
                trace.fill(Color(palette.overlay))
                    .opacity(there ? 1 : 0)
                    .animation(still ? nil : .easeOut(duration: 0.24).delay(turn), value: there)
            }
            trace.trim(from: 0, to: there ? 1 : 0)
                .stroke(
                    ink,
                    style: StrokeStyle(lineWidth: GhostDrawing.lineWidth * scale, lineCap: .round, lineJoin: .round))
                .animation(
                    still ? nil : .timingCurve(0.32, 0.72, 0, 1, duration: 0.9).delay(turn), value: there)
        }
    }

    private var ink: Color {
        switch line.tone {
        case .plain: Color(palette.fg3)
        case .ink: Color(palette.fg1)
        case .faded: Color(palette.fg3).opacity(0.4)
        }
    }
}

/// A line of a drawing at the size it is drawn, from the top left.
private struct Trace: Shape {
    let line: Path
    let scale: CGFloat

    func path(in rect: CGRect) -> Path {
        line.applying(CGAffineTransform(scaleX: scale, y: scale))
    }
}
