// Draws an app's icon as the system shows it: draw <app> <out folder> <name>
import AppKit
let args = CommandLine.arguments
let image = NSWorkspace.shared.icon(forFile: args[1])
for look in [NSAppearance.Name.aqua, .darkAqua] {
  let appearance = NSAppearance(named: look)!
  for size in [16, 32, 48, 64, 128, 256, 512, 1024] {
    let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: size, pixelsHigh: size, bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false, colorSpaceName: .calibratedRGB, bytesPerRow: 0, bitsPerPixel: 0)!.retagging(with: .sRGB)!
    rep.size = NSSize(width: size, height: size)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
    appearance.performAsCurrentDrawingAppearance {
      image.draw(in: NSRect(x: 0, y: 0, width: size, height: size), from: .zero, operation: .copy, fraction: 1)
    }
    NSGraphicsContext.restoreGraphicsState()
    let file = "\(args[2])/\(args[3])-\(look == .aqua ? "light" : "dark")-\(size).png"
    try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: file))
  }
}
