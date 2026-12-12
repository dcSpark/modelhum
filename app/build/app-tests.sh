#!/bin/sh
# Runs the app's tests against the built Linux app, in the build container, on a display that
# nobody looks at. It is build.yml's step for Linux:
#
#   MODELHUM_APP=/work/dist/Modelhum sh app/build/container.sh --run sh app/build/app-tests.sh
#
# It starts the app once first, and stops at once when that start does not finish, so that a
# hang shows in the log in a minute and a half rather than as tests that never end.
set -eu
app="${MODELHUM_APP:?MODELHUM_APP names the built app}"

# Xvfb has no GPU, so WebKitGTK draws in software. Its sandbox for web pages needs namespaces that
# a container does not give, and without them the page never loads. This container only runs tests.
export WEBKIT_DISABLE_DMABUF_RENDERER=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 WEBKIT_DISABLE_SANDBOX_THIS_IS_DANGEROUS=1

# A display and a session bus of their own, for this script again. Xvfb resets when its last
# client leaves, and the reset closes each connection that is not set up yet. Each start of the
# app is the last client when it ends, so the next start can lose its connection that way and
# stop with "Failed to initialize GTK". -noreset keeps the display from one start to the next.
# The screen is the one that xvfb-run gives when it gets no --server-args.
if [ -z "${DISPLAY:-}" ]; then exec xvfb-run -a --server-args="-screen 0 1280x1024x24 -noreset" dbus-run-session -- sh "$0" "$@"; fi

# One start, with a home of its own, no client, and a relay that refuses at once, so that it asks
# nothing of any real relay. It prints what it knows as JSON when its window code has run.
home=$(mktemp -d)
echo "One start of the app, to see that it finishes:"
said=$(MODELHUM_HOME="$home" HOME="$home" MODELHUM_RELAY=http://127.0.0.1:9 timeout -s KILL 90 "$app" --do show 2>&1) || true
echo "$said" | tail -n 20
case "$said" in
  *'"section"'*) echo "It finished." ;;
  *) echo "::error::The app did not finish one start within 90 seconds, so its tests would not either."; exit 1 ;;
esac
rm -rf "$home"

exec node --test --test-reporter=spec test/app.test.ts
