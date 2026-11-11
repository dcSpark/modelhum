// swift-tools-version: 6.2
// The Handoff app for macOS: a menu bar item and a window with conversations, connections,
// settings, and install prompts. People sign in with Clerk.
//
// Build it with lite/build-app.sh, which uses Xcode's build system so that the resources of
// Clerk's kit are compiled, and puts the result together as Handoff.app.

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
      // Only the part of Clerk's kit that signs people in. The sign-in screen is the app's own.
      dependencies: [
        .product(name: "ClerkKit", package: "clerk-ios"),
      ],
      path: "Sources/Handoff",
      swiftSettings: [.swiftLanguageMode(.v5)]
    ),
  ]
)
