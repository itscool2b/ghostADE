import CoreText
import Foundation
public import SwiftUI
import Synchronization
#if canImport(UIKit)
import UIKit
#endif

/// Ghost's three weights, on the faces' variable `wght` axis at the grade the desktop takes on macOS.
public enum GhostWeight: Sendable, CaseIterable {
    case regular
    case medium
    case semibold

    /// The `wght` axis value: 420, 510 or 600.
    public var value: CGFloat {
        switch self {
        case .regular: 420
        case .medium: 510
        case .semibold: 600
        }
    }
}

/// A role in Ghost's type scale: size and line height in points, tracking in em, weight and face,
/// and the text style whose Dynamic Type curve it follows.
public struct GhostTextStyle: Sendable, Hashable {
    public var size: CGFloat
    public var lineHeight: CGFloat
    /// Letter spacing as a fraction of the size, as CSS `em` (negative tightens).
    public var tracking: CGFloat
    public var weight: GhostWeight
    public var mono: Bool
    /// The other cut of Timeless Sans, which the few statements are set in: never a label, a control
    /// or a row. Its maker calls that cut Sans, and the one for text Grotesk.
    public var statementCut: Bool
    /// Tabular figures, so times and counts do not jitter.
    public var tabular: Bool
    public var relativeTo: Font.TextStyle

    public init(
        size: CGFloat, lineHeight: CGFloat, tracking: CGFloat = 0, weight: GhostWeight = .regular,
        mono: Bool = false, statementCut: Bool = false, tabular: Bool = false, relativeTo: Font.TextStyle
    ) {
        self.size = size
        self.lineHeight = lineHeight
        self.tracking = tracking
        self.weight = weight
        self.mono = mono
        self.statementCut = statementCut
        self.tabular = tabular
        self.relativeTo = relativeTo
    }

    // The desktop's scale (tokens.css).
    /// 11/16: keycaps and the smallest labels.
    public static let caption = GhostTextStyle(size: 11, lineHeight: 16, relativeTo: .caption2)
    /// 12/16: the desktop's meta line.
    public static let small = GhostTextStyle(size: 12, lineHeight: 16, relativeTo: .caption)
    /// 13/20: the desktop's interface text.
    public static let interface = GhostTextStyle(size: 13, lineHeight: 20, relativeTo: .footnote)
    /// 14/22: the desktop's chat text.
    public static let chat = GhostTextStyle(size: 14, lineHeight: 22, relativeTo: .subheadline)
    /// 15/24: prose, the phone's body.
    public static let prose = GhostTextStyle(size: 15, lineHeight: 24, relativeTo: .subheadline)
    /// 17/24 semibold.
    public static let heading = GhostTextStyle(
        size: 17, lineHeight: 24, tracking: -0.01, weight: .semibold, relativeTo: .headline)
    /// 22/28 medium.
    public static let title = GhostTextStyle(
        size: 22, lineHeight: 28, tracking: -0.015, weight: .medium, relativeTo: .title2)
    /// 26/32 medium.
    public static let display = GhostTextStyle(
        size: 26, lineHeight: 32, tracking: -0.02, weight: .medium, relativeTo: .title)
    /// 13/20 Geist Mono: code blocks and inline code.
    public static let code = GhostTextStyle(size: 13, lineHeight: 20, mono: true, relativeTo: .footnote)
    /// 12.5/18 Geist Mono: terminal output.
    public static let terminal = GhostTextStyle(size: 12.5, lineHeight: 18, mono: true, relativeTo: .caption)
    /// 28/32 medium in the statements' cut: a statement, as the desktop's `.g-statement` (the
    /// pairing sheet's question, a locked app's name). Never a label.
    public static let statement = GhostTextStyle(
        size: 28, lineHeight: 32, tracking: -0.022, weight: .medium, statementCut: true, relativeTo: .title)
    /// 38/42, tighter still: the one line a whole screen is about, as the desktop's large statement.
    public static let opening = GhostTextStyle(
        size: 38, lineHeight: 42, tracking: -0.034, weight: .medium, statementCut: true, relativeTo: .largeTitle)

    // The phone remote's scale (apps/web/app/styles/remote.css).
    /// 15/21 medium: a chat row's title.
    public static let rowTitle = GhostTextStyle(size: 15, lineHeight: 21, weight: .medium, relativeTo: .subheadline)
    /// 13/18: meta lines, in fg-3.
    public static let meta = GhostTextStyle(size: 13, lineHeight: 18, relativeTo: .footnote)
    /// 12/16 with tabular figures: times and elapsed counters.
    public static let time = GhostTextStyle(size: 12, lineHeight: 16, tabular: true, relativeTo: .caption)
    /// 16/22: the composer.
    public static let composer = GhostTextStyle(size: 16, lineHeight: 22, relativeTo: .callout)
    /// 18/24 medium: a sheet's title.
    public static let sheetTitle = GhostTextStyle(size: 18, lineHeight: 24, weight: .medium, relativeTo: .title3)
    /// 16/22 medium: a bar's title.
    public static let barTitle = GhostTextStyle(size: 16, lineHeight: 22, weight: .medium, relativeTo: .callout)
}

/// SwiftUI fonts in Timeless Sans and Geist Mono at Ghost's weights, scaled with Dynamic Type. A
/// font is sized for the text size in effect when it is made; `View.ghostFont(_:)` also follows a
/// change while the view is on screen and sets the style's line height and tracking.
///
/// The desktop asks Timeless Sans for a few of its other letters (`ss01` to `ss07`). The phone sets
/// it as it comes: a font SwiftUI scales itself is asked for by an instance's name, which has no room
/// for a feature, and one screen has one set of letters.
public enum GhostFont {
    /// Timeless Sans at `size`, scaled by SwiftUI as `relativeTo` scales, live, as Dynamic Type asks.
    public static func ui(
        _ size: CGFloat, weight: GhostWeight = .regular, italic: Bool = false, relativeTo: Font.TextStyle = .body
    ) -> Font {
        dynamic(
            size: size, weight: weight, mono: false, italic: italic, tabular: false, relativeTo: relativeTo, bold: false)
    }

    /// Geist Mono at `size`, scaled by SwiftUI as `relativeTo` scales.
    public static func mono(_ size: CGFloat, weight: GhostWeight = .regular, relativeTo: Font.TextStyle = .body) -> Font {
        dynamic(size: size, weight: weight, mono: true, tabular: false, relativeTo: relativeTo, bold: false)
    }

    /// A face SwiftUI scales itself with Dynamic Type, by its named instance. Text Styles scale fonts
    /// this way, and accessibility checks recognise it.
    static func dynamic(
        size: CGFloat, weight: GhostWeight, mono: Bool, statementCut: Bool = false, italic: Bool = false,
        tabular: Bool, relativeTo: Font.TextStyle, bold: Bool
    ) -> Font {
        GhostFonts.register()
        let name = instance(weight, mono: mono, statementCut: statementCut, italic: italic, bold: bold)
        let font = Font.custom(name, size: size, relativeTo: relativeTo)
        return tabular ? font.monospacedDigit() : font
    }

    /// The PostScript name of the instance nearest a weight: 420, 500 or 600 in Timeless Sans, 400,
    /// 500 or 600 in Geist Mono. Bold Text takes one a good step heavier. Geist Mono has no italic.
    static func instance(
        _ weight: GhostWeight, mono: Bool, statementCut: Bool = false, italic: Bool = false, bold: Bool = false
    ) -> String {
        if mono {
            let step =
                switch (weight, bold) {
                case (.regular, false): "Regular"
                case (.medium, false): "Medium"
                case (.semibold, false), (.regular, true): "SemiBold"
                case (.medium, true): "Bold"
                case (.semibold, true): "ExtraBold"
                }
            return "GeistMono-\(step)"
        }
        let step =
            switch (weight, bold) {
            case (.regular, false): "Regular"
            case (.medium, false): "Medium"
            case (.semibold, false), (.regular, true): "Semibold"
            case (.medium, true): "Bold"
            case (.semibold, true): "Black"
            }
        return "TimelessSans-\(statementCut ? "Sans" : "Grotesk")\(step)\(italic ? "Italic" : "")"
    }

    /// A size that never scales: marks, anything drawn to a fixed box.
    public static func fixed(_ size: CGFloat, weight: GhostWeight = .regular, mono: Bool = false) -> Font {
        font(size: size, weight: weight.value, mono: mono, tabular: false)
    }

    /// A role's font, scaled by SwiftUI with Dynamic Type.
    public static func font(_ style: GhostTextStyle) -> Font {
        dynamic(
            size: style.size, weight: style.weight, mono: style.mono, statementCut: style.statementCut,
            tabular: style.tabular, relativeTo: style.relativeTo, bold: false)
    }

    /// A role's font at a given Dynamic Type size, with Bold Text on or off.
    public static func font(_ style: GhostTextStyle, dynamicTypeSize: DynamicTypeSize, boldText: Bool = false) -> Font {
        font(
            size: scaled(style.size, relativeTo: style.relativeTo, dynamicTypeSize: dynamicTypeSize),
            weight: boldText ? bolder(style.weight.value) : style.weight.value, mono: style.mono,
            statementCut: style.statementCut, tabular: style.tabular)
    }

    public static var caption: Font { font(.caption) }
    public static var small: Font { font(.small) }
    public static var interface: Font { font(.interface) }
    public static var chat: Font { font(.chat) }
    public static var prose: Font { font(.prose) }
    public static var heading: Font { font(.heading) }
    public static var title: Font { font(.title) }
    public static var display: Font { font(.display) }
    public static var code: Font { font(.code) }
    public static var terminal: Font { font(.terminal) }
    public static var statement: Font { font(.statement) }
    public static var opening: Font { font(.opening) }
    public static var rowTitle: Font { font(.rowTitle) }
    public static var meta: Font { font(.meta) }
    public static var time: Font { font(.time) }
    public static var composer: Font { font(.composer) }
    public static var sheetTitle: Font { font(.sheetTitle) }
    public static var barTitle: Font { font(.barTitle) }

    /// `value` scaled for Dynamic Type as `relativeTo` scales: at the size in effect now, or at
    /// `dynamicTypeSize`. On a Mac it is `value` itself.
    public static func scaled(_ value: CGFloat, relativeTo: Font.TextStyle, dynamicTypeSize: DynamicTypeSize? = nil) -> CGFloat {
        #if canImport(UIKit)
        let metrics = UIFontMetrics(forTextStyle: uiTextStyle(relativeTo))
        guard let dynamicTypeSize else { return metrics.scaledValue(for: value) }
        let traits = UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(dynamicTypeSize))
        return metrics.scaledValue(for: value, compatibleWith: traits)
        #else
        return value
        #endif
    }

    /// The `wght` value a face takes under Bold Text; Timeless Sans ends at 800.
    static func bolder(_ weight: CGFloat) -> CGFloat { min(800, weight + 180) }

    /// Bold Text read where UIKit allows it, on the main thread; elsewhere the regular weight.
    /// `View.ghostFont(_:)` reads it from the environment instead.
    private static func boldened(_ weight: CGFloat) -> CGFloat {
        #if canImport(UIKit)
        let bold = Thread.isMainThread && MainActor.assumeIsolated { UIAccessibility.isBoldTextEnabled }
        return bold ? bolder(weight) : weight
        #else
        return weight
        #endif
    }

    private struct Key: Hashable {
        let size: CGFloat
        let weight: CGFloat
        let mono: Bool
        let statementCut: Bool
        let tabular: Bool
    }

    private static let cache = Mutex<[Key: Font]>([:])

    /// A face at any `wght` value, made once per size and weight.
    static func font(size: CGFloat, weight: CGFloat, mono: Bool, statementCut: Bool = false, tabular: Bool) -> Font {
        let key = Key(
            size: (size * 100).rounded() / 100, weight: weight, mono: mono, statementCut: statementCut,
            tabular: tabular)
        if let font = cache.withLock({ $0[key] }) { return font }
        let font = Font(ctFont(size: key.size, weight: weight, mono: mono, statementCut: statementCut, tabular: tabular))
        cache.withLock { $0[key] = font }
        return font
    }

    /// The face as a CoreText font, its weight set on the `wght` axis and its cut on `STYL`.
    static func ctFont(size: CGFloat, weight: CGFloat, mono: Bool, statementCut: Bool = false, tabular: Bool) -> CTFont {
        GhostFonts.register()
        var axes: [Int: CGFloat] = [wghtAxis: weight]
        if statementCut && !mono { axes[stylAxis] = 100 }
        var attributes: [CFString: Any] = [
            kCTFontNameAttribute: mono ? GhostFonts.monoPostScriptName : GhostFonts.sansPostScriptName,
            kCTFontVariationAttribute: axes,
        ]
        if tabular {
            attributes[kCTFontFeatureSettingsAttribute] = [
                [kCTFontOpenTypeFeatureTag: "tnum", kCTFontOpenTypeFeatureValue: 1]
            ]
        }
        let descriptor = CTFontDescriptorCreateWithAttributes(attributes as CFDictionary)
        return CTFontCreateWithFontDescriptor(descriptor, size, nil)
    }

    /// The axis tags as CoreText identifies them.
    static let wghtAxis = 0x7767_6874  // 'wght'
    static let stylAxis = 0x5354_594C  // 'STYL'

    #if canImport(UIKit)
    private static func uiTextStyle(_ style: Font.TextStyle) -> UIFont.TextStyle {
        switch style {
        case .largeTitle: .largeTitle
        case .title: .title1
        case .title2: .title2
        case .title3: .title3
        case .headline: .headline
        case .subheadline: .subheadline
        case .body: .body
        case .callout: .callout
        case .footnote: .footnote
        case .caption: .caption1
        case .caption2: .caption2
        default: .body
        }
    }
    #endif
}

extension View {
    /// Sets a Ghost text style: its font at the Dynamic Type size in effect (following changes),
    /// heavier under Bold Text, with the style's line height and tracking scaled alike.
    public func ghostFont(_ style: GhostTextStyle) -> some View {
        modifier(GhostFontModifier(style: style))
    }
}

private struct GhostFontModifier: ViewModifier {
    let style: GhostTextStyle
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.legibilityWeight) private var legibilityWeight

    func body(content: Content) -> some View {
        let size = GhostFont.scaled(style.size, relativeTo: style.relativeTo, dynamicTypeSize: dynamicTypeSize)
        let lineHeight = GhostFont.scaled(style.lineHeight, relativeTo: style.relativeTo, dynamicTypeSize: dynamicTypeSize)
        content
            .font(
                GhostFont.dynamic(
                    size: style.size, weight: style.weight, mono: style.mono, statementCut: style.statementCut,
                    tabular: style.tabular, relativeTo: style.relativeTo, bold: legibilityWeight == .bold))
            .lineHeight(.exact(points: lineHeight))
            .tracking(style.tracking * size)
    }
}
