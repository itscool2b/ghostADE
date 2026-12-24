/// The generated palettes: every theme in both appearances (Palettes.generated.swift).
public enum Palettes {
    /// A theme's palette in one appearance.
    public static func palette(_ id: ThemeID, dark: Bool) -> Palette {
        generated(id, dark: dark)
    }

    /// A theme's palette for an appearance, given whether the system is dark.
    public static func palette(_ id: ThemeID, appearance: Appearance, systemIsDark: Bool) -> Palette {
        generated(id, dark: appearance.isDark(systemIsDark: systemIsDark))
    }

    /// Every palette: each theme in order, dark then light.
    public static let all: [Palette] = ThemeID.allCases.flatMap { id in
        [generated(id, dark: true), generated(id, dark: false)]
    }
}

// What the phone's own surfaces take from a theme.
extension Palette {
    /// A card on the pane (`--g-card`): faint ink in dark, the raised layer's white in light, where
    /// its edge is what makes it a card.
    public var card: RGBA { isDark ? inkCard : raised }

    /// The line around a card (`--g-shadow-card`).
    public var cardEdge: RGBA { isDark ? rim : line }

    /// A row of a grouped list on the pane. A list draws no edge around its rows, so in light they
    /// are a solid step away from the white they stand on, and in dark the raised layer.
    public var row: RGBA { isDark ? raised : surface3 }

    /// A switch that is on. The system draws its knob white, so where a theme's accent is near white
    /// itself (Void and Grok Build in dark) the switch is a grey the knob stands out on.
    public var switchOn: RGBA {
        accentLine.contrast(with: RGBA(hex: 0xffffff)) < 1.6 ? fg3 : accentLine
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
