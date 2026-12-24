// A window of the system's own WebKit, driven from a list of steps, for what only a real Mac's engine does.
//   probe steps <file>          one step a line, see run()
//   probe type <switches> <words>   types the words as a keyboard does and says what the field then holds
import AppKit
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

final class Stage {
    let window: NSWindow
    var web: WKWebView
    var styles = ""
    var early = ""
    init(_ w: Double, _ h: Double) {
        window = NSWindow(contentRect: NSRect(x: 60, y: 40, width: w, height: h), styleMask: [.titled, .closable, .resizable, .fullSizeContentView], backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.titleVisibility = .hidden
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: w, height: h))
        renew()
        window.makeKeyAndOrderFront(nil)
        app.activate(ignoringOtherApps: true)
        pump(0.4)
    }
    // A new view, so that nothing of the last page is left, with the styles put in before the page's own.
    func renew() {
        let config = WKWebViewConfiguration()
        let css = styles.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "`", with: "\\`")
        let first = """
        \(early)
        (() => {
          const put = () => { const s = document.createElement('style'); s.id = 'probe'; s.textContent = `\(css)`; (document.head ?? document.documentElement).append(s); };
          document.addEventListener('DOMContentLoaded', put);
          window.said = [];
          let last = '';
          const watch = () => {
            const t = document.querySelector('.new-chat-title');
            if (t) {
              const tops = [...t.querySelectorAll('.new-chat-word')].map((w) => w.offsetTop);
              const now = `lines ${new Set(tops).size} width ${t.offsetWidth} height ${t.offsetHeight} fonts ${document.fonts.status}`;
              if (now !== last) { last = now; window.said.push(`${Math.round(performance.now())}ms ${now}`); }
            }
            requestAnimationFrame(watch);
          };
          requestAnimationFrame(watch);
        })();
        """
        config.userContentController.addUserScript(WKUserScript(source: first, injectionTime: .atDocumentStart, forMainFrameOnly: true))
        let size = window.contentView?.bounds.size ?? web.frame.size
        web.removeFromSuperview()
        web = WKWebView(frame: NSRect(origin: .zero, size: size), configuration: config)
        web.autoresizingMask = [.width, .height]
        window.contentView?.addSubview(web)
        window.makeFirstResponder(web)
    }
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
    func mouse(_ x: Double, _ y: Double) {
        let inside = web.convert(NSPoint(x: x, y: web.isFlipped ? y : web.bounds.height - y), to: nil)
        let at = window.convertPoint(toScreen: inside)
        let point = CGPoint(x: at.x, y: NSScreen.screens[0].frame.height - at.y)
        for kind in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
            CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: point, mouseButton: .left)?.post(tap: .cghidEventTap)
            pump(0.06)
        }
    }
    func press(_ code: UInt16, _ flags: CGEventFlags) {
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)
            event?.flags = flags
            event?.post(tap: .cghidEventTap)
            pump(0.04)
        }
    }
    func type(_ text: String) {
        for unit in text.utf16 {
            for down in [true, false] {
                let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)
                var one = unit
                event?.keyboardSetUnicodeString(stringLength: 1, unicodeString: &one)
                event?.flags = []
                event?.post(tap: .cghidEventTap)
                pump(0.03)
            }
        }
    }
    func shot(_ file: String) {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
        task.arguments = ["-x", "-o", "-l", "\(window.windowNumber)", file]
        try? task.run()
        while task.isRunning { pump(0.02) }
    }
}

func run(_ file: String) {
    let stage = Stage(1440, 900)
    for line in (try? String(contentsOfFile: file, encoding: .utf8))?.split(separator: "\n", omittingEmptySubsequences: true) ?? [] {
        let text = String(line)
        if text.hasPrefix("#") { continue }
        let verb = text.prefix { $0 != " " }
        let rest = String(text.dropFirst(verb.count + 1))
        let parts = rest.split(separator: " ").map(String.init)
        switch verb {
        case "say": print("\n== \(rest)")
        case "size":
            stage.window.setContentSize(NSSize(width: Double(parts[0]) ?? 1440, height: Double(parts[1]) ?? 900))
            pump(0.4)
        case "style": stage.styles = rest
        case "early": stage.early = rest
        case "go":
            stage.renew()
            if let url = URL(string: rest) { stage.web.load(URLRequest(url: url)) }
            pump(0.3)
        case "until": // until <an expression>: at most 25 seconds
            let end = Date(timeIntervalSinceNow: 12)
            while Date() < end, stage.js("return !!(\(rest))") != "1" { pump(0.05) }
            if Date() >= end { print("never came: \(rest)") }
        case "wait": pump((Double(rest) ?? 300) / 1000)
        case "js": print(stage.js(rest))
        case "click": // click <selector>
            let place = stage.js("const r = document.querySelector(\(String(reflecting: rest)))?.getBoundingClientRect(); return r ? `${r.x + r.width / 2} ${r.y + r.height / 2}` : ''")
            let at = place.split(separator: " ").compactMap { Double($0) }
            if at.count == 2 { stage.mouse(at[0], at[1]) } else { print("nothing at \(rest): \(place)") }
        case "at": stage.mouse(Double(parts[0]) ?? 0, Double(parts[1]) ?? 0)
        case "key": stage.press(UInt16(parts[0]) ?? 53, parts.contains("cmd") ? .maskCommand : parts.contains("shift") ? .maskShift : [])
        case "type": stage.type(rest)
        case "shot": stage.shot(rest)
        default: print("no such step: \(verb)")
        }
        fflush(stdout)
    }
}

switch words.first {
case "steps": run(words[1])
case "type":
    // The switches, joined by commas: web (as the app sets them now), and one way each to turn the period off.
    let ways = Set(words[1].split(separator: ",").map(String.init))
    let defaults = UserDefaults.standard
    if ways.contains("web") { defaults.register(defaults: ["WebAutomaticDashSubstitutionEnabled": false, "WebAutomaticQuoteSubstitutionEnabled": false, "WebAutomaticSpellingCorrectionEnabled": false]) }
    if ways.contains("replacement") { defaults.register(defaults: ["WebAutomaticTextReplacementEnabled": false]) }
    if ways.contains("register") { defaults.register(defaults: ["NSAutomaticPeriodSubstitutionEnabled": false]) }
    if ways.contains("argument") {
        var domain = defaults.volatileDomain(forName: UserDefaults.argumentDomain)
        domain["NSAutomaticPeriodSubstitutionEnabled"] = false
        defaults.setVolatileDomain(domain, forName: UserDefaults.argumentDomain)
    }
    if ways.contains("own") { defaults.set(false, forKey: "NSAutomaticPeriodSubstitutionEnabled") }
    let stage = Stage(900, 500)
    stage.web.loadHTMLString("<!doctype html><textarea autofocus rows=6 cols=80></textarea><p><input size=80></p>", baseURL: nil)
    pump(1.2)
    _ = stage.js("document.querySelector('textarea').focus(); return 1")
    pump(0.3)
    stage.type(words[2...].joined(separator: " "))
    print("typed")
    pump(0.6)
    print("\(words[1]) | the system says a period: \(NSSpellChecker.isAutomaticPeriodSubstitutionEnabled), a replacement: \(NSSpellChecker.isAutomaticTextReplacementEnabled), a capital: \(NSSpellChecker.isAutomaticCapitalizationEnabled)")
    print("    \(stage.js("return document.querySelector('textarea').value"))")
    if ways.contains("own") { defaults.removeObject(forKey: "NSAutomaticPeriodSubstitutionEnabled") }
default: _exit(2)
}
_exit(0) // the system hangs in its own farewells otherwise
