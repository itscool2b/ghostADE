// Throwaway: how a chat's list may hold what was pressed where it stands, measured in every frame.
import SwiftUI
import UIKit

enum Mode: String, CaseIterable {
  case now, tick, y, yTick, own, ownY, top, topTick, ui
}

struct Case: Equatable {
  var mode: Mode
  var animated: Bool
  var grows: CGFloat
  var below: CGFloat
  var along = false
  /// How far above the end its reader stands.
  var up: CGFloat = 0
  /// Closed from the foot of what is open, with its head out of view: what comes after stays.
  var foot = false
  var name: String { "\(mode.rawValue) \(animated ? "glides" : "at-once") grows=\(Int(grows)) below=\(Int(below))\(along ? " along" : "")\(up > 0 ? " up=\(Int(up))" : "")\(foot ? " foot" : "")" }
}

final class MarkView: UIView {
  static var all: [String: MarkView] = [:]
}
struct Mark: UIViewRepresentable {
  let name: String
  func makeUIView(context: Context) -> MarkView { let view = MarkView(); view.isUserInteractionEnabled = false; MarkView.all[name] = view; return view }
  func updateUIView(_ view: MarkView, context: Context) { MarkView.all[name] = view }
}
@MainActor func place(_ name: String) -> CGFloat? {
  guard let view = MarkView.all[name], let window = view.window else { return nil }
  let layer = view.layer.presentation() ?? view.layer
  return layer.convert(CGPoint.zero, to: window.layer.presentation() ?? window.layer).y
}
@MainActor func scroller() -> UIScrollView? {
  var view: UIView? = MarkView.all["line"]
  while let one = view { if let found = one as? UIScrollView { return found }; view = one.superview }
  return nil
}

struct Foot: Equatable {
  var inView: Bool
  var covered: CGFloat
  var height: CGFloat
  var offset: CGFloat
  var window: CGFloat
}

@Observable final class Driver {
  var open = false
  var extra = 0
  @ObservationIgnored var press: () -> Void = {}
  @ObservationIgnored var foot = Foot(inView: true, covered: 0, height: 0, offset: 0, window: 0)
  @ObservationIgnored var opening = false
  @ObservationIgnored var tells = false
}

struct Chat: View {
  let one: Case
  let driver: Driver
  @State private var follows = true
  @State private var atBottom = true
  @State private var position = ScrollPosition(edge: .bottom)

  private func toEnd() { follows = true; position.scrollTo(edge: .bottom) }

  private func toggle() {
    driver.opening = !driver.open
    withAnimation(one.animated ? .snappy : nil) { driver.open.toggle() }
  }

  private func press() {
    let opens = !driver.open
    let here = driver.foot.offset
    switch one.mode {
    case .now, .top:
      if one.foot, !opens { follows = true } else { follows = false; position.isPositionedByUser = true }
      toggle()
    case .tick, .topTick:
      if one.foot, !opens { follows = true } else { follows = false; position.isPositionedByUser = true }
      DispatchQueue.main.async { toggle() }
    case .y:
      if opens { follows = false; position.scrollTo(y: here) }
      toggle()
    case .yTick:
      if opens { follows = false; position.scrollTo(y: here) }
      DispatchQueue.main.async { toggle() }
    case .own:
      if opens { follows = false; position.isPositionedByUser = true }
      toggle()
    case .ownY:
      if opens { follows = false; position.scrollTo(y: here) }
      toggle()
    case .ui:
      if opens { follows = false; position.isPositionedByUser = true }
      let list = scroller()
      let kept = list?.contentOffset
      toggle()
      if opens, let list, let kept {
        UIView.performWithoutAnimation { list.window?.layoutIfNeeded(); list.contentOffset = kept }
      }
    }
  }

  private var sizes: UnitPoint? {
    switch one.mode {
    case .own, .ownY: nil
    case .top, .topTick: follows ? .bottom : .top
    default: follows ? .bottom : nil
    }
  }

  private var list: some View {
    ScrollView {
      LazyVStack(alignment: .leading, spacing: 22) {
        ForEach(0..<14, id: \.self) { index in
          Text("Row \(index)").frame(maxWidth: .infinity, minHeight: 60, alignment: .leading).background(Color(white: 0.96))
        }
        VStack(alignment: .leading, spacing: 10) {
          Text("What the agent said").frame(maxWidth: .infinity, minHeight: 80, alignment: .leading)
          Button { press() } label: {
            HStack { Text("Worked for 3 min 12 s"); Image(systemName: driver.open ? "chevron.up" : "chevron.down") }
              .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).background(Color.yellow)
          }
          .buttonStyle(.plain)
          .background(Mark(name: "line"))
          if driver.open {
            Text("What opened").frame(maxWidth: .infinity, minHeight: one.grows, alignment: .topLeading).background(Color.green.opacity(0.3))
              .transition(.opacity)
          }
          Text("The answer").frame(maxWidth: .infinity, minHeight: one.below, alignment: .topLeading).background(Color.blue.opacity(0.2)).background(Mark(name: "after"))
          ForEach(0..<driver.extra, id: \.self) { index in Text("More words \(index)").frame(minHeight: 40) }
        }
      }
      .padding(.horizontal, 16).padding(.top, 12).padding(.bottom, 20)
    }
  }

  private var watched: some View {
    list
      .defaultScrollAnchor(.bottom, for: .initialOffset)
      .defaultScrollAnchor(.bottom, for: .alignment)
      .defaultScrollAnchor(sizes, for: .sizeChanges)
      .onScrollGeometryChange(for: Foot.self) { geometry in
        Foot(inView: geometry.contentSize.height <= geometry.containerSize.height || geometry.visibleRect.maxY >= geometry.contentSize.height - 80,
             covered: geometry.contentInsets.bottom, height: geometry.contentSize.height,
             offset: geometry.contentOffset.y + geometry.contentInsets.top, window: geometry.visibleRect.height)
      } action: { before, now in
        driver.foot = now
        let held = before.inView && now.covered > before.covered
        if held { toEnd() }
        atBottom = now.inView || held
        if atBottom, !driver.opening, !one.foot { follows = true }
        if driver.tells { say("    height \(Int(now.height)) offset \(Int(now.offset))") }
        if one.mode == .own || one.mode == .ownY, follows, !driver.open, now.height != before.height { position.scrollTo(edge: .bottom) }
        if driver.opening, now.height > before.height {
          driver.opening = false
          if one.along {
            // The window's end goes to the end of what opened, the line to no higher than a quarter.
            let over = min(one.grows + 26 - (one.below + 20), 400)
            if over > 0 { withAnimation(one.animated ? .snappy : nil) { position.scrollTo(y: before.offset + over) } }
          }
        }
      }
      .onChange(of: driver.extra) { if atBottom, follows { withAnimation(.smooth) { toEnd() } } }
  }

  var body: some View {
    NavigationStack {
      Group {
        watched.scrollPosition($position)
      }
      .safeAreaBar(edge: .top) { Text("ghost/branch").frame(maxWidth: .infinity, minHeight: 50).background(Color(white: 0.9)) }
      .safeAreaBar(edge: .bottom) { Text("Message the agent").frame(maxWidth: .infinity, minHeight: 90).background(Color(white: 0.9)) }
      .navigationTitle("Fix the login form").navigationBarTitleDisplayMode(.inline)
    }
    .onAppear { driver.press = press }
  }
}

func say(_ text: String) { FileHandle.standardOutput.write(Data((text + "\n").utf8)) }

@MainActor final class Runner: NSObject {
  private var link: CADisplayLink?
  private var frames: [(CGFloat, CGFloat)] = []
  @objc private func tick() { if let line = place(name) { frames.append((line, scroller()?.contentOffset.y ?? -1)) } }
  func start() { link = CADisplayLink(target: self, selector: #selector(tick)); link?.add(to: .main, forMode: .common) }
  private var name = "line"
  func watch(_ seconds: Double, _ mark: String = "line", _ act: () -> Void) async -> String {
    name = mark
    let from = place(mark) ?? -1
    frames = []
    act()
    try? await Task.sleep(for: .seconds(seconds))
    let to = place(mark) ?? -1
    let all = frames.map(\.0)
    // The largest step between two frames, and how far it strayed outside the way from start to end.
    var jump: CGFloat = 0
    for (one, next) in zip(all, all.dropFirst()) { jump = max(jump, abs(next - one)) }
    let low = min(from, to), high = max(from, to)
    let stray = max(0, low - (all.min() ?? low), (all.max() ?? high) - high)
    return String(format: "%.1f>%.1f stray %.1f step %.1f", from, to, stray, jump)
  }
}

struct Root: View {
  @State private var one: Case?
  @State private var driver = Driver()
  @State private var runner = Runner()

  var body: some View {
    ZStack { Color.white.ignoresSafeArea(); if let one { Chat(one: one, driver: driver).id(one.name) } }
      .task { await run() }
  }

  private func end() -> String {
    guard let list = scroller() else { return "no list" }
    let left = list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height - list.contentOffset.y
    return String(format: "%.1f", left)
  }

  private func run() async {
    runner.start()
    try? await Task.sleep(for: .seconds(2))
    let named = (ProcessInfo.processInfo.environment["ONLY"] ?? "").split(separator: ",").map(String.init)
    let only = named.isEmpty ? nil : named
    var cases: [Case] = []
    for mode in Mode.allCases where only?.contains(mode.rawValue) ?? true {
      for animated in [true, false] { for grows in [CGFloat(60), 700] { for below in [CGFloat(20), 220] { cases.append(Case(mode: mode, animated: animated, grows: grows, below: below)) } } }
      for animated in [true, false] {
        cases.append(Case(mode: mode, animated: animated, grows: 700, below: 20, along: true))
        cases.append(Case(mode: mode, animated: animated, grows: 700, below: 220, up: 150))
        cases.append(Case(mode: mode, animated: animated, grows: 700, below: 220, foot: true))
      }
    }
    for next in cases {
      driver = Driver(); one = next
      try? await Task.sleep(for: .seconds(0.5))
      if next.up > 0, let list = scroller() { list.contentOffset.y -= next.up; try? await Task.sleep(for: .seconds(0.2)) }
      let before = end()
      driver.tells = next.mode == .tick && next.grows == 700 && next.animated && !next.foot
      let opened = await runner.watch(0.6) { driver.press() }
      driver.tells = false
      let away = end()
      if next.foot {
        if let list = scroller() { list.contentOffset.y = list.contentSize.height + list.adjustedContentInset.bottom - list.bounds.height - 60 }
        try? await Task.sleep(for: .seconds(0.3))
        let after = await runner.watch(0.6, "after") { driver.press() }
        say("\(next.name) | open \(opened) | what comes after \(after) (end \(end()))")
        continue
      }
      let offset = driver.foot.offset
      let words = await runner.watch(0.4) { driver.extra += 1 }
      let closed = await runner.watch(0.6) { driver.press() }
      let back = end()
      let more = await runner.watch(0.5) { driver.extra += 1 }
      say("\(next.name) | open \(opened) (end \(before) then \(away), y \(Int(offset))) | words \(words) | close \(closed) (end \(back)) | words after \(more) (end \(end()))")
    }
    say("DONE"); exit(0)
  }
}

@main struct Holds: App { var body: some Scene { WindowGroup { Root() } } }
