// Throwaway: how wide the marks of a chat's lines are, at every text size.
import SwiftUI
import UIKit

let marks = [
  "brain", "puzzlepiece.extension", "doc.text", "pencil", "trash", "arrow.right.doc.on.clipboard", "magnifyingglass", "terminal", "globe",
  "arrow.triangle.swap", "checkmark.shield", "xmark.shield", "shield", "questionmark.bubble", "chevron.up", "square.stack.3d.up",
  "arrow.uturn.forward", "text.alignleft",
]
let sizes: [(String, DynamicTypeSize)] = [
  ("xS", .xSmall), ("L", .large), ("xxxL", .xxxLarge), ("AX1", .accessibility1), ("AX2", .accessibility2), ("AX3", .accessibility3), ("AX5", .accessibility5),
]
func say(_ text: String) { FileHandle.standardOutput.write(Data((text + "\n").utf8)) }

@main struct Sizes: App {
  var body: some Scene {
    WindowGroup {
      Color.white.task {
        try? await Task.sleep(for: .seconds(1))
        for (name, size) in sizes {
          var widths: [(String, CGSize)] = []
          for mark in marks {
            let host = UIHostingController(rootView: Image(systemName: mark).font(.footnote).dynamicTypeSize(size))
            host.sizingOptions = .intrinsicContentSize
            widths.append((mark, host.sizeThatFits(in: CGSize(width: 1000, height: 1000))))
          }
          let metric = UIFontMetrics(forTextStyle: .footnote).scaledValue(for: 20, compatibleWith: UITraitCollection(preferredContentSizeCategory: UIContentSizeCategory(size)))
          say("SIZE \(name): 20 becomes \(String(format: "%.1f", metric)); " + widths.sorted { $0.1.width > $1.1.width }.map { "\($0.0) \(String(format: "%.1f", $0.1.width))x\(String(format: "%.1f", $0.1.height))" }.joined(separator: ", "))
        }
        say("DONE")
        exit(0)
      }
    }
  }
}
