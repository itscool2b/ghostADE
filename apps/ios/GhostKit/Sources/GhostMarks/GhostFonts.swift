import CoreText
import Foundation
import Synchronization
import os

/// Timeless Sans, the variable font everything Ghost says is set in, and Geist Mono, which sets code,
/// bundled in `Fonts/` with their licenses. Timeless Sans is the desktop's own (Timeless Free Font
/// License 1.3, `Fonts/LICENSE-TimelessSans.txt`): the maker's file in another format and nothing
/// else about it changed, for its contract allows no more. Geist Mono is vercel/geist-font v1.9.2's
/// (SIL Open Font License 1.1, `Fonts/OFL.txt`). `third-party/ios.json` pins both.
public enum GhostFonts {
    /// The family name of the face the interface is set in.
    public static let sansFamily = "Timeless Sans"
    /// The code face's family name.
    public static let monoFamily = "Geist Mono"
    /// PostScript names of the faces' default instances, whose axes take any value. Timeless Sans is
    /// lightest by default; its axes are the weight (300 to 800), the slant and the cut (`STYL`).
    public static let sansPostScriptName = "TimelessSans-GroteskLight"
    public static let monoPostScriptName = "GeistMono-Regular"

    static let fileNames = ["TimelessSans.ttf", "GeistMono[wght].ttf"]

    private static let registered = Mutex<Bool?>(nil)
    private static let log = Logger(subsystem: "dev.onghost.mobile", category: "fonts")

    /// Registers both faces for this process with `CTFontManagerRegisterFontURLs`. Safe to call any
    /// number of times, from any thread: only the first call registers. Returns whether both are
    /// available.
    @discardableResult
    public static func register() -> Bool {
        registered.withLock { state in
            if let state { return state }
            let urls = fontURLs
            if !urls.isEmpty {
                CTFontManagerRegisterFontURLs(urls as CFArray, .process, true) { errors, _ in
                    // A face some other code registered first is already usable.
                    for error in (errors as? [CFError]) ?? [] where CFErrorGetCode(error) != CTFontManagerError.alreadyRegistered.rawValue {
                        log.error("Could not register a font: \(String(describing: error), privacy: .public)")
                    }
                    return true
                }
            }
            let available = isAvailable(sansPostScriptName, family: sansFamily)
                && isAvailable(monoPostScriptName, family: monoFamily)
            state = available
            return available
        }
    }

    /// The bundled font files.
    static var fontURLs: [URL] {
        fileNames.compactMap { name in
            let dot = name.lastIndex(of: ".") ?? name.endIndex
            return Bundle.module.url(
                forResource: String(name[..<dot]), withExtension: "ttf", subdirectory: "Fonts"
            )
        }
    }

    /// Whether the name finds the face itself, not CoreText's fallback for an unknown name. An
    /// instance of Timeless Sans may give its older, longer family name, "Timeless Sans Grotesk Light".
    private static func isAvailable(_ postScriptName: String, family: String) -> Bool {
        let font = CTFontCreateWithName(postScriptName as CFString, 12, nil)
        return (CTFontCopyFamilyName(font) as String).hasPrefix(family)
    }
}
