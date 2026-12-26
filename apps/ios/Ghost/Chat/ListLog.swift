import SwiftUI
import UIKit

/// Throwaway: what the list does, into a file the Mac can read.
enum ListLog {
    private static var watch: Watch?
    static let way = ProcessInfo.processInfo.environment["WAY"] ?? "none"
    static var cut = Date.distantPast
    static func say(_ text: String) {
        if watch == nil { watch = Watch(); say("WAY \(way)") }
        let line = String(format: "%.3f ", CACurrentMediaTime()) + text + "\n"
        let path = "/tmp/ghost-list.log"
        if let file = FileHandle(forWritingAtPath: path) { file.seekToEndOfFile(); file.write(Data(line.utf8)); try? file.close() }
        else { FileManager.default.createFile(atPath: path, contents: Data(line.utf8)) }
    }
    private final class Watch: NSObject {
        var last: [ObjectIdentifier: String] = [:]
        var link: CADisplayLink?
        override init() { super.init(); link = CADisplayLink(target: self, selector: #selector(tick)); link?.add(to: .main, forMode: .common) }
        @objc func tick() {
            for scene in UIApplication.shared.connectedScenes { for window in (scene as? UIWindowScene)?.windows ?? [] { look(window) } }
        }
        func look(_ view: UIView) {
            if let list = view as? UIScrollView, !(view is UICollectionView), !(view is UITextView), list.bounds.height > 300 {
                let now = "offset \(list.contentOffset.y) size \(list.contentSize.height) insets \(list.adjustedContentInset.top)/\(list.adjustedContentInset.bottom) frame \(list.frame.height)"
                if last[ObjectIdentifier(list)] != now { last[ObjectIdentifier(list)] = now; ListLog.say("    \(now)") }
            }
            for one in view.subviews { look(one) }
        }
    }
}
