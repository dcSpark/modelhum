// Draws the Handoff app's icon and writes it as an .icns file, which lite/build-app.sh puts
// into the app. Run it again only when the drawing below changes:
//
//   swift lite/app/scripts/make-icon.swift lite/app/Handoff.icns [preview.png]
//
// The icon is a rounded tile in the app's brand colour with two arrows that pass each other,
// the same idea as the app's item in the menu bar. The arrows are drawn here, line by line,
// and are not taken from a symbol font.

import AppKit

/// One size of the icon. Everything is laid out on a 1024-point canvas and scaled.
func picture(_ pixels: Int) -> NSBitmapImageRep {
  let image = NSBitmapImageRep(
    bitmapDataPlanes: nil, pixelsWide: pixels, pixelsHigh: pixels, bitsPerSample: 8, samplesPerPixel: 4,
    hasAlpha: true, isPlanar: false, colorSpaceName: .deviceRGB, bytesPerRow: 0, bitsPerPixel: 0
  )!
  image.size = NSSize(width: pixels, height: pixels)
  NSGraphicsContext.saveGraphicsState()
  defer { NSGraphicsContext.restoreGraphicsState() }
  NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: image)
  let context = NSGraphicsContext.current!.cgContext
  context.scaleBy(x: CGFloat(pixels) / 1024, y: CGFloat(pixels) / 1024)

  // The tile: the size and corner that macOS icons use, with room around it for its shadow.
  let tile = CGPath(roundedRect: CGRect(x: 100, y: 100, width: 824, height: 824), cornerWidth: 186, cornerHeight: 186, transform: nil)
  context.saveGState()
  context.setShadow(offset: CGSize(width: 0, height: -12), blur: 28, color: CGColor(gray: 0, alpha: 0.28))
  context.addPath(tile)
  context.setFillColor(CGColor(red: 0.86, green: 0.25, blue: 0.25, alpha: 1))
  context.fillPath()
  context.restoreGState()

  // The brand colour, a little lighter at the top than at the bottom.
  context.saveGState()
  context.addPath(tile)
  context.clip()
  let colours = [CGColor(red: 0.96, green: 0.38, blue: 0.37, alpha: 1), CGColor(red: 0.85, green: 0.24, blue: 0.25, alpha: 1)] as CFArray
  let gradient = CGGradient(colorsSpace: CGColorSpaceCreateDeviceRGB(), colors: colours, locations: [0, 1])!
  context.drawLinearGradient(gradient, start: CGPoint(x: 0, y: 924), end: CGPoint(x: 0, y: 100), options: [])
  context.restoreGState()

  // Two arrows: the upper one points right, the lower one left.
  context.setStrokeColor(CGColor(gray: 1, alpha: 1))
  context.setLineWidth(58)
  context.setLineCap(.round)
  context.setLineJoin(.round)
  let left: CGFloat = 318, right: CGFloat = 706, head: CGFloat = 92
  let upper: CGFloat = 610, lower: CGFloat = 414
  context.move(to: CGPoint(x: left, y: upper))
  context.addLine(to: CGPoint(x: right, y: upper))
  context.move(to: CGPoint(x: right - head, y: upper + head))
  context.addLine(to: CGPoint(x: right, y: upper))
  context.addLine(to: CGPoint(x: right - head, y: upper - head))
  context.move(to: CGPoint(x: right, y: lower))
  context.addLine(to: CGPoint(x: left, y: lower))
  context.move(to: CGPoint(x: left + head, y: lower + head))
  context.addLine(to: CGPoint(x: left, y: lower))
  context.addLine(to: CGPoint(x: left + head, y: lower - head))
  context.strokePath()
  return image
}

func save(_ pixels: Int, to file: URL) throws {
  guard let data = picture(pixels).representation(using: .png, properties: [:]) else { throw CocoaError(.fileWriteUnknown) }
  try data.write(to: file)
}

let arguments = CommandLine.arguments
guard arguments.count >= 2 else {
  FileHandle.standardError.write(Data("usage: swift make-icon.swift <out.icns> [preview.png]\n".utf8))
  exit(1)
}
let set = FileManager.default.temporaryDirectory.appendingPathComponent("Handoff-\(ProcessInfo.processInfo.processIdentifier).iconset")
try FileManager.default.createDirectory(at: set, withIntermediateDirectories: true)
defer { try? FileManager.default.removeItem(at: set) }
// The sizes an .icns file holds, each also at twice the pixels.
for points in [16, 32, 128, 256, 512] {
  try save(points, to: set.appendingPathComponent("icon_\(points)x\(points).png"))
  try save(points * 2, to: set.appendingPathComponent("icon_\(points)x\(points)@2x.png"))
}
let pack = Process()
pack.executableURL = URL(fileURLWithPath: "/usr/bin/iconutil")
pack.arguments = ["-c", "icns", set.path, "-o", arguments[1]]
try pack.run()
pack.waitUntilExit()
guard pack.terminationStatus == 0 else { exit(pack.terminationStatus) }
if arguments.count >= 3 { try save(512, to: URL(fileURLWithPath: arguments[2])) }
print("wrote \(arguments[1])")
