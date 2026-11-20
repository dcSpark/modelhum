// The look of the app: the design system's palette, corner radius and type, in a dark theme
// first and a light one for people who use light mode.

import AppKit
import SwiftUI

extension NSColor {
  /// A colour from the hue, saturation and lightness the design system's stylesheet gives.
  convenience init(h: CGFloat, s: CGFloat, l: CGFloat) {
    let saturation = s / 100
    let lightness = l / 100
    let value = lightness + saturation * min(lightness, 1 - lightness)
    let hsbSaturation = value == 0 ? 0 : 2 * (1 - lightness / value)
    self.init(hue: h / 360, saturation: hsbSaturation, brightness: value, alpha: 1)
  }
}

private func dynamic(dark: (CGFloat, CGFloat, CGFloat), light: (CGFloat, CGFloat, CGFloat)) -> Color {
  Color(nsColor: NSColor(name: nil) { appearance in
    let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
    let (h, s, l) = isDark ? dark : light
    return NSColor(h: h, s: s, l: l)
  })
}

enum Theme {
  static let background = dynamic(dark: (0, 0, 12), light: (0, 45, 99))
  static let raised = dynamic(dark: (0, 1, 15), light: (0, 0, 100))
  static let sunken = dynamic(dark: (0, 2, 8), light: (0, 0, 97))
  static let input = dynamic(dark: (0, 2, 13), light: (0, 0, 94))
  static let sidebar = dynamic(dark: (0, 1, 15), light: (0, 0, 98))
  static let text = dynamic(dark: (0, 11, 96), light: (0, 0, 9))
  static let textSecondary = dynamic(dark: (0, 3, 69), light: (0, 0, 25))
  static let textTertiary = dynamic(dark: (0, 2, 57), light: (0, 0, 40))
  static let border = dynamic(dark: (0, 2, 23), light: (0, 0, 82))
  static let divider = dynamic(dark: (0, 1, 18), light: (0, 0, 90))
  static let brand = dynamic(dark: (0, 82.29, 62.35), light: (0, 82.29, 62.35))
  static let brandHover = dynamic(dark: (0, 49.61, 49.8), light: (0, 49.61, 49.8))
  static let brandText = dynamic(dark: (0, 80, 96.08), light: (0, 80, 96.08))
  static let accent = dynamic(dark: (187, 100, 47), light: (187, 100, 38))
  static let success = dynamic(dark: (151, 94, 44), light: (151, 95, 36))
  static let warning = dynamic(dark: (33, 52, 47), light: (33, 53, 36))
  static let danger = dynamic(dark: (0, 72, 51), light: (0, 72, 51))

  static let radius: CGFloat = 8

  // The design system sets headings in Clash Display and text in Inter. Neither comes with
  // macOS and the app does not carry them yet, so both use the system's face for now.
  static func display(_ size: CGFloat) -> Font { .system(size: size, weight: .semibold) }
  static func body(_ size: CGFloat = 13, _ weight: Font.Weight = .regular) -> Font { .system(size: size, weight: weight) }
  static func mono(_ size: CGFloat = 12) -> Font { .system(size: size, design: .monospaced) }
}

/// One of the design system's icons, tinted with the current foreground colour.
struct Icon: View {
  let svg: String
  var size: CGFloat = 16

  private static var cache: [String: NSImage] = [:]

  private var image: NSImage? {
    if let cached = Icon.cache[svg] { return cached }
    guard let image = NSImage(data: Data(svg.utf8)) else { return nil }
    image.isTemplate = true
    Icon.cache[svg] = image
    return image
  }

  var body: some View {
    if let image {
      Image(nsImage: image).resizable().renderingMode(.template).aspectRatio(contentMode: .fit).frame(width: size, height: size)
    }
  }
}

/// A raised panel with the design system's border and corner radius.
struct Card<Content: View>: View {
  var padding: CGFloat = 16
  var spacing: CGFloat = 10
  @ViewBuilder var content: Content

  var body: some View {
    VStack(alignment: .leading, spacing: spacing) { content }
      .padding(padding)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Theme.raised)
      .clipShape(RoundedRectangle(cornerRadius: Theme.radius * 1.5))
      .overlay(RoundedRectangle(cornerRadius: Theme.radius * 1.5).stroke(Theme.divider))
  }
}

// Both kinds of button are dimmed while they are disabled, which a style of its own does not do.

struct PrimaryButton: ButtonStyle {
  var danger = false
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(Theme.body(13, .medium))
      .padding(.horizontal, 14).padding(.vertical, 7)
      .foregroundStyle(Theme.brandText)
      .background(configuration.isPressed ? Theme.brandHover : (danger ? Theme.danger : Theme.brand))
      .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
      .opacity(isEnabled ? 1 : 0.45)
  }
}

struct QuietButton: ButtonStyle {
  @Environment(\.isEnabled) private var isEnabled

  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(Theme.body(13, .medium))
      .padding(.horizontal, 12).padding(.vertical, 6)
      .foregroundStyle(Theme.text)
      .background(configuration.isPressed ? Theme.input : Theme.raised)
      .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
      .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.border))
      .opacity(isEnabled ? 1 : 0.45)
  }
}

/// A small rounded label, such as "delivered" or "signed in".
struct Pill: View {
  let text: String
  var color: Color = Theme.textTertiary
  var body: some View {
    Text(verbatim: text)
      .font(Theme.body(11, .medium))
      .padding(.horizontal, 7).padding(.vertical, 2)
      .foregroundStyle(color)
      .overlay(Capsule().stroke(color.opacity(0.5)))
  }
}

/// Text in a sunken box with a copy button: an install prompt, a command, an address.
struct CopyBox: View {
  let text: String
  var mono = true
  /// Keeps the text on one line, cut in the middle, for a command that is copied rather than read.
  var oneLine = false
  @State private var copied = false

  var body: some View {
    HStack(alignment: oneLine ? .center : .top, spacing: 10) {
      Text(verbatim: text)
        .font(mono ? Theme.mono() : Theme.body())
        .foregroundStyle(Theme.text)
        .lineLimit(oneLine ? 1 : nil)
        .truncationMode(.middle)
        // A sheet takes the least height its content allows, which would cut the text to one line.
        .fixedSize(horizontal: false, vertical: !oneLine)
        .textSelection(.enabled)
        .frame(maxWidth: .infinity, alignment: .leading)
      Button {
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        copied = true
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.6) { copied = false }
      } label: {
        HStack(spacing: 4) {
          Icon(svg: copied ? IconSVG.check : IconSVG.copy, size: 13)
          Text(copied ? "Copied" : "Copy").font(Theme.body(11, .medium))
        }
        .foregroundStyle(copied ? Theme.success : Theme.textTertiary)
      }
      .buttonStyle(.plain)
      .help("Copy")
    }
    .padding(12)
    .background(Theme.sunken)
    .clipShape(RoundedRectangle(cornerRadius: Theme.radius))
    .overlay(RoundedRectangle(cornerRadius: Theme.radius).stroke(Theme.divider))
  }
}
