// A window of its own with one WKWebView, as the app has it, for one address and one page script:
//   host <address> <script.js> <out prefix> [seconds] [gap ms]
// It writes the page's words, the system's own scrolling tree as it changes, and pictures of the window.
import AppKit
import ImageIO
import WebKit
let words = Array(CommandLine.arguments.dropFirst())
if words.count < 3 { exit(2) }
let address = URL(string: words[0])!
// A page script of its own: one that is injected may not load the page's modules.
let text = (try? String(contentsOfFile: words[1], encoding: .utf8)) ?? ""
let script = "{ const own = document.createElement(\"script\"); own.textContent = " + String(data: try! JSONEncoder().encode([text]), encoding: .utf8)! + "[0]; document.documentElement.append(own); }"
let prefix = words[2], limit = Double(words.count > 3 ? words[3] : "40") ?? 40, gap = Double(words.count > 4 ? words[4] : "70") ?? 70
func now() -> Int { Int(Date().timeIntervalSince1970 * 1000) }
let found = dlsym(UnsafeMutableRawPointer(bitPattern: -2), "CGWindowListCreateImage")!
typealias Take = @convention(c) (CGRect, UInt32, UInt32, UInt32) -> UnsafeRawPointer?
let take = unsafeBitCast(found, to: Take.self)
var lines: [String] = []
let lock = NSLock()
func note(_ line: String) { lock.lock(); lines.append(line); lock.unlock() }
final class Host: NSObject, NSApplicationDelegate, WKScriptMessageHandler {
    var window: NSWindow!
    var web: WKWebView!
    var last = ""
    var filming = false
    var kept: [(Int, CGImage)] = []
    func applicationDidFinishLaunching(_ notification: Notification) {
        let setup = WKWebViewConfiguration()
        setup.userContentController.add(self, name: "log")
        setup.userContentController.addUserScript(WKUserScript(source: script, injectionTime: .atDocumentEnd, forMainFrameOnly: true))
        window = NSWindow(contentRect: NSRect(x: 40, y: 60, width: 1024, height: 678), styleMask: [.titled, .closable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        web = WKWebView(frame: window.contentView!.bounds, configuration: setup)
        web.autoresizingMask = [.width, .height]
        window.contentView!.addSubview(web)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        web.load(URLRequest(url: address))
        let tree = NSSelectorFromString("_scrollingTreeAsText")
        note("\(now()) H tree \(web.responds(to: tree)) screens \(NSScreen.screens.map { "\(Int($0.frame.width))x\(Int($0.frame.height))@\($0.backingScaleFactor)" })")
        Timer.scheduledTimer(withTimeInterval: 0.016, repeats: true) { [self] _ in
            guard filming, web.responds(to: tree), let text = web.perform(tree)?.takeUnretainedValue() as? String else { return }
            if text != last { note("\(now()) T \(text.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.joined(separator: " "))"); last = text }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + limit) { [self] in note("\(now()) H out of time"); finish() }
    }
    func film() {
        filming = true
        if ProcessInfo.processInfo.environment["PICTURES"] == "0" { return }
        let number = UInt32(window.windowNumber)
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            let start = Date()
            var i = 0
            while filming && i < 600 {
                let at = now()
                if let raw = take(CGRect.null, 8, number, 1) { kept.append((at, Unmanaged<CGImage>.fromOpaque(raw).takeRetainedValue())) }
                i += 1
                let left = Double(i) * gap / 1000 - Date().timeIntervalSince(start)
                if left > 0 { usleep(UInt32(left * 1_000_000)) }
            }
        }
    }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        let text = String(describing: message.body)
        note(text)
        if text.hasSuffix("BEGIN") { film() }
        if text.hasSuffix("END") { filming = false }
        if text.hasPrefix("WHEEL ") {
            let parts = text.split(separator: " ").compactMap { Int32($0) }
            let screen = NSScreen.screens[0].frame.height, box = window.frame
            let at = CGPoint(x: box.midX, y: screen - box.midY)
            DispatchQueue.global().async { [self] in
                CGEvent(mouseEventSource: nil, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
                usleep(60_000)
                for _ in 0..<(parts.count > 1 ? parts[1] : 8) {
                    let turn = CGEvent(scrollWheelEvent2Source: nil, units: .line, wheelCount: 1, wheel1: parts.first ?? 1, wheel2: 0, wheel3: 0)
                    turn?.location = at
                    turn?.post(tap: .cghidEventTap)
                    usleep(40_000)
                }
                DispatchQueue.main.async { self.web.evaluateJavaScript("window.wheelDone = true", completionHandler: nil) }
            }
        }
        if text == "DONE" { DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { [self] in finish() } }
    }
    func finish() {
        filming = false
        usleep(200_000)
        for (at, image) in kept {
            let wide = 1024, high = Int(Double(image.height) * 1024 / Double(image.width))
            guard let c = CGContext(data: nil, width: wide, height: high, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { continue }
            c.draw(image, in: CGRect(x: 0, y: 0, width: wide, height: high))
            guard let half = c.makeImage(), let file = CGImageDestinationCreateWithURL(URL(fileURLWithPath: "\(prefix)-\(at).jpg") as CFURL, "public.jpeg" as CFString, 1, nil) else { continue }
            CGImageDestinationAddImage(file, half, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
            _ = CGImageDestinationFinalize(file)
        }
        try? lines.joined(separator: "\n").write(toFile: "\(prefix).txt", atomically: true, encoding: .utf8)
        print("\(prefix): \(kept.count) pictures, \(lines.count) lines")
        exit(0)
    }
}
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let host = Host()
app.delegate = host
app.run()
