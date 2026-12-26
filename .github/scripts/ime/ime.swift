// A window with one WKWebView and a Japanese keyboard, for what an input method's keys do in the app:
//   ime <address of the app now> <address of the app before> <folder for pictures>
// It types with real key codes, so that the system's own input method writes the words.
import AppKit
import Carbon
import WebKit

setvbuf(stdout, nil, _IONBF, 0)
let words = Array(CommandLine.arguments.dropFirst())
let app = NSApplication.shared
app.setActivationPolicy(.regular)
app.finishLaunching()

func pump(_ seconds: Double) {
    let end = Date(timeIntervalSinceNow: seconds)
    repeat {
        if let event = app.nextEvent(matching: .any, until: Date(timeIntervalSinceNow: 0.008), inMode: .default, dequeue: true) { app.sendEvent(event) }
    } while Date() < end
}

func sources(_ id: String?, _ all: Bool) -> [TISInputSource] {
    let filter = id.map { [kTISPropertyInputSourceID as String: $0] as CFDictionary }
    return TISCreateInputSourceList(filter, all)?.takeRetainedValue() as? [TISInputSource] ?? []
}
func name(_ source: TISInputSource) -> String {
    guard let raw = TISGetInputSourceProperty(source, kTISPropertyInputSourceID) else { return "?" }
    return Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue() as String
}
func current() -> String { name(TISCopyCurrentKeyboardInputSource().takeRetainedValue()) }

let window = NSWindow(contentRect: NSRect(x: 60, y: 80, width: 1100, height: 660), styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
let web = WKWebView(frame: window.contentView!.bounds)
web.autoresizingMask = [.width, .height]
window.contentView!.addSubview(web)
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)
window.makeFirstResponder(web)
pump(1)

func js(_ code: String) -> String {
    var out: String?
    web.callAsyncJavaScript(code, arguments: [:], in: nil, in: .page) { result in
        switch result {
        case .success(let value): out = "\(value)"
        case .failure(let error): out = "failed: \((error as NSError).userInfo["WKJavaScriptExceptionMessage"] ?? error)"
        }
    }
    let end = Date(timeIntervalSinceNow: 8)
    while out == nil, Date() < end { pump(0.01) }
    return out ?? "no answer"
}
func until(_ what: String, _ seconds: Double = 60) {
    let end = Date(timeIntervalSinceNow: seconds)
    while Date() < end, js("return !!(\(what))") != "1" { pump(0.05) }
    if Date() >= end { print("never came: \(what)") }
}
let codes: [Character: UInt16] = ["a": 0, "s": 1, "h": 4, "g": 5, "k": 40, "n": 45, "i": 34, "o": 31, "u": 32, "e": 14, "t": 17, "r": 15, "m": 46]
let space: UInt16 = 49, enter: UInt16 = 36, escape: UInt16 = 53
func press(_ code: UInt16, _ flags: CGEventFlags = [], _ after: Double = 0.09) {
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
        event?.flags = flags
        event?.post(tap: .cghidEventTap)
        pump(0.03)
    }
    pump(after)
}
func type(_ text: String) { for one in text { press(codes[one]!) } }
func shot(_ file: String) {
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    task.arguments = ["-x", "\(words[2])/\(file).png"]
    try? task.run()
    let end = Date(timeIntervalSinceNow: 15)
    while task.isRunning, Date() < end { pump(0.02) }
}
func japanese(_ on: Bool) {
    let id = on ? "com.apple.inputmethod.Kotoeri.RomajiTyping.Japanese" : "com.apple.keylayout.US"
    for source in sources(id, false) { _ = TISSelectInputSource(source) }
    pump(0.8)
    if !current().hasPrefix(on ? "com.apple.inputmethod" : "com.apple.keylayout") { print("the keyboard is \(current())") }
}

print("installed:", sources(nil, true).map(name).filter { $0.contains("inputmethod") }.joined(separator: " "))
let kotoeri = "com.apple.inputmethod.Kotoeri.RomajiTyping"
for id in [kotoeri, "\(kotoeri).Japanese"] {
    let found = sources(id, true)
    print("enable \(id): \(found.map { TISEnableInputSource($0) })")
}
pump(2)

// 1. What the engine says of the keys, in a page with one field.
let page = """
<!doctype html><meta charset="utf-8"><textarea id="t" style="width:900px;height:200px;font-size:28px"></textarea>
<script>
window.said = [];
for (const kind of ["keydown", "compositionstart", "compositionend", "input"])
  document.getElementById("t").addEventListener(kind, (e) => said.push(
    kind === "keydown" ? `${kind} ${e.key} ${e.keyCode}${e.isComposing ? " composing" : ""}` : `${kind} ${e.data ?? ""}`), true);
document.getElementById("t").focus();
</script>
"""
web.loadHTMLString(page, baseURL: nil)
until("document.getElementById('t') && window.said")
japanese(true)
print("the keyboard:", current())
_ = js("document.getElementById('t').focus(); said.length = 0")
// The first word starts the input method, which takes a moment.
type("nihon"); pump(4); shot("bare-composing"); press(enter); pump(0.6)
print("first word:", js("return JSON.stringify([document.getElementById('t').value, said])"))
_ = js("document.getElementById('t').value = ''; said.length = 0")
type("nihon"); pump(0.6); press(enter); pump(0.4)
print("nihon, Enter:", js("return JSON.stringify([document.getElementById('t').value, said])"))
_ = js("said.length = 0")
press(enter); pump(0.3)
print("Enter alone:", js("return JSON.stringify([document.getElementById('t').value, said])"))
_ = js("document.getElementById('t').value = ''; said.length = 0")
type("neko"); pump(0.6)
for _ in 0..<3 { press(escape); pump(0.3) }
print("neko, Escape three times:", js("return JSON.stringify([document.getElementById('t').value, said])"))

// 2. The app, now and before: a chat's message box, Search, and a chat on its way.
let state = """
const box = document.querySelector('[data-testid="composer-input"]');
const { sent, stopped } = window.tourFixture.acts();
return JSON.stringify({ box: box?.value, sent, stopped, keyboard: document.activeElement?.dataset?.testid, dialog: !!document.querySelector('dialog[open]') });
"""
for (label, address) in [("now", words[0]), ("before", words[1])] {
    print("\n== \(label)")
    func open(_ query: String) {
        japanese(false)
        web.load(URLRequest(url: URL(string: "\(address)/?preview=tour&open\(query)")!))
        pump(0.5)
        until("document.querySelector('[data-test-chat-id=\"tour-checkout\"] .chat-header') && document.querySelector('[data-testid=\"composer-input\"]:enabled') && window.tourFixture")
        pump(1)
        _ = js("document.querySelector('[data-testid=\"composer-input\"]').focus()")
        japanese(true)
    }
    open("")
    type("nihon"); pump(0.6); shot("\(label)-composing"); press(enter); pump(0.6)
    print("nihon, Enter:", js(state))
    press(enter); pump(0.6)
    print("Enter alone:", js(state))
    open("&working")
    type("neko"); pump(0.6); press(escape); pump(0.4)
    print("a turn at work, neko, Escape:", js(state))
    press(escape); pump(0.4)
    print("Escape again:", js(state))
    open("")
    press(40, .maskCommand); pump(0.8)
    type("neko"); pump(0.6); shot("\(label)-search"); press(enter); pump(0.5)
    print("Search, neko, Enter:", js(state), js("return document.querySelector('dialog[open] input')?.value"))
    press(escape); pump(0.5)
    open("&late&join=1500")
    press(19, .maskCommand, 0.03)
    type("nihon"); pump(0.4)
    print("a chat on its way, nihon:", js(state))
    shot("\(label)-ahead")
    pump(2.5)
    print("it has come, still composing:", js(state))
    press(enter); pump(0.8)
    print("Enter takes the word:", js(state), js("return document.querySelector('[data-testid=\"chat-view\"]')?.dataset.testChatId"))
    shot("\(label)-ahead-taken")
}
japanese(false)
exit(0)
