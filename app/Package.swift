// swift-tools-version: 6.2

import PackageDescription

let package = Package(
  name: "Handoff",
  platforms: [.macOS(.v14)],
  dependencies: [
    // 1.5.8 is the newest release that Xcode 26.0 compiles. Later ones need a newer Swift.
    .package(url: "https://github.com/clerk/clerk-ios", exact: "1.5.8"),
  ],
  targets: [
    .executableTarget(
      name: "Handoff",
      dependencies: [
        .product(name: "ClerkKit", package: "clerk-ios"),
      ],
      path: "Sources/Handoff",
      swiftSettings: [.swiftLanguageMode(.v5)]
    ),
  ]
)
