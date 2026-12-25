// Pictures of one app's window every few ms, kept in memory; at the end each is written half as large, and all of them on one sheet.
//   film <pid> <prefix> <count> <gap ms> none                      from the moment the window is there (waits 20 s for it)
//   film <pid> <prefix> <count> <gap ms> key <code> [cmd] [shift]  presses the key after the first picture
//   film <pid> <prefix> <count> <gap ms> click <x> <y>             or the mouse
//   FILM_BAND="x,y,w,h" film ...                                   only that part of the window, which takes less time
//   film <pid> motion                                              whether the system asks for less motion or no glass
import AppKit
import CoreGraphics
import ImageIO
import QuartzCore
let words = Array(CommandLine.arguments.dropFirst())
if words.count > 1, words[1] == "motion" {
    print("less motion:", NSWorkspace.shared.accessibilityDisplayShouldReduceMotion, "| no glass:", NSWorkspace.shared.accessibilityDisplayShouldReduceTransparency)
    exit(0)
}
guard words.count > 4, let pid = Int32(words[0]), let count = Int(words[2]), let gap = Double(words[3]) else { exit(2) }
let prefix = words[1]
var frame = CGRect.zero
var number = 0
func look() {
    let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    for one in list where (one[kCGWindowOwnerPID as String] as? Int32) == pid && (one[kCGWindowLayer as String] as? Int) == 0 {
        guard let n = one[kCGWindowNumber as String] as? Int, let b = one[kCGWindowBounds as String] as? [String: Double] else { continue }
        let r = CGRect(x: b["X"] ?? 0, y: b["Y"] ?? 0, width: b["Width"] ?? 0, height: b["Height"] ?? 0)
        if r.width * r.height > frame.width * frame.height { frame = r; number = n }
    }
}
let asked = CACurrentMediaTime()
while number == 0 && CACurrentMediaTime() - asked < 20 { look(); if number == 0 { usleep(8_000) } }
// The newer SDKs no longer name this function, though the system still has it.
guard number > 0, let found = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage") else { print("no window, or no way to take pictures"); exit(3) }
typealias Take = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> UnsafeRawPointer?
let take = unsafeBitCast(found, to: Take.self)
let band = (ProcessInfo.processInfo.environment["FILM_BAND"] ?? "").split(separator: ",").compactMap { Double($0) }
let part = band.count == 4 ? CGRect(x: frame.minX + band[0], y: frame.minY + band[1], width: band[2], height: band[3]) : CGRect.null
func picture() -> CGImage? {
    guard let raw = take(part, 8, UInt32(number), 1) else { return nil }
    return Unmanaged<CGImage>.fromOpaque(raw).takeRetainedValue()
}
func smaller(_ image: CGImage, _ wide: Int) -> CGImage? {
    let high = Int((Double(image.height) * Double(wide) / Double(image.width)).rounded())
    guard let c = CGContext(data: nil, width: wide, height: high, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return nil }
    c.interpolationQuality = .high
    c.draw(image, in: CGRect(x: 0, y: 0, width: wide, height: high))
    return c.makeImage()
}
func write(_ image: CGImage, _ path: String, _ kind: String) {
    guard let file = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, kind as CFString, 1, nil) else { return }
    CGImageDestinationAddImage(file, image, [kCGImageDestinationLossyCompressionQuality: 0.86] as CFDictionary)
    _ = CGImageDestinationFinalize(file)
}
var kept: [(Int, CGImage)] = []
if let one = picture() { kept.append((-1, one)) }
let start = CACurrentMediaTime()
func since() -> Double { (CACurrentMediaTime() - start) * 1000 }
if words[4] == "key", words.count > 5, let code = UInt16(words[5]) {
    var flags: CGEventFlags = []
    if words.contains("cmd") { flags.insert(.maskCommand) }
    if words.contains("shift") { flags.insert(.maskShift) }
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
        event?.flags = flags
        event?.post(tap: .cghidEventTap)
        usleep(4_000)
    }
} else if words[4] == "click", words.count > 6, let x = Double(words[5]), let y = Double(words[6]) {
    let at = CGPoint(x: x < 0 ? frame.maxX + x : frame.minX + x, y: y < 0 ? frame.maxY + y : frame.minY + y)
    for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
        CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
        usleep(4_000)
    }
}
for i in 0..<count {
    let left = Double(i + 1) * gap - since()
    if left > 0 { usleep(UInt32(left * 1000)) }
    let at = Int(since())
    if let one = picture() { kept.append((at, one)) }
}
let columns = 6, wide = 420
var tiles: [(Int, CGImage)] = []
for (at, image) in kept {
    if let half = smaller(image, min(image.width, 1080)) { write(half, "\(prefix)-\(at < 0 ? "0000a" : String(format: "%04d", at)).jpg", "public.jpeg") }
    if let tile = smaller(image, wide) { tiles.append((at, tile)) }
}
if let first = tiles.first {
    let high = first.1.height + 18, rows = (tiles.count + columns - 1) / columns
    if let c = CGContext(data: nil, width: columns * (wide + 10), height: rows * (high + 10), bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) {
        c.setFillColor(CGColor(red: 0.55, green: 0.55, blue: 0.6, alpha: 1))
        c.fill(CGRect(x: 0, y: 0, width: c.width, height: c.height))
        NSGraphicsContext.current = NSGraphicsContext(cgContext: c, flipped: false)
        for (i, (at, tile)) in tiles.enumerated() {
            let x = (i % columns) * (wide + 10), y = c.height - (i / columns + 1) * (high + 10)
            c.draw(tile, in: CGRect(x: x, y: y, width: tile.width, height: tile.height))
            NSAttributedString(string: at < 0 ? "before" : "\(at) ms", attributes: [.font: NSFont.systemFont(ofSize: 13), .foregroundColor: NSColor.black]).draw(at: NSPoint(x: x + 4, y: y + tile.height + 1))
        }
        if let sheet = c.makeImage() { write(sheet, "\(prefix)--sheet.png", "public.png") }
    }
}
let gaps = zip(kept.dropFirst().dropFirst(), kept.dropFirst()).map { $0.0 - $1.0 }
print("\(prefix.split(separator: "/").last ?? ""): \(kept.count) pictures of \(kept.first?.1.width ?? 0)x\(kept.first?.1.height ?? 0), the longest gap \(gaps.max() ?? 0) ms")
