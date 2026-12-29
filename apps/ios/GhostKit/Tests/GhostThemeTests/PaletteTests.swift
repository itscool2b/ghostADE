import Foundation
import GhostTheme
import SwiftUI
import Testing

@Suite("RGBA")
struct RGBATests {
    @Test("parses the forms the tokens use")
    func parses() {
        #expect(RGBA(css: "#191817") == RGBA(hex: 0x191817))
        #expect(RGBA(css: "#fff") == RGBA(hex: 0xffffff))
        #expect(RGBA(css: "rgb(245 245 245 / 0.04)") == RGBA(hex: 0xf5f5f5, alpha: 0.04))
        #expect(RGBA(css: "rgb(0 0 0)") == RGBA(hex: 0))
        for bad in ["", "#12345", "#ggg", "rgb(1 2)", "rgb(256 0 0 / 1)", "rgb(1 2 3 / 2)", "red"] {
            #expect(RGBA(css: bad) == nil, "\(bad)")
        }
    }

    @Test("writes hex and keeps 8-bit values exact")
    func hex() {
        #expect(RGBA(hex: 0x0a0b0c).hex == "#0a0b0c")
        #expect(RGBA(hex: 0xf5f1e8, alpha: 0.5).description == "#f5f1e8 / 0.5")
        #expect(RGBA(r: 0.5, g: 0.5, b: 0.5).quantized == RGBA(hex: 0x808080))
    }

    @Test("mixes as CSS color-mix in sRGB and composites source over")
    func mixing() {
        // An ink mixed 16% into a pane, as CSS color-mix does it.
        let paper = RGBA(hex: 0xf5f1e8).mixed(0.16, into: RGBA(hex: 0x21201d)).quantized
        #expect(paper == RGBA(hex: 0x43413d))
        let half = RGBA(hex: 0xffffff, alpha: 0.5).over(RGBA(hex: 0x000000)).quantized
        #expect(half == RGBA(hex: 0x808080))
        #expect(RGBA(hex: 0x123456).over(RGBA(hex: 0xffffff)) == RGBA(hex: 0x123456))
    }

    @Test("measures WCAG contrast")
    func contrast() {
        #expect(abs(RGBA(hex: 0).contrast(with: RGBA(hex: 0xffffff)) - 21) < 1e-9)
        #expect(RGBA(hex: 0x777777).contrast(with: RGBA(hex: 0x777777)) == 1)
        #expect(abs(RGBA(hex: 0xffffff).luminance - 1) < 1e-12)
    }

    @Test("bridges to SwiftUI")
    func color() {
        let resolved = Color(RGBA(hex: 0xff8000, alpha: 0.25)).resolve(in: EnvironmentValues())
        #expect(abs(Double(resolved.opacity) - 0.25) < 1e-6)
    }
}

@Suite("Ghost's two looks")
struct PaletteTests {
    @Test("holds Ghost Dark and Ghost Light, and nothing else")
    func both() {
        #expect(Palettes.all.map(\.isDark) == [true, false])
        for dark in [true, false] {
            let palette = Palettes.palette(dark: dark)
            #expect(palette.isDark == dark)
            #expect(palette.ansi.count == 16)
        }
    }

    @Test("keeps the desktop's own values")
    func values() {
        let dark = Palettes.palette(dark: true)
        #expect(dark.window == RGBA(hex: 0x090909))
        #expect(dark.page == RGBA(hex: 0x101010))
        #expect(dark.pane == RGBA(hex: 0x101010))
        #expect(dark.raised == RGBA(hex: 0x1a1a1a))
        #expect(dark.primary == RGBA(hex: 0xf3f3f3))
        #expect(dark.accentFill == RGBA(hex: 0x90d5fd))
        #expect(dark.accentLine == RGBA(hex: 0x90d5fd))
        // Light is white all through, with the ghost's blue on Send and a deeper one for lines and words.
        let light = Palettes.palette(dark: false)
        for layer in [light.window, light.page, light.pane, light.raised] {
            #expect(layer == RGBA(hex: 0xffffff))
        }
        #expect(light.primary == RGBA(hex: 0x0d0d0d))
        #expect(light.accentFill == RGBA(hex: 0x90d5fd))
        #expect(light.onAccent == RGBA(hex: 0x0d0d0d))
        #expect(light.accentLine == RGBA(hex: 0x146ef5))
        #expect(light.accent == RGBA(hex: 0x0f5bd6))
        #expect(light.greenLine == RGBA(hex: 0x0f9548))
    }

    @Test("draws its layers, inks and lines in plain greys")
    func greys() {
        for palette in Palettes.all {
            let greys: [(String, RGBA)] = [
                ("window", palette.window), ("page", palette.page), ("pane", palette.pane),
                ("raised", palette.raised), ("card", palette.card), ("row", palette.row),
                ("surface1", palette.surface1), ("surface2", palette.surface2),
                ("surface3", palette.surface3), ("surface4", palette.surface4),
                ("overlay", palette.overlay), ("line", palette.line), ("lineStrong", palette.lineStrong),
                ("rim", palette.rim), ("rimStrong", palette.rimStrong),
                ("fg1", palette.fg1), ("fg2", palette.fg2), ("fg3", palette.fg3), ("fg4", palette.fg4),
                ("primary", palette.primary), ("chosen", palette.chosen), ("hover", palette.hover),
                ("inkControl", palette.inkControl), ("paper", palette.paper),
                ("codeBackground", palette.codeBackground), ("switchOn", palette.switchOn),
            ]
            for (name, grey) in greys {
                #expect(grey.r == grey.g && grey.g == grey.b, "\(name) \(palette.isDark ? "dark" : "light"): \(grey)")
            }
        }
    }

    @Test("draws the ghost in its own blue with white eyes in both, its cap a step lighter in dark")
    func ghost() {
        for palette in Palettes.all {
            #expect(palette.ghost == RGBA(hex: 0x90d5fd))
            #expect(palette.ghostEyes == RGBA(hex: 0xffffff))
            // Its cap is seen on the window, as a sign has to be, and its brim's underside is deeper.
            #expect(palette.ghostCap.contrast(with: palette.window) >= 3)
            #expect(palette.ghostUnder.luminance < palette.ghostCap.luminance)
        }
        #expect(Palettes.palette(dark: false).ghostCap == RGBA(hex: 0x243a5e))
        #expect(Palettes.palette(dark: true).ghostCap == RGBA(hex: 0x3a5d97))
    }

    @Test("cuts a row and a switch for the phone")
    func surfaces() {
        let dark = Palettes.palette(dark: true)
        #expect(dark.card == RGBA(hex: 0xffffff, alpha: 0.03))
        #expect(dark.row == RGBA(hex: 0x171717))
        // The ink is near white, which would swallow the knob.
        #expect(dark.switchOn == dark.fg3)
        let light = Palettes.palette(dark: false)
        #expect(light.card == RGBA(hex: 0x000000, alpha: 0.025))
        #expect(light.row == RGBA(hex: 0xf9f9f9))
        #expect(light.switchOn == light.primary)
        for palette in Palettes.all {
            #expect(palette.switchOn.contrast(with: RGBA(hex: 0xffffff)) >= 1.6)
        }
    }

    @Test("sets the paper as the desktop's sent message")
    func paper() {
        for palette in Palettes.all {
            // The ink mixed into the pane, a little less of it in light, with the ink for the words.
            let share = palette.isDark ? 0.065 : 0.045
            #expect(palette.paper == palette.fg1.mixed(share, into: palette.pane).quantized)
            #expect(palette.onPaper == palette.fg1)
        }
    }

    @Test("keeps the ink ladder's strengths from tokens.css")
    func ink() {
        func strengths(_ p: Palette) -> [Double] {
            [p.card, p.inkControl, p.inkHover, p.inkActive, p.chosen, p.rim, p.rimStrong].map(\.a)
        }
        #expect(strengths(Palettes.palette(dark: true)) == [0.03, 0.055, 0.09, 0.14, 0.09, 0.075, 0.13])
        #expect(strengths(Palettes.palette(dark: false)) == [0.025, 0.045, 0.07, 0.1, 0.06, 0.07, 0.12])
    }
}
