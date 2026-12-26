// Throwaway: the app's own PasteControl (cut out of WelcomeView.swift) in cold launches.
import SwiftUI
import UIKit
import UniformTypeIdentifiers

let started = CACurrentMediaTime()
func say(_ text: String) { FileHandle.standardOutput.write(Data((String(format: "%5.0f ms  ", (CACurrentMediaTime() - started) * 1000) + text + "\n").utf8)) }
func find(_ view: UIView?) -> UIPasteControl? {
  guard let view else { return nil }
  if let one = view as? UIPasteControl { return one }
  for child in view.subviews { if let one = find(child) { return one } }
  return nil
}
func seen() -> UIPasteControl? {
  for scene in UIApplication.shared.connectedScenes { for window in (scene as? UIWindowScene)?.windows ?? [] { if let one = find(window) { return one } } }
  return nil
}
struct Root: View {
  @State private var arrived = false
  var body: some View {
    GeometryReader { space in
      ScrollView {
        VStack(spacing: 0) {
          Spacer(minLength: 24)
          Text("Ghost on\nyour iPhone").font(.title)
          Spacer(minLength: 32)
          VStack(spacing: 12) {
            Button("Scan pairing code") {}
            HStack(spacing: 10) {
              Text("Copied the link instead?").font(.footnote)
              PasteControl(foreground: UIColor(red: 0.04, green: 0.05, blue: 0.07, alpha: 1), background: UIColor(red: 0.94, green: 0.96, blue: 0.99, alpha: 1)) { say("pasted \($0)") }.fixedSize()
            }
          }
          .fixedSize(horizontal: false, vertical: true)
          .opacity(arrived ? 1 : 0).offset(y: arrived ? 0 : 14).animation(.smooth(duration: 0.6).delay(0.7), value: arrived)
        }
        .frame(maxWidth: .infinity).frame(minHeight: space.size.height)
      }
    }
    .onAppear { arrived = true }
    .task {
      var told = ""
      let stays = Double(ProcessInfo.processInfo.environment["STAYS"] ?? "2.5") ?? 2.5
      for _ in 0..<Int(stays * 60) {
        if let control = seen(), let holder = control.superview {
          let now = "control \(control.frame.size) of \(control.intrinsicContentSize) in \(holder.frame.size) that says \(holder.intrinsicContentSize)"
          if now != told { told = now; say(now) }
        }
        try? await Task.sleep(for: .milliseconds(16))
      }
      say("END \(told) enabled \(seen()?.isEnabled ?? false)")
      exit(0)
    }
  }
}
@main struct Pastes: App { var body: some Scene { WindowGroup { Root() } } }
