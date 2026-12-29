/// Ghost's two palettes (Palettes.generated.swift).
public enum Palettes {
    /// Ghost Dark or Ghost Light.
    public static func palette(dark: Bool) -> Palette { dark ? ghostDark : ghostLight }

    /// Both, dark then light.
    public static let all: [Palette] = [ghostDark, ghostLight]
}

// What the phone's own surfaces take from a palette.
extension Palette {
    /// A row of a grouped list on the pane: a card laid over it, as one solid colour.
    public var row: RGBA { card.over(pane).quantized }

    /// A switch that is on: the ink. The system draws its knob white, so where the ink is near white
    /// itself, in dark, the switch is a grey the knob stands out on.
    public var switchOn: RGBA {
        primary.contrast(with: RGBA(hex: 0xffffff)) < 1.6 ? fg3 : primary
    }
}

extension Palette {
    /// highlight.js type: the keyword colour, as on the desktop.
    public var syntaxType: RGBA { syntaxKeyword }
    /// highlight.js built_in: the keyword colour, as on the desktop.
    public var syntaxBuiltIn: RGBA { syntaxKeyword }
    /// highlight.js meta: the comment colour, as on the desktop.
    public var syntaxMeta: RGBA { syntaxComment }
}
