import SwiftUI
import GhostTheme

/// The colours a screen draws with: Ghost Light's or Ghost Dark's. Every view reads them from the
/// environment (`@Environment(\.style)`), so a change of the look repaints the whole app at once.
struct GhostStyle: Equatable {
    var dark: Bool
    // Layers, back to front.
    var window: Color
    var pane: Color
    var raised: Color
    /// The line around what is raised.
    var rim: Color
    /// A card on the pane: a breath of ink, with no line around it.
    var card: Color
    /// A row of a grouped list on the pane: the card, as one solid colour.
    var row: Color
    // Lines. The strong rim goes round what is written in.
    var line: Color
    var lineStrong: Color
    var rimStrong: Color
    // Ink, strongest first.
    var fg1: Color
    var fg2: Color
    var fg3: Color
    var fg4: Color
    // Actions: the button that acts is ink.
    var primary: Color
    var onPrimary: Color
    /// The ghost's blue as words: a link, and what a row of a list does when it is pressed.
    var accent: Color
    /// The ghost's blue as a dot, a caret, a meter or a thin line: what goes on, and what waits for the
    /// person.
    var accentLine: Color
    /// Send, and the arrow on it.
    var accentFill: Color
    var onAccent: Color
    /// A switch that is on.
    var switchOn: Color
    /// The one chosen among several: a grey, never blue.
    var chosen: Color
    // Status, as words and as a dot or a tick.
    var green: Color
    var greenLine: Color
    var red: Color
    var redLine: Color
    var amber: Color
    var amberLine: Color
    // The sent message.
    var paper: Color
    var onPaper: Color
    // Code.
    var codeBackground: Color
    var codeText: Color
    /// Ink at a fixed strength over any layer: a fold, and what stands where words will come.
    var control: Color

    var scheme: ColorScheme { dark ? .dark : .light }

    /// The generated palette behind these colours, for Ghost's marks and code colours.
    var palette: Palette { Palettes.palette(dark: dark) }
}

extension View {
    /// Puts a look on a view tree: the app's colours and the palette Ghost's marks read.
    func ghostLook(_ style: GhostStyle) -> some View {
        environment(\.style, style).environment(\.ghostPalette, style.palette)
    }
}

extension EnvironmentValues {
    @Entry var style: GhostStyle = .make(dark: false)
}

extension GhostStyle {
    static func make(dark: Bool) -> GhostStyle {
        let p = Palettes.palette(dark: dark)
        return GhostStyle(
            dark: dark,
            window: Color(p.window), pane: Color(p.pane), raised: Color(p.raised), rim: Color(p.rim),
            card: Color(p.card), row: Color(p.row),
            line: Color(p.line), lineStrong: Color(p.lineStrong), rimStrong: Color(p.rimStrong),
            fg1: Color(p.fg1), fg2: Color(p.fg2), fg3: Color(p.fg3), fg4: Color(p.fg4),
            primary: Color(p.primary), onPrimary: Color(p.onPrimary),
            accent: Color(p.accent), accentLine: Color(p.accentLine),
            accentFill: Color(p.accentFill), onAccent: Color(p.onAccent), switchOn: Color(p.switchOn),
            chosen: Color(p.chosen),
            green: Color(p.green), greenLine: Color(p.greenLine),
            red: Color(p.red), redLine: Color(p.redLine),
            amber: Color(p.amber), amberLine: Color(p.amberLine),
            paper: Color(p.paper), onPaper: Color(p.onPaper),
            codeBackground: Color(p.codeBackground), codeText: Color(p.codeText),
            control: Color(p.inkControl))
    }
}
