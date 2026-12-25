// Turns the wheel over a point of the app's window: wheel <pid> <x> <y> <lines, negative is down the page> [times]
import AppKit
import CoreGraphics
let words = Array(CommandLine.arguments.dropFirst())
guard words.count > 3, let pid = Int32(words[0]), let x = Double(words[1]), let y = Double(words[2]), let lines = Int32(words[3]) else { exit(2) }
let times = words.count > 4 ? (Int(words[4]) ?? 8) : 8
let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
var frame = CGRect.zero
for one in list where (one[kCGWindowOwnerPID as String] as? Int32) == pid && (one[kCGWindowLayer as String] as? Int) == 0 {
    guard let b = one[kCGWindowBounds as String] as? [String: Double] else { continue }
    let r = CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
    if r.width * r.height > frame.width * frame.height { frame = r }
}
let at = CGPoint(x: frame.minX + x, y: frame.minY + y)
CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
usleep(150_000)
for _ in 0..<times {
    let turn = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: lines, wheel2: 0, wheel3: 0)
    turn?.location = at
    turn?.post(tap: .cghidEventTap)
    usleep(70_000)
}
print("turned the wheel \(times) times at \(Int(x)), \(Int(y))")
