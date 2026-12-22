# The machine that builds the Modelhum app for Linux, and for Windows from Linux. CI builds the
# app in it on GitHub's hosted Linux runners: app/build/container.sh starts it. Every Linux and
# Windows build has the same system and tools, whatever the runner, and nothing that the build
# needs is installed on a self-hosted runner's machine.
#
# It is Ubuntu 22.04, so that the AppImage runs on Linux systems that are as old or newer. It has
# Tauri's libraries for Linux (https://tauri.app/start/prerequisites/), the keychain's, Node and
# Bun for the window, Rust for the program around it, and for Windows cargo-xwin with LLVM, which
# build a Windows program without Windows. Xvfb and D-Bus are there for the app's tests, which
# start the app on a display that nobody looks at.
FROM ubuntu:22.04

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    build-essential ca-certificates curl file git pkg-config patchelf unzip xz-utils zip \
    libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libdbus-1-dev libxdo-dev \
    clang-15 lld-15 llvm-15 \
    xvfb xauth dbus dbus-x11 \
  && rm -rf /var/lib/apt/lists/*

ENV RUSTUP_HOME=/opt/rustup CARGO_HOME=/opt/cargo
ENV PATH=/opt/node/bin:/opt/bun:/opt/cargo/bin:/usr/lib/llvm-15/bin:$PATH

# Each download is checked against the checksum that its maker publishes.
ARG NODE_VERSION=26.13.0
ARG NODE_SHA256_X64=d28a96af6c38596f6d9d97c0ee531c13d238d757742387d1928de822d959e997
ARG NODE_SHA256_ARM64=406fe3fbde1c054adff8b297c16fdb5af6659db327c1ac8acd46b56ef1af9a92
RUN case "$(uname -m)" in x86_64) arch=x64 sum=$NODE_SHA256_X64 ;; aarch64) arch=arm64 sum=$NODE_SHA256_ARM64 ;; esac \
  && curl -fsSL -o /tmp/node.tar.xz "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-$arch.tar.xz" \
  && echo "$sum  /tmp/node.tar.xz" | sha256sum --check --quiet \
  && mkdir -p /opt/node && tar -xJf /tmp/node.tar.xz -C /opt/node --strip-components=1 && rm /tmp/node.tar.xz

ARG BUN_VERSION=1.4.4
ARG BUN_SHA256_X64=bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c
ARG BUN_SHA256_ARM64=baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e
RUN case "$(uname -m)" in x86_64) arch=x64 sum=$BUN_SHA256_X64 ;; aarch64) arch=aarch64 sum=$BUN_SHA256_ARM64 ;; esac \
  && curl -fsSL -o /tmp/bun.zip "https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION/bun-linux-$arch.zip" \
  && echo "$sum  /tmp/bun.zip" | sha256sum --check --quiet \
  && mkdir -p /opt/bun && unzip -j -q /tmp/bun.zip -d /opt/bun && rm /tmp/bun.zip && bun --version

# The toolchain that the app is built with everywhere, and the Windows targets.
ARG RUST_VERSION=1.100.0
ARG CARGO_XWIN_VERSION=0.23.1
RUN curl --proto '=https' --tlsv1.2 -fsSL https://sh.rustup.rs | sh -s -- -y --no-modify-path --profile minimal --default-toolchain "$RUST_VERSION" \
    --target x86_64-pc-windows-msvc --target aarch64-pc-windows-msvc \
  && cargo install --locked cargo-xwin --version "$CARGO_XWIN_VERSION" \
  && rm -rf /opt/cargo/registry /opt/cargo/git \
  && chmod -R a+rwX /opt/rustup /opt/cargo

# A build's home, cargo's downloads, and what it built are in the volume that container.sh gives
# it, which Docker keeps from one build to the next. linuxdeploy, which makes the AppImage, is an
# AppImage itself, and runs here without FUSE.
ENV APPIMAGE_EXTRACT_AND_RUN=1
WORKDIR /work
