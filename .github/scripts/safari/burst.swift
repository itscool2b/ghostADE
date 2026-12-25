// Pictures of the window every few ms while something opens, kept in memory and written at the end:
//   burst <pid> <prefix> <count> <gap ms> key <code> [cmd] [shift]      presses the key after the first picture
//   burst <pid> <prefix> <count> <gap ms> click <x> <y>                 or the mouse
import AppKit
import CoreGraphics
import ImageIO
import QuartzCore
let words = Array(CommandLine.arguments.dropFirst())
guard words.count > 5, let pid = Int32(words[0]), let count = Int(words[2]), let gap = Double(words[3]) else { exit(2) }
let prefix = words[1]
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
var frame = CGRect.zero
var number = 0
for one in list where (one[kCGWindowOwnerPID as String] as? Int32) == pid && (one[kCGWindowLayer as String] as? Int) == 0 {
    guard let n = one[kCGWindowNumber as String] as? Int, let b = one[kCGWindowBounds as String] as? [String: Double] else { continue }
    let r = CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
    if r.width * r.height > frame.width * frame.height { frame = r; number = n }
}
// The newer SDKs no longer name this function, though the system still has it.
guard number > 0, let found = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else { print("no way to take pictures"); exit(3) }
typealias Take = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> UnsafeRawPointer?
let take = unsafeBitCast(found, to: Take.self)
func picture() -> CGImage? {
    guard let raw = take(CGRect.null, 8, UInt32(number), 1) else { return nil }
    return Unmanaged<CGImage>.fromOpaque(raw).takeRetainedValue()
}
var kept: [(String, CGImage)] = []
if let one = picture() { kept.append(("before", one)) }
let start = CACurrentMediaTime()
func since() -> Double { (CACurrentMediaTime() - start) * 1000 }
if words[4] == "key" {
    guard let code = UInt16(words[5]) else { exit(2) }
    var flags: CGEventFlags = []
    if words.contains("cmd") { flags.insert(.maskCommand) }
    if words.contains("shift") { flags.insert(.maskShift) }
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
        event?.flags = flags
        event?.post(tap: .cghidEventTap)
        usleep(4_000)
    }
} else {
    guard words.count > 6, let x = Double(words[5]), let y = Double(words[6]) else { exit(2) }
    let at = CGPoint(x: frame.minX + x, y: frame.minY + y)
    for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(4_000)
    }
}
for i in 0..<count {
    let due = Double(i + 1) * gap
    let left = due - since()
    if left > 0 { usleep(UInt32(left * 1000)) }
    let at = Int(since())
    if let one = picture() { kept.append((String(format: "%04d", at), one)) }
}
for (name, image) in kept {
    let url = URL(fileURLWithPath: "\(prefix)-\(name).png") as CFURL
    guard let file = CGImageDestinationCreateWithURL(url, "public.png" as CFString, 1, nil) else { continue }
    CGImageDestinationAddImage(file, image, nil)
    _ = CGImageDestinationFinalize(file)
}
print("\(prefix.split(separator: "/").last ?? ""):", kept.map { $0.0 }.joined(separator: " "))
