public import SwiftUI

extension Color {
    /// A palette colour, in sRGB.
    public init(_ rgba: RGBA) {
        self.init(.sRGB, red: rgba.r, green: rgba.g, blue: rgba.b, opacity: rgba.a)
    }
}

extension EnvironmentValues {
    /// The palette Ghost's views draw with. The app sets it with its look (`ghostLook`) and a widget
    /// with its computer's; without it they are drawn in Ghost Light.
    @Entry public var ghostPalette: Palette = Palettes.palette(dark: false)
}
