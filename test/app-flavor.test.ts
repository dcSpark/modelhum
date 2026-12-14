// The names that Tauri gives the app of each flavor: production's in app/src-tauri/tauri.conf.json,
// and another flavor's in tauri.<flavor>.conf.json, which build-app.sh merges over it. They must be
// the names that the client and the installer look for (client/src/flavor.ts).

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inflateSync } from "node:zlib";
import { test } from "node:test";
import { FLAVOR_NAMES, flavorNamed } from "../client/src/flavor.ts";
import { namedRelays, refusesSignIn } from "../app/src/model.ts";
import type { Launch } from "../app/src/backend.ts";

const TAURI = join(import.meta.dirname, "..", "app", "src-tauri");
const config = (file: string): Record<string, unknown> => JSON.parse(readFileSync(join(TAURI, file), "utf8"));

for (const name of FLAVOR_NAMES) {
  test(`the app of ${name} has the names that the client looks for`, () => {
    const flavor = flavorNamed(name);
    const built = name === "production" ? config("tauri.conf.json") : { ...config("tauri.conf.json"), ...config(`tauri.${name}.conf.json`) };
    assert.deepEqual(
      { productName: built.productName, mainBinaryName: built.mainBinaryName, identifier: built.identifier },
      { productName: flavor.app, mainBinaryName: flavor.appFile, identifier: flavor.identifier },
    );
    const icons = (built.bundle as { icon: string[] }).icon;
    assert.ok(icons.every((icon) => icon.startsWith(`${flavor.icons}/`)), `${name}'s icons are in ${flavor.icons}: ${icons.join(", ")}`);
    for (const file of [...icons, `${flavor.icons}/tray.png`, `${flavor.icons}/64x64.png`]) assert.ok(existsSync(join(TAURI, file)), `${file} is there`);
  });
}

test("another flavor's config changes only the app's names and icons", () => {
  for (const name of FLAVOR_NAMES.filter((name) => name !== "production")) {
    const own = config(`tauri.${name}.conf.json`);
    assert.deepEqual(Object.keys(own).sort(), ["$schema", "bundle", "identifier", "mainBinaryName", "productName"], name);
    assert.deepEqual(Object.keys(own.bundle as object), ["icon"], name);
  }
});

test("the app's relay choices: production has its default relay and a self-hosted one, and Modelhum Dev adds production's relay as the default one", () => {
  const production = flavorNamed("production");
  const dev = flavorNamed("dev");
  assert.deepEqual(namedRelays(production, production.relay), [{ label: "Default relay", pill: "Default", address: production.relay }]);
  assert.deepEqual(namedRelays(dev, dev.relay), [
    { label: "Dev relay", pill: "Dev", address: dev.relay },
    { label: "Default relay", pill: "Default", address: production.relay },
  ]);
  assert.deepEqual(namedRelays(dev, production.relay), [{ label: "Dev relay", pill: "Dev", address: production.relay }], "a build with production's relay built in names it once");
});

test("the app signs in only at the relays built into it: Modelhum Dev at its own and at production's, production at its own", () => {
  const production = flavorNamed("production");
  const dev = flavorNamed("dev");
  const SELF_HOSTED = "https://relay.example.com";
  const launch = (builtInRelay: string): Launch => ({ version: "dev", builtInRelay, platform: "macos", mode: "window", section: null, action: null, relay: null, personToken: null, canSendFeedback: false, canUsePasskeys: false });

  assert.equal(refusesSignIn(dev.relay, launch(dev.relay), dev), null);
  assert.equal(refusesSignIn(`${production.relay}/`, launch(dev.relay), dev), null, "Default relay, with a slash at its end");
  assert.equal(refusesSignIn(SELF_HOSTED, launch(dev.relay), dev), "This app signs people in only at relay-dev.modelhum.com and relay.modelhum.com. This Mac uses relay.example.com.");

  assert.equal(refusesSignIn(production.relay, launch(production.relay), production), null);
  assert.equal(refusesSignIn(dev.relay, launch(production.relay), production), "This app signs people in only at relay.modelhum.com. This Mac uses relay-dev.modelhum.com.");
  assert.equal(refusesSignIn(SELF_HOSTED, launch(production.relay), production), "This app signs people in only at relay.modelhum.com. This Mac uses relay.example.com.");

  assert.match(refusesSignIn(dev.relay, { ...launch(dev.relay), mode: "do" }, dev) ?? "", /--do/, "a run with --do still gets no sign-in");
});

/** The alpha of each pixel of an 8-bit RGBA PNG that is not interlaced, as tauri icon and Chrome write them. */
function alpha(file: string): Uint8Array {
  const png = readFileSync(file);
  let width = 0;
  let height = 0;
  const data: Buffer[] = [];
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at);
    const type = png.toString("ascii", at + 4, at + 8);
    const body = png.subarray(at + 8, at + 8 + length);
    if (type === "IHDR") {
      assert.deepEqual([body[8], body[9], body[12]], [8, 6, 0], `${file} is 8-bit RGBA, not interlaced`);
      [width, height] = [body.readUInt32BE(0), body.readUInt32BE(4)];
    }
    if (type === "IDAT") data.push(body);
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(data));
  const stride = width * 4;
  const pixels = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? pixels[y * stride + x - 4]! : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x]! : 0;
      const corner = x >= 4 && y > 0 ? pixels[(y - 1) * stride + x - 4]! : 0;
      const guess = left + up - corner;
      const nearest = Math.abs(guess - left) <= Math.abs(guess - up) && Math.abs(guess - left) <= Math.abs(guess - corner) ? left : Math.abs(guess - up) <= Math.abs(guess - corner) ? up : corner;
      const add = [0, left, up, (left + up) >> 1, nearest][filter]!;
      pixels[y * stride + x] = (raw[y * (stride + 1) + 1 + x]! + add) & 255;
    }
  }
  return Uint8Array.from({ length: width * height }, (_, i) => pixels[i * 4 + 3]!);
}

test("Modelhum Dev's icons have production's outline, or macOS 26 puts them in a grey tile", () => {
  const dev = flavorNamed("dev").icons;
  for (const file of ["32x32.png", "64x64.png", "128x128.png", "128x128@2x.png", "icon.png"]) {
    assert.deepEqual(alpha(join(TAURI, dev, file)), alpha(join(TAURI, "icons", file)), `${dev}/${file}: run sh app/build/dev-icons.sh`);
  }
});
