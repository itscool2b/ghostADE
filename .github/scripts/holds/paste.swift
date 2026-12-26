// Throwaway: when the system's paste control gets its size, and whether SwiftUI hears of it.
import SwiftUI
import UIKit
import UniformTypeIdentifiers

let way = ProcessInfo.processInfo.environment["WAY"] ?? "old"
let started = CACurrentMediaTime()
func say(_ text: String) { FileHandle.standardOutput.write(Data((String(format: "%5.0f ms  ", (CACurrentMediaTime() - started) * 1000) + text + "\n").utf8)) }

final class Holder: UIView {
  static weak var last: Holder?
  let control: UIPasteControl
  var asks = 0
  init(control: UIPasteControl) {
    self.control = control
    super.init(frame: .zero)
    control.target = self
    control.translatesAutoresizingMaskIntoConstraints = false
    addSubview(control)
    NSLayoutConstraint.activate([
      control.leadingAnchor.constraint(equalTo: leadingAnchor), control.trailingAnchor.constraint(equalTo: trailingAnchor),
      control.topAnchor.constraint(equalTo: topAnchor), control.bottomAnchor.constraint(equalTo: bottomAnchor),
    ])
    Holder.last = self
  }
  required init?(coder: NSCoder) { fatalError() }
  override var pasteConfiguration: UIPasteConfiguration? { get { UIPasteConfiguration(acceptableTypeIdentifiers: [UTType.plainText.identifier, UTType.url.identifier]) } set {} }
  override func paste(itemProviders: [NSItemProvider]) { say("pasted \(itemProviders.count)") }
  private var known = CGSize.zero
  override var intrinsicContentSize: CGSize {
    guard way != "old" else { return super.intrinsicContentSize }
    let size = control.intrinsicContentSize
    if size.width > 0, size.height > 0 { return size }
    let body = UIFontMetrics(forTextStyle: .body)
    return CGSize(width: body.scaledValue(for: 88), height: max(44, body.scaledValue(for: 34)))
  }
  override func layoutSubviews() {
    super.layoutSubviews()
    let size = control.intrinsicContentSize
    say("layout: holder \(bounds.size) control \(control.frame.size) intrinsic \(size)")
    if way != "old", size != known { known = size; invalidateIntrinsicContentSize() }
  }
}
struct Paste: UIViewRepresentable {
  func makeUIView(context: Context) -> Holder {
    let configuration = UIPasteControl.Configuration()
    configuration.displayMode = .iconAndLabel
    configuration.cornerStyle = .capsule
    configuration.baseForegroundColor = UIColor(red: 0.04, green: 0.05, blue: 0.07, alpha: 1)
    configuration.baseBackgroundColor = UIColor(red: 0.94, green: 0.96, blue: 0.99, alpha: 1)
    let holder = Holder(control: UIPasteControl(configuration: configuration))
    say("made: intrinsic \(holder.control.intrinsicContentSize)")
    return holder
  }
  func updateUIView(_ holder: Holder, context: Context) {}
  func sizeThatFits(_ proposal: ProposedViewSize, uiView: Holder, context: Context) -> CGSize? {
    let size = uiView.control.intrinsicContentSize
    uiView.asks += 1
    say("asked: intrinsic \(size)")
    if way != "old" { return uiView.intrinsicContentSize }
    return size.width > 0 && size.height > 0 ? size : nil
  }
}
struct Root: View {
  @State private var arrived = false
  @State private var last = CGSize.zero
  var body: some View {
    GeometryReader { space in
      ScrollView {
        VStack(spacing: 0) {
          Spacer(minLength: 24)
          Text("Ghost on\nyour iPhone").font(.title)
          Spacer(minLength: 32)
          VStack(spacing: 12) {
            Button("Scan pairing code") {}
            HStack(spacing: 10) { Text("Copied the link instead?").font(.footnote); Paste().fixedSize() }.padding(.vertical, 4)
          }
          .fixedSize(horizontal: false, vertical: true)
          .opacity(arrived ? 1 : 0).offset(y: arrived ? 0 : 14).animation(.smooth(duration: 0.6).delay(0.7), value: arrived)
        }
        .frame(maxWidth: .infinity).frame(minHeight: space.size.height)
      }
    }
    .onAppear { arrived = true }
    .task {
      var size = CGSize(width: -1, height: -1)
      for _ in 0..<Int((Double(ProcessInfo.processInfo.environment["STAYS"] ?? "2.5") ?? 2.5) * 60) {
        if let holder = Holder.last, holder.control.intrinsicContentSize != size { size = holder.control.intrinsicContentSize; say("intrinsic is \(size)") }
        try? await Task.sleep(for: .milliseconds(16))
      }
      if let holder = Holder.last { say("END \(way): holder \(holder.frame.size) control \(holder.control.frame.size) intrinsic \(holder.control.intrinsicContentSize) asked \(holder.asks) times, enabled \(holder.control.isEnabled)") }
      exit(0)
    }
  }
}
@main struct Pastes: App { var body: some Scene { WindowGroup { Root() } } }
