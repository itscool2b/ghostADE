// What an assistive app reads in the window, and presses by name:
//   ax <pid> value                     role, name and text of what has the focus
//   ax <pid> find <role or -> <name>   the frames (in the window) of what has that role and a name beginning so
//   ax <pid> click <role or -> <name>  a press of the mouse in the middle of the first that is inside the window
import AppKit
import ApplicationServices
let words = Array(CommandLine.arguments.dropFirst())
guard words.count > 1, let pid = Int32(words[0]) else { exit(2) }
let app = AXUIElementCreateApplication(pid)
AXUIElementSetMessagingTimeout(app, 3)
func get(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}
func text(_ element: AXUIElement, _ name: String) -> String { (get(element, name) as? String) ?? "" }
func names(_ element: AXUIElement) -> [String] { ["AXTitle", "AXDescription", "AXValue", "AXPlaceholderValue"].map { text(element, $0) }.filter { !$0.isEmpty } }
func rect(_ element: AXUIElement) -> CGRect {
    var at = CGPoint.zero, size = CGSize.zero
    if let p = get(element, "AXPosition") { AXValueGetValue(p as! AXValue, .cgPoint, &at) }
    if let s = get(element, "AXSize") { AXValueGetValue(s as! AXValue, .cgSize, &size) }
    return CGRect(origin: at, size: size)
}
let windows = (get(app, "AXWindows") as? [AXUIElement]) ?? []
guard let window = windows.first else { print("no window by accessibility"); exit(1) }
let whole = rect(window)
if words[1] == "value" {
    // The first question wakes the page's own tree up; the second one is answered.
    _ = get(app, "AXFocusedUIElement"); usleep(300_000)
    guard let found = get(app, "AXFocusedUIElement") else { print("nothing has the focus"); exit(1) }
    let one = found as! AXUIElement
    print(text(one, "AXRole"), "|", text(one, "AXDescription"), "|", text(one, "AXValue"))
    exit(0)
}
guard words.count > 3 else { exit(2) }
let role = words[2], name = words[3...].joined(separator: " ")
_ = get(app, "AXFocusedUIElement"); usleep(200_000)
var queue = [window], seen = 0, hits: [(AXUIElement, CGRect)] = []
let start = Date()
while !queue.isEmpty, seen < 9000, Date().timeIntervalSince(start) < 12 {
    let one = queue.removeFirst()
    seen += 1
    if role == "-" || text(one, "AXRole") == role, name.isEmpty || names(one).contains(where: { $0.hasPrefix(name) }) {
        var r = rect(one)
        r.origin.x -= whole.minX
        r.origin.y -= whole.minY
        hits.append((one, r))
        if hits.count > 11 { break }
    }
    queue.append(contentsOf: (get(one, "AXChildren") as? [AXUIElement]) ?? [])
}
for (one, r) in hits { print(text(one, "AXRole"), names(one).first ?? "", Int(r.minX), Int(r.minY), Int(r.width), Int(r.height), "window \(Int(whole.width))x\(Int(whole.height))") }
if hits.isEmpty { print("nothing called \(name) among \(seen)") }
if words[1] == "click" {
    guard let (_, r) = hits.first(where: { $0.1.width > 0 && $0.1.midX > 0 && $0.1.midY > 0 && $0.1.midX < whole.width && $0.1.midY < whole.height }) else { print("none of it is inside the window"); exit(1) }
    let at = CGPoint(x: whole.minX + r.midX, y: whole.minY + r.midY)
    for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(45_000)
    }
    print("pressed at \(Int(r.midX)), \(Int(r.midY))")
}
