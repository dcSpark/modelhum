#!/bin/sh
#   sh app/build/dev-icons.sh
#
# Makes app/src-tauri/icons-dev from app/src-tauri/icons: each icon of Modelhum Dev is
# production's with a dark "Dev" badge at its lower right, and the tray icon has a "D" badge.
# Run it again after a change to production's icons, and commit what it changes.
#
# Headless Chrome draws the badges (MODELHUM_CHROME names Chrome, else the usual places), and
# `tauri icon` makes every size from the drawing. Neither opens a window.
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

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
icon=$(base64 < app/src-tauri/icons/icon.png | tr -d '\n')
tray=$(base64 < app/src-tauri/icons/tray.png | tr -d '\n')
cat > "$work/draw.html" << EOF
<!doctype html><html><body><pre id=out></pre><script>
const load = (src) => new Promise((ok) => { const i = new Image(); i.onload = () => ok(i); i.src = src; });
const round = (c, x, y, w, h, r) => { c.beginPath(); c.roundRect(x, y, w, h, r); };
(async () => {
  const icon = await load("data:image/png;base64,$icon");
  const tray = await load("data:image/png;base64,$tray");
  const a = document.createElement("canvas"); a.width = a.height = 1024;
  const c = a.getContext("2d");
  c.drawImage(icon, 0, 0, 1024, 1024);
  const x = 440, y = 610, w = 520, h = 250, r = 44;
  c.save(); c.shadowColor = "rgba(0,0,0,0.35)"; c.shadowBlur = 28; c.shadowOffsetY = 10;
  round(c, x, y, w, h, r); c.fillStyle = "#3c4043"; c.fill(); c.restore();
  c.fillStyle = "#ffffff"; c.font = "600 196px -apple-system, 'SF Pro Display', 'Helvetica Neue', Helvetica, Arial, sans-serif";
  c.textAlign = "center"; c.textBaseline = "middle"; c.fillText("Dev", x + w / 2, y + h / 2 + 6);
  const t = document.createElement("canvas"); t.width = t.height = 64;
  const d = t.getContext("2d");
  d.drawImage(tray, 0, 0, 64, 64);
  d.globalCompositeOperation = "destination-out"; round(d, 30, 38, 34, 26, 7); d.fill();
  d.globalCompositeOperation = "source-over"; d.fillStyle = "#000"; round(d, 33, 41, 31, 23, 5); d.fill();
  d.globalCompositeOperation = "destination-out"; d.font = "700 19px -apple-system, 'Helvetica Neue', Helvetica, Arial, sans-serif";
  d.textAlign = "center"; d.textBaseline = "middle"; d.fillText("D", 48.5, 53);
  document.getElementById("out").textContent = a.toDataURL("image/png") + "\n" + t.toDataURL("image/png");
})();
</script></body></html>
EOF
"$chrome" --headless=new --disable-gpu --no-first-run --user-data-dir="$work/profile" --virtual-time-budget=5000 --dump-dom "file://$work/draw.html" 2> /dev/null > "$work/drawn.html"
grep -o 'data:image/png;base64,[A-Za-z0-9+/=]*' "$work/drawn.html" | sed -n 1p | sed 's/^data:image\/png;base64,//' | base64 -d > "$work/icon.png"
grep -o 'data:image/png;base64,[A-Za-z0-9+/=]*' "$work/drawn.html" | sed -n 2p | sed 's/^data:image\/png;base64,//' | base64 -d > "$work/tray.png"
if [ ! -s "$work/icon.png" ] || [ ! -s "$work/tray.png" ]; then
  echo "dev-icons.sh: Chrome drew no icons." >&2
  exit 1
fi

(cd app && npx tauri icon "$work/icon.png" -o "$work/sizes" > /dev/null 2>&1)
mkdir -p app/src-tauri/icons-dev
for file in 32x32.png 64x64.png 128x128.png 128x128@2x.png icon.icns icon.ico icon.png; do
  cp "$work/sizes/$file" "app/src-tauri/icons-dev/$file"
done
cp "$work/tray.png" app/src-tauri/icons-dev/tray.png
echo "made the icons of Modelhum Dev in app/src-tauri/icons-dev"
