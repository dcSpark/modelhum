#!/bin/sh
# Check the app's actual client lookup without launching its UI.
set -eu
cd "$(dirname "$0")/.."
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/home" "$work/custom home"
cat > "$work/main.swift" <<'SWIFT'
import Foundation
if ClientTool.find().command != Array(CommandLine.arguments.dropFirst()) {
  FileHandle.standardError.write(Data("The app selected the wrong client path.\n".utf8))
  exit(1)
}
SWIFT
swiftc app/Sources/Handoff/Client.swift app/Sources/Handoff/Logs.swift "$work/main.swift" -o "$work/check"
HOME="$work/home" HANDOFF_HOME="$work/custom home" HANDOFF_BIN="" "$work/check" "$work/custom home/bin/handoff"
HOME="$work/home" HANDOFF_HOME="$work/custom home" HANDOFF_BIN="$work/override" "$work/check" "$work/override"
