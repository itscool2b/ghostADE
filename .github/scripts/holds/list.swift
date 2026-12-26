// Throwaway: the app's own ChatList (ChatList.swift beside this) in a chat that drives itself, every frame measured.
import Darwin
import SwiftUI
import UIKit

struct Case {
  var name: String
  var rows = 14
  var grows: CGFloat = 300
  var below: CGFloat = 220
  /// "head": a line over what it opens; "all": a text folded over the button that opens it.
  var kind = "head"
  var calm = false
  /// Scrolled up so far, as by hand.
  var up: CGFloat = 0
  var foot = false
  /// How folding from the foot learns how much shorter the part gets.
  var folds = "told"
  var old = false
  var act = "open"
  /// The old way, with what is short standing at the foot of the screen, as it was.
  var aligned = true
  var way = "y"
  /// The agent is at work.
  var working = false
  /// Pushed onto the stack, as from the Inbox.
  var pushed = false
  /// Words arrive one by one from an empty chat, before anything is pressed.
  var grown = false
  /// All of it comes at once after "Opening the chat.", as in a chat opened from the Inbox.
  var arrives = false
  /// Every frame takes long, as on a busy phone.
  var slow = false
  /// The pill's animation is the pill's alone.
  var scoped = true
}

extension ChatList {
  static var foot = "told"
  static var way = "y"
  /// SwiftUI's echoes change the position too, as with `$list.position`.
  static var raw = false
  static var tells = 0
  /// The ways to let go of the end; the app's own line is the one own.mjs puts here.
  func hold(_ window: Window) {
    switch Self.way {
    case "y":
      var transaction = Transaction()
      transaction.disablesAnimations = true
      withTransaction(transaction) { position.scrollTo(y: window.top) }
    case "fresh": position = ScrollPosition()
    case "freshY": position = ScrollPosition(y: window.top)
    case "both": position.scrollTo(y: window.top); position.isPositionedByUser = true
    default: position.isPositionedByUser = true
    }
  }
}

/// As the released app looks at the end of its chat.
nonisolated struct Foot: Equatable {
  let inView: Bool
  let covered: CGFloat
  init(_ geometry: ScrollGeometry) {
    inView = geometry.contentSize.height <= geometry.containerSize.height || geometry.visibleRect.maxY >= geometry.contentSize.height - 80
    covered = geometry.contentInsets.bottom
  }
}

final class MarkView: UIView { static var all: [String: MarkView] = [:] }
struct Mark: UIViewRepresentable {
  let name: String
  func makeUIView(context: Context) -> MarkView { let view = MarkView(); view.isUserInteractionEnabled = false; MarkView.all[name] = view; return view }
  func updateUIView(_ view: MarkView, context: Context) { MarkView.all[name] = view }
}
func rect(_ name: String) -> CGRect? {
  guard let view = MarkView.all[name], let window = view.window else { return nil }
  let layer = view.layer.presentation() ?? view.layer
  return layer.convert(layer.bounds, to: window.layer.presentation() ?? window.layer)
}
func scroller() -> UIScrollView? {
  for name in ["line", "row 0", "after"] {
    var view: UIView? = MarkView.all[name]?.window == nil ? nil : MarkView.all[name]
    while let one = view { if let found = one as? UIScrollView { return found }; view = one.superview }
  }
  return nil
}

@Observable final class Driver {
  var words = 0
  var rows = 0
  var asks = true
  var pages = 0
  var loading = false
  @ObservationIgnored var press: () -> Void = {}
  @ObservationIgnored var pressFoot: () -> Void = {}
  @ObservationIgnored var readsOn: () -> Void = {}
  @ObservationIgnored var list: ChatList?
  @ObservationIgnored var pill: [Bool] = []
  @ObservationIgnored var told: [String] = []
  /// What SwiftUI says of whoever moves the list.
  @ObservationIgnored var moves: [String] = []
}

struct Head: View {
  let one: Case
  let driver: Driver
  @Unfolds private var open
  var body: some View {
    VStack(alignment: .leading, spacing: 10) {
      Text("Worked for 3 min 12 s").frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).background(Color.yellow).background(Mark(name: "line"))
      if open {
        VStack(alignment: .leading, spacing: 10) {
          Text("What opened").frame(maxWidth: .infinity, minHeight: one.grows, alignment: .topLeading).background(Color.green.opacity(0.3))
          Text("Fold the work").frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        }
        .transition(.opacity)
      }
    }
    .unfolds($open)
    .onAppear { driver.press = { $open.toggle() }; driver.pressFoot = { $open.toggle(from: .bottom) } }
  }
}
struct All: View {
  let one: Case
  let driver: Driver
  @Unfolds private var open
  var body: some View {
    VStack(alignment: .leading, spacing: 4) {
      Text("command").frame(height: 16).background(Mark(name: "line"))
      Text("The command").frame(maxWidth: .infinity, minHeight: open ? 200 + one.grows : 200, alignment: .topLeading).background(Color.green.opacity(0.3))
      Text(open ? "Show less" : "Show all").frame(minHeight: 44)
    }
    .unfolds($open)
    .onAppear { driver.press = { $open.toggle(from: .bottom) }; driver.pressFoot = driver.press }
  }
}

struct Listed: ViewModifier {
  let list: ChatList?
  func body(content: Content) -> some View { if let list { content.listed(in: list) } else { content } }
}

struct Chat: View {
  let one: Case
  let driver: Driver
  @State private var list = ChatList()
  @State private var follows = true
  @State private var atBottom = true
  @State private var position = ScrollPosition(edge: .bottom)
  private static let heights: [CGFloat] = [60, 180, 90, 320, 60, 240, 75, 400, 120, 60, 280, 90, 150, 60]

  private var scroll: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 22) {
        if driver.rows == 0, one.grown || one.arrives { Text("Opening the chat.").frame(maxWidth: .infinity).padding(.top, 40) }
        ForEach(-driver.pages * 4..<driver.rows, id: \.self) { index in
          let height = Self.heights[((index % 14) + 14) % 14]
          Text("Row \(index)").frame(maxWidth: .infinity, minHeight: height, alignment: .topLeading).background(Color(white: 0.95)).background { if index == 0 || index == 5 { Mark(name: "row \(index)") } }
        }
        if driver.asks {
          VStack(alignment: .leading, spacing: 10) {
            Text("What the agent said").frame(maxWidth: .infinity, minHeight: 80, alignment: .leading)
            if one.kind == "head" { Head(one: one, driver: driver) } else { All(one: one, driver: driver) }
            Text("The answer").frame(maxWidth: .infinity, minHeight: one.below, alignment: .topLeading).background(Color.blue.opacity(0.2)).background(Mark(name: "after"))
          }
        }
        ForEach(0..<driver.words, id: \.self) { index in Text("More words \(index)").frame(minHeight: 40) }
      }
      .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 20)
      .modifier(Listed(list: one.old ? nil : list))
    }
  }

  @ViewBuilder private var held: some View {
    if one.old {
      scroll
        .scrollPosition($position)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .defaultScrollAnchor(one.aligned ? .bottom : nil, for: .alignment)
        .defaultScrollAnchor(follows ? .bottom : nil, for: .sizeChanges)
        .scrollDismissesKeyboard(.interactively)
        .onScrollGeometryChange(for: Foot.self, of: Foot.init) { before, now in
          let held = before.inView && now.covered > before.covered
          if held { follows = true; position.scrollTo(edge: .bottom) }
          atBottom = now.inView || held
          if atBottom { follows = true }
        }
        .onChange(of: driver.words + driver.rows + (driver.asks ? 1 : 0)) { if atBottom { withAnimation(.smooth) { follows = true; position.scrollTo(edge: .bottom) } } }
        .overlay(alignment: .bottomTrailing) { if !atBottom { Text("Latest").padding(16).transition(.scale.combined(with: .opacity)) } }
        .animation(.snappy, value: atBottom)
    } else {
      scroll
        .scrolls(list)
        .scrollDismissesKeyboard(.interactively)
        .onChange(of: driver.words + driver.rows + (driver.asks ? 1 : 0)) { if list.follows { withAnimation(.smooth) { list.toEnd() } } }
        .overlay(alignment: .bottomTrailing) { ZStack { if !list.atEnd { Text("Latest").padding(16).transition(.scale.combined(with: .opacity)) } }.animation(.snappy, value: list.atEnd) }
        .animation(.snappy, value: one.scoped ? false : list.atEnd)
        .onChange(of: list.atEnd) { _, now in driver.pill.append(!now) }
        .onScrollPhaseChange { before, now in driver.moves.append("PHASE \(before)>\(now) byUser \(list.position.isPositionedByUser)") }
        .onScrollGeometryChange(for: ChatList.Window.self, of: ChatList.Window.init) { before, now in
          let still = (before.total, before.height, before.covered) == (now.total, now.height, now.covered)
          if before.top != now.top || !still { driver.moves.append("\(Int(before.top))>\(Int(now.top))\(still ? "" : "*")\(list.position.isPositionedByUser ? " byUser" : "")\(list.follows ? "" : " let go")") }
        }
    }
  }

  @State private var path: [Int] = []
  @Namespace private var zoom
  private var screen: some View {
      ZStack(alignment: .bottom) { Color.white.ignoresSafeArea(); held }
        .safeAreaBar(edge: .top) { Text("ghost/branch").frame(maxWidth: .infinity, minHeight: 50).background(Color(white: 0.9)) }
        .safeAreaBar(edge: .bottom) { Text("Message the agent").frame(maxWidth: .infinity, minHeight: 90).background(Color(white: 0.9)) }
        .navigationTitle("Fix the login form").navigationBarTitleDisplayMode(.inline)
        .onScrollGeometryChange(for: String.self, of: { g in "offset \(Int(g.contentOffset.y)) size \(Int(g.contentSize.height)) insets \(Int(g.contentInsets.top))/\(Int(g.contentInsets.bottom)) container \(Int(g.containerSize.height)) visible \(Int(g.visibleRect.minY))-\(Int(g.visibleRect.maxY))" }) { _, now in driver.told.append(now) }
  }

  var body: some View {
    NavigationStack(path: $path) {
      if one.pushed {
        Text("Inbox").navigationDestination(for: Int.self) { _ in screen.navigationTransition(.zoom(sourceID: 1, in: zoom)) }
      } else { screen }
    }
    .onAppear {
      driver.list = list
      list.working = one.working
      driver.readsOn = { follows = false; position.isPositionedByUser = true }
      if one.pushed { path = [1] }
    }
  }
}

func say(_ text: String) { FileHandle.standardOutput.write(Data((text + "\n").utf8)) }
func f(_ value: CGFloat) -> String { String(format: "%.1f", value) }

nonisolated(unsafe) private var mainThread = pthread_self()
nonisolated(unsafe) private let stack = UnsafeMutablePointer<UnsafeMutableRawPointer?>.allocate(capacity: 160)
nonisolated func tellsWhereItIs() {
  mainThread = pthread_self()
  stack.initialize(repeating: nil, count: 160)
  signal(SIGUSR2) { _ in
    let count = backtrace(stack, 160)
    backtrace_symbols_fd(stack, count, 1)
  }
}
/// Ends the app when its main thread has done nothing for eight seconds and does not come back: what ran hangs a person's phone as well.
nonisolated final class Beat: @unchecked Sendable {
  static let shared = Beat()
  private let lock = NSLock()
  private var index = 0, name = "", last = Date()
  init() {
    Thread.detachNewThread { [self] in
      while true {
        Thread.sleep(forTimeInterval: 1)
        self.lock.lock(); let gone = Date().timeIntervalSince(self.last), at = self.index, what = self.name; self.lock.unlock()
        guard gone > 8 else { continue }
        FileHandle.standardOutput.write(Data("STALL \(at) \(what)\n".utf8))
        for _ in 0..<4 { pthread_kill(mainThread, SIGUSR2); Thread.sleep(forTimeInterval: 0.6); FileHandle.standardOutput.write(Data("----\n".utf8)) }
        Thread.sleep(forTimeInterval: 8)
        self.lock.lock(); let now = Date().timeIntervalSince(self.last); self.lock.unlock()
        if now < 8 { FileHandle.standardOutput.write(Data("CAME BACK \(at) \(what)\n".utf8)); continue }
        FileHandle.standardOutput.write(Data("HANG \(at) \(what)\n".utf8)); _exit(7)
      }
    }
  }
  func now(_ index: Int, _ name: String) { lock.lock(); self.index = index; self.name = name; last = Date(); lock.unlock() }
  func beat() { lock.lock(); last = Date(); lock.unlock() }
}

final class Runner: NSObject {
  private var link: CADisplayLink?
  private var frames: [CGFloat] = []
  var offsets: [Int] = []
  private var name = "line"
  var tells = false
  var slow = false
  @objc private func tick() { Beat.shared.beat(); if slow { usleep(70_000) }; offsets.append(Int((scroller()?.contentOffset.y ?? -9999).rounded())); if let line = rect(name)?.minY { frames.append(line) } }
  func start() { link = CADisplayLink(target: self, selector: #selector(tick)); link?.add(to: .main, forMode: .common) }
  func watch(_ seconds: Double, _ mark: String = "line", _ act: () -> Void) async -> (from: CGFloat, to: CGFloat, said: String) {
    name = mark
    let from = rect(mark)?.minY ?? -1
    frames = []
    act()
    try? await Task.sleep(for: .seconds(seconds))
    let to = rect(mark)?.minY ?? -1
    var jump: CGFloat = 0
    for (one, next) in zip(frames, frames.dropFirst()) { jump = max(jump, abs(next - one)) }
    if tells { say("    " + frames.prefix(44).map { String(Int($0.rounded())) }.joined(separator: " ")) }
    let low = min(from, to), high = max(from, to)
    let stray = max(0, low - (frames.min() ?? low), (frames.max() ?? high) - high)
    // Ways that turn back count: how often it changed its direction by more than a point.
    var turns = 0, way: CGFloat = 0
    for (one, next) in zip(frames, frames.dropFirst()) where abs(next - one) > 1 { let now: CGFloat = next > one ? 1 : -1; if way != 0, now != way { turns += 1 }; way = now }
    return (from, to, "\(f(from))>\(f(to)) stray \(f(stray)) step \(f(jump))\(turns > 0 ? " BACK \(turns)" : "") in \(frames.count) frames")
  }
}

struct Root: View {
  @State private var one: Case?
  @State private var turn = 0
  @State private var driver = Driver()
  @State private var runner = Runner()
  var body: some View {
    ZStack { Color.white.ignoresSafeArea(); if let one { Chat(one: one, driver: driver).id(turn) } }.task { await run() }
  }
  private func end() -> CGFloat {
    guard let list = scroller() else { return -9999 }
    return list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height - list.contentOffset.y
  }
  private func window() -> (top: CGFloat, bottom: CGFloat) {
    guard let list = scroller(), let place = list.superview?.convert(list.frame, to: nil) else { return (0, 0) }
    return (place.minY + list.adjustedContentInset.top, place.maxY - list.adjustedContentInset.bottom)
  }
  private func drag(_ up: CGFloat) {
    guard let list = scroller() else { return }
    list.delegate?.scrollViewWillBeginDragging?(list)
    let last = list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height
    list.contentOffset.y = min(last, max(-list.adjustedContentInset.top, list.contentOffset.y - up))
    list.delegate?.scrollViewDidEndDragging?(list, willDecelerate: false)
  }
  /// Where the desktop's rule puts the line.
  private func ruled(_ one: Case, _ line: CGRect, _ grown: CGFloat, _ after: CGFloat) -> CGFloat {
    let seen = window()
    let last = one.up <= 64 && (after <= 96 || one.working && grown <= 96)
    let needed = line.maxY + grown + (last ? after : 16) - seen.bottom
    let most = line.minY - seen.top - (seen.bottom - seen.top) / 4
    return line.minY - max(0, min(needed, most))
  }

  private func run() async {
    tellsWhereItIs()
    runner.start()
    try? await Task.sleep(for: .seconds(2))
    var cases: [Case] = []
    let still = UIAccessibility.isReduceMotionEnabled
    say("reduce motion \(still)")
    for calm in [still] {
      let word = calm ? "calm" : "glides"
      cases += [
        Case(name: "\(word) fits", grows: 60, below: 220, calm: calm),
        Case(name: "\(word) goes a little", grows: 260, below: 220, calm: calm),
        Case(name: "\(word) goes to a quarter", grows: 900, below: 220, calm: calm),
        Case(name: "\(word) last thing, small", grows: 60, below: 20, calm: calm),
        Case(name: "\(word) last thing, tall", grows: 900, below: 20, calm: calm),
        Case(name: "\(word) read above the end", grows: 300, below: 400, calm: calm, up: 260),
        Case(name: "\(word) read above the end, last thing", grows: 300, below: 20, calm: calm, up: 70),
        Case(name: "\(word) opens a little", grows: 40, below: 120, kind: "all", calm: calm),
        Case(name: "\(word) opens a little, agent at work", grows: 20, below: 220, calm: calm, working: true),
        Case(name: "\(word) opens a lot, agent at work", grows: 300, below: 220, calm: calm, working: true),
        Case(name: "\(word) show all", grows: 500, below: 120, kind: "all", calm: calm),
        Case(name: "\(word) short chat, stays short", rows: 1, grows: 60, below: 120, calm: calm),
        Case(name: "\(word) short chat, grows long", rows: 1, grows: 700, below: 120, calm: calm),
        Case(name: "\(word) foot, head out of view", grows: 900, below: 220, calm: calm, foot: true),
        Case(name: "\(word) foot, head in view", grows: 100, below: 220, calm: calm, foot: true),
        Case(name: "\(word) show less, head out of view", grows: 900, below: 220, kind: "all", calm: calm, foot: true),
        Case(name: "\(word) pressed twice at once", grows: 900, below: 220, calm: calm, act: "twice"),
      ]
      for folds in ["told", "anchor", "frames"] {
        for rows in [3, 14] {
          for grows: CGFloat in [500, 900, 2400] {
            for kind in ["head", "all"] {
              for below: CGFloat in [120, 220] {
                cases.append(Case(name: "\(word) FOLDS \(folds) \(kind) \(Int(grows)) of \(rows) rows, below \(Int(below))", rows: rows, grows: grows, below: below, kind: kind, calm: calm, foot: true, folds: folds))
              }
            }
          }
        }
      }
    }
    for old in still ? [] : [true, false] {
      let word = old ? "TODAY" : "new"
      cases += [
        Case(name: "\(word) words at the end", old: old, act: "words"),
        Case(name: "\(word) words, reader 300 up by hand", up: 300, old: old, act: "words"),
        Case(name: "\(word) words, reader 1200 up by hand", up: 1200, old: old, act: "words"),
        Case(name: "\(word) earlier messages at the top", up: 99999, old: old, act: "earlier"),
      ]
    }
    if !still {
      for kind in ["all", "head"] {
        let what = kind == "all" ? "show all" : "opens"
        cases += [
          Case(name: "TODAY grown \(what)", rows: 6, below: 200, kind: kind, old: true, pushed: true, grown: true),
          Case(name: "TODAY grown \(what), 120", rows: 6, grows: 120, below: 200, kind: kind, old: true, pushed: true, grown: true),
          Case(name: "TODAY long \(what), 120", grows: 120, below: 200, kind: kind, old: true),
        ]
        for way in ["y", "user"] {
          cases += [
            Case(name: "new grown \(way) \(what), 120", rows: 6, grows: 120, below: 200, kind: kind, way: way, pushed: true, grown: true),
            Case(name: "new short \(way) \(what)", rows: 2, grows: 120, below: 60, kind: kind, way: way, pushed: true, grown: true),
            Case(name: "new short \(way) \(what), grows long", rows: 2, grows: 700, below: 60, kind: kind, way: way, pushed: true, grown: true),
          ]
          cases += [
            Case(name: "new grown \(way) \(what)", rows: 6, below: 200, kind: kind, way: way, pushed: true, grown: true),
            Case(name: "new grown \(way) \(what), last thing", rows: 6, below: 20, kind: kind, way: way, pushed: true, grown: true),
          ]
        }
      }
    }
    if !still {
      for way in ["TODAY", "user", "y", "both", "fresh"] {
        for kind in ["all", "head"] {
          let name = "slow \(way) \(kind == "all" ? "show all" : "opens")"
          cases += [
            Case(name: "\(name), arrives", rows: 3, grows: 212, below: 200, kind: kind, old: way == "TODAY", way: way, pushed: true, arrives: true, slow: true),
            Case(name: "\(name), grown", rows: 4, grows: 212, below: 200, kind: kind, old: way == "TODAY", way: way, pushed: true, grown: true, slow: true),
          ]
        }
      }
      for old in [true, false] {
        for kind in ["all", "head"] {
          for rows in [3, 14, 40] {
            for below: CGFloat in [20, 120, 220] {
              for all in [true, false] {
                cases.append(Case(name: "\(all ? "comes" : "there") \(old ? "TODAY" : "new") \(kind) \(rows) rows, below \(Int(below))", rows: rows, below: below, kind: kind, old: old, act: "comes", pushed: true, arrives: all))
              }
            }
          }
        }
      }
    }
    if !still {
      for scoped in [true, false] {
        for rows in [3, 14] {
          for grows: CGFloat in [260, 900] {
            cases.append(Case(name: "SENDS \(scoped ? "pill alone" : "pill and list") \(Int(grows)) of \(rows) rows", rows: rows, grows: grows, below: 60, act: "sends", pushed: true, arrives: true, scoped: scoped))
          }
        }
      }
    }
    for what in ["closes", "opens a little", "opens a lot"] {
      cases += [
        Case(name: "ARRIVES as it \(what)", grows: what == "opens a lot" ? 900 : 60, below: 220, act: "arriving"),
        Case(name: "ARRIVES as it \(what), agent at work", grows: what == "opens a lot" ? 900 : 60, below: 20, act: "arriving", working: true),
      ]
    }
    if !still {
      for what in ["VoiceOver scrolls up", "VoiceOver scrolls down", "VoiceOver's cursor", "the status bar", "words"] {
        cases.append(Case(name: "WHO \(what)", below: 200, act: "who"))
      }
    }
    let named = (ProcessInfo.processInfo.environment["ONLY"] ?? "").split(separator: ",").map(String.init)
    if !named.isEmpty { cases = cases.filter { one in named.contains { one.name.contains($0) } } }
    let once = cases
    for _ in 1..<max(1, Int(ProcessInfo.processInfo.environment["TIMES"] ?? "") ?? 1) { cases += once }
    let from = Int(ProcessInfo.processInfo.environment["FROM"] ?? "") ?? 0
    // One of several parts: "1/3" is every third case from the second on.
    let part = (ProcessInfo.processInfo.environment["PART"] ?? "").split(separator: "/").compactMap { Int($0) }
    let every = part.count == 2 ? part[1] : 1, first = part.count == 2 ? part[0] : 0
    for (index, next) in cases.enumerated() where index >= from && index % every == first {
      Beat.shared.now(index, next.name)
      MarkView.all = [:]
      driver = Driver(); one = next; turn += 1
      ChatList.way = next.way
      ChatList.foot = next.folds
      ChatList.raw = ProcessInfo.processInfo.environment["RAW"] == "1"
      ChatList.tells = 0
      defer { if !next.old { say("    SwiftUI told where it is \(ChatList.tells) times") } }
      driver.rows = next.grown || next.arrives ? 0 : next.rows
      driver.asks = !(next.grown || next.arrives)
      UIView.setAnimationsEnabled(true)
      try? await Task.sleep(for: .seconds(next.pushed ? 1.4 : 0.6))
      if next.arrives { driver.rows = next.rows; driver.asks = true; try? await Task.sleep(for: .seconds(next.act == "comes" ? 0.9 : 1.5)) }
      if next.grown {
        var ends: [Int] = []
        for _ in 0..<next.rows { driver.rows += 1; try? await Task.sleep(for: .seconds(0.45)); ends.append(Int(end().rounded())) }
        driver.asks = true
        try? await Task.sleep(for: .seconds(1.2))
        say("  \(next.name): the end as it grew \(ends) then \(f(end()))")
      }
      if turn == 1 { say("GEOMETRY \(driver.told.last ?? "none") | uikit window \(window()) end \(f(end()))") }
      let before = end()
      if next.up > 0 { drag(next.up); try? await Task.sleep(for: .seconds(0.4)) }
      let up = end()
      let byHand = next.old ? "" : " byHand \(driver.list?.position.isPositionedByUser ?? false) atEnd \(driver.list?.atEnd ?? false)"
      driver.pill = []
      runner.slow = next.slow
      defer { runner.slow = false }
      switch next.act {
      case "comes":
        // Where the chat's last thing ends, and where what is seen of it does.
        func last() -> String { let foot = (rect("after")?.maxY ?? -9999) + 20 + CGFloat(driver.words) * 62; return "ends at \(f(foot)) of \(f(window().bottom))\(abs(foot - window().bottom) > 4 && foot + 1 < window().bottom && (scroller()?.contentOffset.y ?? 0) > -100 ? " PAST" : foot - window().bottom > 4 ? " SHORT" : "")" }
        let first = last(), place = "offset \(f(scroller()?.contentOffset.y ?? -1)) size \(f(scroller()?.contentSize.height ?? -1))"
        driver.words += 1
        try? await Task.sleep(for: .seconds(0.7))
        say("\(next.name) | \(first) (\(place)) | with words \(last())")
      case "words":
        // What is in view in the middle of the screen.
        let mark = ["line", "after", "row 5", "row 0"].first { (rect($0)?.minY ?? -9999) > 60 && (rect($0)?.minY ?? 9999) < 820 } ?? "after"
        let first = await runner.watch(0.6, mark) { driver.words += 1 }
        let more = await runner.watch(0.6, mark) { driver.words += 3 }
        say("\(next.name)\(byHand) | end \(f(before)) then \(f(up)) | \(mark) \(first.said) (end \(f(end()))) | again \(more.said) (end \(f(end())))")
      case "arriving":
        // Words that arrive while something opens or closes.
        if next.name.contains("closes") { press(next); try? await Task.sleep(for: .seconds(0.9)) }
        let left = end()
        let turned = await runner.watch(1.0) { press(next); Task { try? await Task.sleep(for: .milliseconds(120)); driver.words += 1; try? await Task.sleep(for: .milliseconds(120)); driver.words += 1 } }
        let after = end(), follows = driver.list?.follows ?? false, pill = driver.pill
        let more = await runner.watch(0.6) { driver.words += 1 }
        say("\(next.name) | \(turned.said) (end \(f(left)) then \(f(after))) follows \(follows) pill \(pill) | a word more \(more.said) (end \(f(end())))")
      case "sends":
        // Something is open at the end, and a message is sent: its row comes, then what the agent does.
        press(next); try? await Task.sleep(for: .seconds(0.9))
        let open = end()
        runner.offsets = []
        driver.moves = []
        driver.list?.toEnd()
        try? await Task.sleep(for: .seconds(0.12))
        driver.words += 1
        try? await Task.sleep(for: .seconds(0.25))
        driver.words += 2
        try? await Task.sleep(for: .seconds(1.1))
        var runs: [String] = []
        for one in runner.offsets where runs.last != String(one) { runs.append(String(one)) }
        say("\(next.name) | end \(f(open)) then \(f(end())) follows \(driver.list?.follows ?? false) pill \(driver.pill) | lowest \(runner.offsets.min() ?? 0) of first \(runner.offsets.first ?? 0) | \(runs.prefix(60).joined(separator: " "))")
      case "who":
        driver.moves = []
        let list = scroller()
        switch next.name {
        case let name where name.contains("scrolls up"): say("    took it \(list?.accessibilityScroll(.up) ?? false)")
        case let name where name.contains("scrolls down"): say("    took it \(list?.accessibilityScroll(.down) ?? false)")
        case let name where name.contains("cursor"): list?.scrollRectToVisible(CGRect(x: 0, y: 200, width: 100, height: 60), animated: true)
        case let name where name.contains("status"):
          let selector = NSSelectorFromString("_scrollToTopIfPossible:")
          if let list, list.responds(to: selector) {
            typealias Top = @convention(c) (AnyObject, Selector, Bool) -> Bool
            say("    took it \(unsafeBitCast(list.method(for: selector), to: Top.self)(list, selector, true))")
          } else { list?.setContentOffset(CGPoint(x: 0, y: -(list?.adjustedContentInset.top ?? 0)), animated: true) }
        default: driver.words += 1; try? await Task.sleep(for: .seconds(0.12)); driver.words += 8
        }
        try? await Task.sleep(for: .seconds(1.4))
        let moves = driver.moves
        driver.moves = []
        driver.words += 1
        try? await Task.sleep(for: .seconds(0.9))
        say("\(next.name) | follows \(driver.list?.follows ?? false) end \(f(end())) | \(moves.prefix(24).joined(separator: ", ")) ... \(moves.suffix(4).joined(separator: ", ")) | then a word: \(driver.moves.prefix(6).joined(separator: ", ")) ... end \(f(end()))")
      case "earlier":
        let seen = await runner.watch(0.3, "row 0") { driver.loading = true }
        let came = await runner.watch(0.8, "row 0") { driver.pages += 1; driver.loading = false }
        say("\(next.name)\(byHand) | end \(f(before)) then \(f(up)) | asked \(seen.said) | came \(came.said)")
        let offset = scroller()?.contentOffset.y ?? -1
        let words = await runner.watch(0.6, "row 0") { driver.words += 1 }
        say("    words after that \(words.said), offset \(f(offset)) then \(f(scroller()?.contentOffset.y ?? -1))")
      case "twice":
        let line = rect("line") ?? .zero
        let both = await runner.watch(1.1) { press(next); Task { try? await Task.sleep(for: .milliseconds(150)); press(next) } }
        say("\(next.name) | \(both.said) (was \(f(line.minY))) end \(f(end())) pill \(driver.pill)")
      default:
        let line = rect("line") ?? .zero
        say("  \(next.name): \(driver.told.last ?? "none")")
        runner.tells = next.name.contains("goes") || next.name.contains("tall") || next.foot || next.name.contains("show all")
        defer { runner.tells = false }
        let height = scroller()?.contentSize.height ?? 0
        let after = height - (line.maxY - window().top) - (scroller().map { $0.contentOffset.y + $0.adjustedContentInset.top } ?? 0)
        let opened = await runner.watch(0.9) { press(next) }
        let grown = (scroller()?.contentSize.height ?? 0) - height
        let rule = next.kind == "all" ? line.minY : ruled(next, line, grown, after)
        let pill = driver.pill
        var out = "\(next.name)\(next.up > 0 ? byHand : "") | open \(opened.said) RULE \(f(rule))\(abs(rule - opened.to) > 1 ? " WRONG" : "") (end \(f(up)) then \(f(end())), grew \(f(grown)), pill \(pill))"
        let words = await runner.watch(0.6) { driver.words += 1 }
        out += " | words \(words.said) (end \(f(end())))"
        driver.words = 0
        try? await Task.sleep(for: .seconds(0.4))
        if next.foot {
          if next.grows > 300, let after = rect("after") { drag(-(after.minY - window().top - 400)) }
          try? await Task.sleep(for: .seconds(0.4))
          let head = rect("line")?.minY ?? -1
          let left = end()
          let closed = await runner.watch(0.9, "after") { driver.pressFoot() }
          out += " | FOOT, the line at \(f(head)) (end \(f(left))), what comes after \(closed.said) (end \(f(end()))) line now \(f(rect("line")?.minY ?? -1)) was \(f(head))"
        } else {
          let closed = await runner.watch(0.9) { press(next) }
          out += " | close \(closed.said) (first \(f(line.minY)), end \(f(end())))"
          let last = await runner.watch(0.6) { driver.words += 1 }
          out += " | words after \(last.said) (end \(f(end())))"
        }
        say(out)
      }
    }
    say("DONE"); exit(0)
  }
  private func press(_ one: Case) { if one.old { driver.readsOn() }; driver.press() }
}

@main struct Lists: App {
  var body: some Scene { WindowGroup { Root() } }
}
