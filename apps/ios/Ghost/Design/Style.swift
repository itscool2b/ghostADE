import SwiftUI
import GhostTheme
import GhostWire

/// The colours a screen draws with, for the look in force: one of the desktop's themes, light
/// or dark. Every view reads them from the environment (`@Environment(\.style)`), so a computer's
/// theme change repaints the whole app at once.
struct GhostStyle: Equatable {
    var theme: ThemeID
    var dark: Bool
    // Layers, back to front.
    var window: Color
    var pane: Color
    var raised: Color
    /// A row of a grouped list on the pane. A list draws no edge around its rows, so they are a
    /// step of their own away from it.
    var row: Color
    // A card on the pane, and the line around it: `.card()` draws both.
    var card: Color
    var cardEdge: Color
    // Lines. The rim is the edge of what asks something.
    var line: Color
    var lineStrong: Color
    var rimStrong: Color
    // Ink, strongest first.
    var fg1: Color
    var fg2: Color
    var fg3: Color
    var fg4: Color
    // Actions: the button that acts is ink, in every theme of Ghost's own.
    var primary: Color
    var onPrimary: Color
    /// The accent as words: a link, and what a row of a list does when it is pressed.
    var accent: Color
    /// The accent as a dot, a caret, a tick or a thin line: what goes on, and what waits for the
    /// person.
    var accentLine: Color
    /// Send, and the arrow on it.
    var accentFill: Color
    var onAccent: Color
    /// A switch that is on.
    var switchOn: Color
    /// The one chosen among several, and the edge around it.
    var chosen: Color
    var chosenRim: Color
    // Status, as words and as a dot or a tick. The same in every theme but a classic.
    var green: Color
    var greenLine: Color
    var red: Color
    var redLine: Color
    var redTint: Color
    var amber: Color
    var amberLine: Color
    // The sent message.
    var paper: Color
    var onPaper: Color
    // Code.
    var codeBackground: Color
    var codeText: Color
    /// Ink at a fixed strength over any layer: a field, a choice, a fold.
    var control: Color

    var scheme: ColorScheme { dark ? .dark : .light }

    /// The generated palette behind these colours, for Ghost's marks and code colours.
    var palette: Palette { Palettes.palette(theme, dark: dark) }
}

extension View {
    /// Puts a look on a view tree: the app's colours and the palette Ghost's marks read.
    func ghostLook(_ style: GhostStyle) -> some View {
        environment(\.style, style).environment(\.ghostPalette, style.palette)
    }
}

extension EnvironmentValues {
    @Entry var style: GhostStyle = .fallback
}

extension GhostStyle {
    /// Ghost, dark: the default until a computer says otherwise.
    static let fallback = GhostStyle.make(theme: .default, dark: true)

    /// The style of a computer's look, resolved against the phone's own appearance.
    static func of(_ look: Look, systemDark: Bool) -> GhostStyle {
        let dark =
            switch look.appearance {
            case "light": false
            case "dark": true
            default: systemDark
            }
        return make(theme: ThemeID(lenient: look.theme), dark: dark)
    }

    static func make(theme: ThemeID, dark: Bool) -> GhostStyle {
        let p = Palettes.palette(theme, dark: dark)
        return GhostStyle(
            theme: theme, dark: dark,
            window: Color(p.window), pane: Color(p.pane), raised: Color(p.raised), row: Color(p.row),
            card: Color(p.card), cardEdge: Color(p.cardEdge),
            line: Color(p.line), lineStrong: Color(p.lineStrong), rimStrong: Color(p.rimStrong),
            fg1: Color(p.fg1), fg2: Color(p.fg2), fg3: Color(p.fg3), fg4: Color(p.fg4),
            primary: Color(p.primary), onPrimary: Color(p.onPrimary),
            accent: Color(p.accent), accentLine: Color(p.accentLine),
            accentFill: Color(p.accentFill), onAccent: Color(p.onAccent), switchOn: Color(p.switchOn),
            chosen: Color(p.chosen), chosenRim: Color(p.chosenRim),
            green: Color(p.green), greenLine: Color(p.greenLine),
            red: Color(p.red), redLine: Color(p.redLine), redTint: Color(p.redTint),
            amber: Color(p.amber), amberLine: Color(p.amberLine),
            paper: Color(p.paper), onPaper: Color(p.onPaper),
            codeBackground: Color(p.codeBackground), codeText: Color(p.codeText),
            control: Color(p.inkControl))
    }
}
