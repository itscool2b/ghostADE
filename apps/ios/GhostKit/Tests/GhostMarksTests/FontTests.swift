import CoreText
import Foundation
@testable import GhostMarks
import SwiftUI
import Testing

private func family(_ font: CTFont) -> String { CTFontCopyFamilyName(font) as String }

/// Whether the font is one of Timeless Sans's instances, by either of its family names.
private func isTimeless(_ font: CTFont) -> Bool { family(font).hasPrefix("Timeless Sans") }

private func named(_ instance: String, size: CGFloat = 100) -> CTFont {
    CTFontCreateWithName(instance as CFString, size, nil)
}

private func glyphWidth(_ font: CTFont, _ character: Character) -> CGFloat {
    var units = Array(String(character).utf16)
    var glyphs = [CGGlyph](repeating: 0, count: units.count)
    CTFontGetGlyphsForCharacters(font, &units, &glyphs, units.count)
    return CTFontGetBoundingRectsForGlyphs(font, .horizontal, glyphs, nil, glyphs.count).width
}

/// The width of a shaped line, so OpenType features apply.
private func lineWidth(_ font: CTFont, _ text: String) -> CGFloat {
    let string = NSAttributedString(string: text, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
    return CGFloat(CTLineGetTypographicBounds(CTLineCreateWithAttributedString(string), nil, nil, nil))
}

@Suite("Fonts")
struct FontTests {
    @Test("registers Timeless Sans and Geist Mono once, each with its license beside it")
    func registers() throws {
        #expect(GhostFonts.register())
        #expect(GhostFonts.register())
        #expect(GhostFonts.fontURLs.map(\.lastPathComponent) == ["TimelessSans.ttf", "GeistMono[wght].ttf"])
        #expect(isTimeless(named(GhostFonts.sansPostScriptName)))
        #expect(family(named(GhostFonts.monoPostScriptName)) == "Geist Mono")
        // Timeless Sans may only be passed on with its maker's contract.
        let folder = try #require(GhostFonts.fontURLs.first).deletingLastPathComponent()
        let contract = try String(contentsOf: folder.appendingPathComponent("LICENSE-TimelessSans.txt"), encoding: .utf8)
        #expect(contract.contains("Timeless Free Font License"))
        #expect(contract.contains("Copyright 2026 Timeless Ventures Private Limited"))
        let license = try String(contentsOf: folder.appendingPathComponent("OFL.txt"), encoding: .utf8)
        #expect(license.contains("SIL OPEN FONT LICENSE Version 1.1"))
    }

    // SwiftUI asks for the instances by name (GhostFont.dynamic), and CoreText finds them in the
    // font's own table. A name it does not know would give another face without a word.
    @Test("finds every instance the scale asks for, each heavier than the one before", arguments: [false, true])
    func instances(bold: Bool) {
        #expect(GhostFonts.register())
        for statementCut in [false, true] {
            var widths: [CGFloat] = []
            for weight in GhostWeight.allCases {
                let name = GhostFont.instance(weight, mono: false, statementCut: statementCut, bold: bold)
                let slanted = GhostFont.instance(weight, mono: false, statementCut: statementCut, italic: true, bold: bold)
                #expect(isTimeless(named(name)), "\(name)")
                #expect(isTimeless(named(slanted)), "\(slanted)")
                widths.append(glyphWidth(named(name), "H"))
                #expect(glyphWidth(named(name), "H") < glyphWidth(named(slanted), "H"), "\(slanted)")
            }
            #expect(widths == widths.sorted() && Set(widths).count == widths.count, "\(widths)")
        }
        for weight in GhostWeight.allCases {
            let name = GhostFont.instance(weight, mono: true, bold: bold)
            #expect(family(named(name)) == "Geist Mono", "\(name)")
        }
    }

    @Test("sets a statement in its own cut, as the desktop does")
    func statement() {
        let text = GhostFont.ctFont(size: 100, weight: 500, mono: false, tabular: false)
        let cut = GhostFont.ctFont(size: 100, weight: 500, mono: false, statementCut: true, tabular: false)
        let variation = CTFontCopyVariation(cut) as? [NSNumber: NSNumber]
        #expect(variation?[NSNumber(value: GhostFont.stylAxis)]?.doubleValue == 100)
        // Another drawing of the same letter, and by name the same one.
        #expect(glyphWidth(cut, "a") < glyphWidth(text, "a"))
        let byName = named(GhostFont.instance(.medium, mono: false, statementCut: true))
        #expect(abs(glyphWidth(byName, "a") - glyphWidth(cut, "a")) < 0.1)
        // The desktop's .g-statement: 28/32, medium, tracked in by 0.022 em; and its large one.
        let statement = GhostTextStyle.statement
        #expect(statement.size == 28 && statement.lineHeight == 32 && statement.tracking == -0.022)
        let opening = GhostTextStyle.opening
        #expect(opening.size == 38 && opening.lineHeight == 42 && opening.tracking == -0.034)
        #expect([statement, opening].allSatisfy { $0.statementCut && !$0.mono && $0.weight == .medium })
        #expect([GhostTextStyle.display, .title, .heading, .chat, .code].allSatisfy { !$0.statementCut })
    }

    @Test("sets 420, 510 and 600 on the wght axis, and the axis changes the drawing")
    func weights() {
        #expect(GhostWeight.allCases.map(\.value) == [420, 510, 600])
        for mono in [false, true] {
            var widths: [CGFloat] = []
            for weight in [400, 420, 510, 600] as [CGFloat] {
                let font = GhostFont.ctFont(size: 100, weight: weight, mono: mono, tabular: false)
                #expect(mono ? family(font) == "Geist Mono" : isTimeless(font))
                // CoreText leaves an axis at its default, 400 in Geist Mono, out of what it reports.
                let variation = CTFontCopyVariation(font) as? [NSNumber: NSNumber]
                let reported = variation?[NSNumber(value: GhostFont.wghtAxis)]?.doubleValue ?? 400
                #expect(reported == Double(weight), "wght \(weight)")
                widths.append(glyphWidth(font, "H"))
            }
            // Heavier is wider, step by step, so the variation reaches the outlines.
            #expect(widths == widths.sorted() && Set(widths).count == widths.count, "\(widths)")
        }
    }

    @Test("sets tabular figures for times, and proportional ones elsewhere")
    func tabular() {
        let tabular = GhostFont.ctFont(size: 12, weight: 420, mono: false, tabular: true)
        let widths = "0123456789".map { lineWidth(tabular, String(repeating: $0, count: 4)) }
        // Two sevens stand a hair closer together than any other pair.
        #expect((widths.max() ?? 0) - (widths.min() ?? 0) < 0.25, "\(widths)")
        let proportional = GhostFont.ctFont(size: 12, weight: 420, mono: false, tabular: false)
        #expect(lineWidth(proportional, "1111") < lineWidth(proportional, "0000"))
    }

    @Test("keeps the type scale")
    func scale() {
        let roles: [(GhostTextStyle, CGFloat, CGFloat, GhostWeight, Bool)] = [
            (.caption, 11, 16, .regular, false), (.small, 12, 16, .regular, false),
            (.interface, 13, 20, .regular, false), (.chat, 14, 22, .regular, false),
            (.prose, 15, 24, .regular, false), (.heading, 17, 24, .semibold, false),
            (.title, 22, 28, .medium, false), (.display, 26, 32, .medium, false),
            (.code, 13, 20, .regular, true), (.terminal, 12.5, 18, .regular, true),
            (.rowTitle, 15, 21, .medium, false), (.meta, 13, 18, .regular, false),
            (.time, 12, 16, .regular, false), (.composer, 16, 22, .regular, false),
            (.sheetTitle, 18, 24, .medium, false), (.barTitle, 16, 22, .medium, false),
        ]
        for (style, size, lineHeight, weight, mono) in roles {
            #expect(style.size == size && style.lineHeight == lineHeight && style.weight == weight && style.mono == mono)
        }
        #expect(GhostTextStyle.heading.tracking == -0.01)
        #expect(GhostTextStyle.title.tracking == -0.015)
        #expect(GhostTextStyle.display.tracking == -0.02)
        #expect(GhostTextStyle.time.tabular)
        #if os(macOS)
        #expect(GhostFont.scaled(15, relativeTo: .body) == 15)
        #endif
        #expect(GhostFont.bolder(420) == 600)
        #expect(GhostFont.bolder(800) == 800)
    }
}
