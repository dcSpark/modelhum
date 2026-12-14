#!/bin/sh
#   sh app/build/dev-icons.sh
#
# Makes app/src-tauri/icons-dev from app/src-tauri/icons: each icon of Modelhum Dev is
# production's with a dark "Dev" badge at its lower right, and the tray icon has a "D" badge.
# Run it again after a change to production's icons, and commit what it changes.
#
# Headless Chrome draws the badge on each of production's sizes, so each keeps production's
# outline: macOS 26 puts an icon whose outline is not its rounded square in a grey tile.
# iconutil packs icon.icns, so this runs on a Mac. `tauri icon` makes icon.ico. Nothing opens a window.
set -eu
cd "$(dirname "$0")/../.."

chrome="${MODELHUM_CHROME:-}"
if [ -z "$chrome" ]; then
  for candidate in "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" google-chrome chromium chromium-browser; do
    if command -v "$candidate" > /dev/null 2>&1 || [ -x "$candidate" ]; then chrome="$candidate"; break; fi
  done
fi
if [ -z "$chrome" ]; then
  echo "dev-icons.sh: found no Chrome." >&2
  echo "Set MODELHUM_CHROME to the Chrome program, then run this again." >&2
  exit 1
fi
if ! command -v iconutil > /dev/null 2>&1; then
  echo "dev-icons.sh: found no iconutil, which packs icon.icns." >&2
  echo "Run this on a Mac." >&2
  exit 1
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
iconutil -c iconset -o "$work/production.iconset" app/src-tauri/icons/icon.icns
mkdir -p "$work/in" "$work/out/icon.iconset"
for file in 32x32.png 64x64.png 128x128.png 128x128@2x.png icon.png; do cp "app/src-tauri/icons/$file" "$work/in/$file"; done
for file in "$work/production.iconset"/*.png; do cp "$file" "$work/in/icon.iconset-$(basename "$file")"; done

{
  echo "const icons = {"
  for file in "$work/in"/*.png; do printf '"%s": "data:image/png;base64,%s",\n' "$(basename "$file")" "$(base64 < "$file" | tr -d '\n')"; done
  echo "};"
  printf 'const tray = "data:image/png;base64,%s";\n' "$(base64 < app/src-tauri/icons/tray.png | tr -d '\n')"
} > "$work/sources.js"
cat > "$work/draw.html" << EOF
<!doctype html><html><body><pre id=out></pre><script src="sources.js"></script><script>
const load = (src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = src; });
const round = (c, x, y, w, h, r) => { c.beginPath(); c.roundRect(x, y, w, h, r); };
const lines = [];
(async () => {
  for (const [name, src] of Object.entries(icons)) {
    const icon = await load(src);
    const size = icon.naturalWidth, k = size / 1024;
    const a = document.createElement("canvas"); a.width = a.height = size;
    const c = a.getContext("2d");
    c.drawImage(icon, 0, 0);
    c.globalCompositeOperation = "source-atop";
    const x = 470 * k, y = 650 * k, w = 400 * k, h = 190 * k;
    c.save(); c.shadowColor = "rgba(0,0,0,0.3)"; c.shadowBlur = 20 * k; c.shadowOffsetY = 6 * k;
    round(c, x, y, w, h, 40 * k); c.fillStyle = "#3c4043"; c.fill(); c.restore();
    c.fillStyle = "#ffffff"; c.font = "600 " + 150 * k + "px -apple-system, 'SF Pro Display', 'Helvetica Neue', Helvetica, Arial, sans-serif";
    c.textAlign = "center"; c.textBaseline = "middle"; c.fillText("Dev", x + w / 2, y + h / 2 + 5 * k);
    lines.push(name + " " + a.toDataURL("image/png"));
  }
  const t = document.createElement("canvas"); t.width = t.height = 64;
  const d = t.getContext("2d");
  d.drawImage(await load(tray), 0, 0, 64, 64);
  d.globalCompositeOperation = "destination-out"; round(d, 30, 38, 34, 26, 7); d.fill();
  d.globalCompositeOperation = "source-over"; d.fillStyle = "#000"; round(d, 33, 41, 31, 23, 5); d.fill();
  d.globalCompositeOperation = "destination-out"; d.font = "700 19px -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif";
  d.textAlign = "center"; d.textBaseline = "middle"; d.fillText("D", 48.5, 53);
  lines.push("tray.png " + t.toDataURL("image/png"));
  document.getElementById("out").textContent = lines.join("\n");
})();
</script></body></html>
EOF
"$chrome" --headless=new --disable-gpu --no-first-run --allow-file-access-from-files --user-data-dir="$work/profile" --virtual-time-budget=10000 --dump-dom "file://$work/draw.html" 2> /dev/null > "$work/drawn.html"
grep -oE '[A-Za-z0-9@._-]+\.png data:image/png;base64,[A-Za-z0-9+/=]+' "$work/drawn.html" | while read -r name data; do
  case "$name" in
    icon.iconset-*) out="$work/out/icon.iconset/${name#icon.iconset-}" ;;
    *) out="$work/out/$name" ;;
  esac
  printf '%s' "${data#data:image/png;base64,}" | base64 -d > "$out"
done
for file in 32x32.png 64x64.png 128x128.png 128x128@2x.png icon.png tray.png; do
  if [ ! -s "$work/out/$file" ]; then
    echo "dev-icons.sh: Chrome drew no $file." >&2
    exit 1
  fi
done
if [ "$(ls "$work/out/icon.iconset" | wc -l)" -ne "$(ls "$work/production.iconset" | wc -l)" ]; then
  echo "dev-icons.sh: Chrome drew only some sizes of icon.icns." >&2
  exit 1
fi

iconutil -c icns -o "$work/out/icon.icns" "$work/out/icon.iconset"
(cd app && npx tauri icon "$work/out/icon.iconset/icon_512x512@2x.png" -o "$work/sizes" > /dev/null 2>&1)
cp "$work/sizes/icon.ico" "$work/out/icon.ico"
mkdir -p app/src-tauri/icons-dev
for file in 32x32.png 64x64.png 128x128.png 128x128@2x.png icon.png tray.png icon.icns icon.ico; do
  cp "$work/out/$file" "app/src-tauri/icons-dev/$file"
done
echo "made the icons of Modelhum Dev in app/src-tauri/icons-dev"
