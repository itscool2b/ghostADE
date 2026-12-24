import CoreGraphics
@testable import GhostMarks
import SwiftUI
import Testing

@Suite("Drawings")
struct DrawingTests {
    @Test("every drawing's lines read as paths and stay in its box")
    func lines() throws {
        for drawing in GhostDrawing.allCases {
            let box = drawing.viewBox
            #expect(box.width > 0 && box.height > 0, "\(drawing)")
            #expect(!(drawing.behind + drawing.before).isEmpty, "\(drawing)")
            for line in drawing.behind + drawing.before {
                let bounds = try SVGPathParser.path(line.path).boundingRect
                #expect(bounds.width > 0 || bounds.height > 0, "\(drawing)")
                // The wobble moves a line about a unit at most: it never leaves the frame by more.
                #expect(bounds.minX >= -2 && bounds.minY >= -2, "\(drawing): \(bounds)")
                #expect(bounds.maxX <= box.width + 2 && bounds.maxY <= box.height + 2, "\(drawing): \(bounds)")
                #expect((0...12).contains(line.turn), "\(drawing)")
            }
        }
        #expect(GhostDrawing.lineWidth == 1.5 && GhostDrawing.width == 132)
    }

    @Test("the ghost is at home in every drawing, inside its box and large enough for its own eyes")
    func ghosts() {
        for drawing in GhostDrawing.allCases {
            let (ghost, box) = (drawing.ghost, drawing.viewBox)
            #expect(ghost.x >= 0 && ghost.x + ghost.width <= box.width, "\(drawing)")
            #expect(ghost.y >= 0 && ghost.y + ghost.width / GhostLogo.aspectRatio <= box.height, "\(drawing)")
            #expect(ghost.width * GhostDrawing.width / box.width > GhostLogo.smallEyesMaxWidth, "\(drawing)")
        }
        #expect(GhostDrawing.bell.ghost.mood == .asleep)
    }

    @Test("draws at a size without failing")
    @MainActor
    func renders() throws {
        for drawing in GhostDrawing.allCases {
            let renderer = ImageRenderer(content: HandDrawing(drawing, arrived: true).frame(width: 120, height: 72))
            renderer.scale = 2
            let image = try #require(renderer.cgImage, "\(drawing)")
            #expect(image.width == 240 && image.height == 144, "\(drawing)")
        }
    }
}
