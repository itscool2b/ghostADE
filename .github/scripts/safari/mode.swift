// The largest screen this Mac can pretend to have, up to a width: mode <width>
import CoreGraphics
let id = CGMainDisplayID(), want = CommandLine.arguments.count > 1 ? Int(CommandLine.arguments[1]) ?? 1920 : 1920
let options = [kCGDisplayShowDuplicateLowResolutionModes as String: true] as CFDictionary
let modes = (CGDisplayCopyAllDisplayModes(id, options) as? [CGDisplayMode] ?? []).filter { $0.isUsableForDesktopGUI() }
print("now", CGDisplayPixelsWide(id), CGDisplayPixelsHigh(id), "of", modes.map { "\($0.width)x\($0.height)@\($0.pixelWidth / max(1, $0.width))" }.joined(separator: " "))
if let best = modes.filter({ $0.width <= want }).max(by: { ($0.width * $0.height, $0.pixelWidth) < ($1.width * $1.height, $1.pixelWidth) }) {
    var change: CGDisplayConfigRef?
    CGBeginDisplayConfiguration(&change); CGConfigureDisplayWithDisplayMode(change, id, best, nil)
    print("set", best.width, best.height, "said", CGCompleteDisplayConfiguration(change, .forSession).rawValue)
}
