// The keys, presses and window of one app, for looking at the real Mac window on a runner.
//   press <pid> window                     its frame and number: "<number> <x> <y> <w> <h>"
//   press <pid> front                      brings it forward
//   press <pid> click <x> <y>              a press inside its window (points from its top left)
//   press <pid> move <x> <y>
//   press <pid> key <code> [cmd] [shift] [alt] [ctrl]
//   press <pid> type <words>
//   press <pid> size <w> <h>               gives its window that size, at the top left of the screen
//   press <pid> glass                      whether the system shows nothing through ("reduce transparency")
//   press <pid> glass-on                   asks the system to show through again
import AppKit
import CoreGraphics
let words = Array(CommandLine.arguments.dropFirst())
guard words.count > 1, let pid = Int32(words[0]) else { exit(2) }
func window() -> (Int, CGRect)? {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    let mine = list.filter { ($0[kCGWindowOwnerPID as String] as? Int32) == pid && ($0[kCGWindowLayer as String] as? Int) == 0 }
    let found = mine.compactMap { one -> (Int, CGRect)? in
        guard let n = one[kCGWindowNumber as String] as? Int, let b = one[kCGWindowBounds as String] as? [String: Double] else { return nil }
        return (n, CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0))
    }
    return found.max { $0.1.width * $0.1.height < $1.1.width * $1.1.height }
}
func post(_ event: CGEvent?) { event?.post(tap: .cghidEventTap); usleep(45_000) }
switch words[1] {
case "window":
    guard let (n, r) = window() else { exit(1) }
    print(n, Int(r.minX), Int(r.minY), Int(r.width), Int(r.height))
case "front":
    NSRunningApplication(processIdentifier: pid)?.activate(options: [.activateAllWindows])
case "click", "move":
    guard let (_, r) = window(), let x = Double(words[2]), let y = Double(words[3]) else { exit(1) }
    // From the right or the bottom edge when negative.
    let at = CGPoint(x: x < 0 ? r.maxX + x : r.minX + x, y: y < 0 ? r.maxY + y : r.minY + y)
    post(CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left))
    if words[1] == "click" {
        post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: at, mouseButton: .left))
        post(CGEvent(mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: at, mouseButton: .left))
    }
case "key":
    guard let code = UInt16(words[2]) else { exit(2) }
    var flags: CGEventFlags = []
    if words.contains("cmd") { flags.insert(.maskCommand) }
    if words.contains("shift") { flags.insert(.maskShift) }
    if words.contains("alt") { flags.insert(.maskAlternate) }
    if words.contains("ctrl") { flags.insert(.maskControl) }
    for down in [true, false] { let e = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down); e?.flags = flags; post(e) }
case "type":
    for c in words[2...].joined(separator: " ").utf16 {
        for down in [true, false] {
            let e = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
            var one = c; e?.keyboardSetUnicodeString(stringLength: 1, unicodeString: &one); e?.flags = []; post(e)
        }
    }
case "size":
    guard let w = Double(words[2]), let h = Double(words[3]) else { exit(2) }
    let app = AXUIElementCreateApplication(pid)
    var value: CFTypeRef?
    let got = AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value)
    guard got == .success, let first = (value as? [AXUIElement])?.first else { print("no window by accessibility: \(got.rawValue), trusted \(AXIsProcessTrusted())"); exit(1) }
    var at = CGPoint(x: 40, y: 60), size = CGSize(width: w, height: h)
    let moved = AXUIElementSetAttributeValue(first, kAXPositionAttribute as CFString, AXValueCreate(.cgPoint, &at)!)
    let sized = AXUIElementSetAttributeValue(first, kAXSizeAttribute as CFString, AXValueCreate(.cgSize, &size)!)
    print("moved \(moved.rawValue), sized \(sized.rawValue)")
case "glass":
    print("reduce transparency:", NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency)
case "glass-on":
    let places = ["/System/Library/PrivateFrameworks/UniversalAccess.framework/Versions/A/Libraries/libUAPreferences.dylib", "/usr/lib/libUAPreferences.dylib", "/System/Library/PrivateFrameworks/UniversalAccess.framework/UniversalAccess"]
    for place in places {
        guard let library = dlopen(place, RTLD_NOW) else { print("not here:", place); continue }
        for name in ["UAReduceTransparencySetEnabled", "UAPreferencesSetReduceTransparency", "UASetReduceTransparencyEnabled"] {
            guard let found = dlsym(library, name) else { print("no", name, "in", place); continue }
            typealias Set = @convention(c) (Bool) -> Void
            unsafeBitCast(found, to: Set.self)(false)
            print("called", name)
        }
    }
    usleep(800_000)
    print("reduce transparency:", NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency)
default: exit(2)
}
