#!/bin/sh
#   sh .github/scripts/relay-tests.sh
#
# Runs the relay's tests: in Node; what a Worker with the relay's Sentry options sends for each
# kind of fault; and the client's tests against the relay on the local Workers runtime, which
# wrangler dev starts. Relay runs it for a change, and Relay deploy before it deploys a relay.
# It needs the npm packages installed, RUNNER_TEMP, and WRANGLER_VERSION.
set -eu
: "${RUNNER_TEMP:?set RUNNER_TEMP}" "${WRANGLER_VERSION:?set WRANGLER_VERSION}"

node --test --test-reporter=spec test/relay.test.ts test/grok-relay.test.ts test/mcp-web.test.ts test/site.test.ts test/downloads.test.ts test/relay-imports.test.ts test/relay-internal-errors.test.ts

MODELHUM_TEST_WRANGLER=1 node --test --test-reporter=spec test/sentry-worker.test.ts

rm -f "$RUNNER_TEMP/ingest-port"
node test/ingest.ts --port-file "$RUNNER_TEMP/ingest-port" --out "$RUNNER_TEMP/envelopes.jsonl" > "$RUNNER_TEMP/ingest.log" 2>&1 &
for _ in $(seq 30); do if [ -s "$RUNNER_TEMP/ingest-port" ]; then break; fi; sleep 1; done
ingest=$(cat "$RUNNER_TEMP/ingest-port")
port=$(node -e 'const s = require("node:net").createServer().listen(0, "127.0.0.1", () => { console.log(s.address().port); s.close(); })')
printf 'v9.9.9\n' > "$RUNNER_TEMP/latest"
printf 'checksums of v9.9.9\n' > "$RUNNER_TEMP/checksums.txt"
(cd relay && npx --yes "wrangler@$WRANGLER_VERSION" r2 object put modelhum-downloads/latest --file "$RUNNER_TEMP/latest" --local)
(cd relay && npx --yes "wrangler@$WRANGLER_VERSION" r2 object put modelhum-downloads/v9.9.9/checksums.txt --file "$RUNNER_TEMP/checksums.txt" --local)
(cd relay && npx --yes "wrangler@$WRANGLER_VERSION" dev --port "$port" --ip 127.0.0.1 --show-interactive-dev-session=false --test-scheduled --var "MODELHUM_SENTRY_DSN:http://public@127.0.0.1:$ingest/1" --var MODELHUM_SENTRY_TRACES:1 --var MODELHUM_SITE_URL:https://site.example > "$RUNNER_TEMP/wrangler.log" 2>&1 &)
if ! curl --fail --silent --retry 90 --retry-delay 1 --retry-connrefused "http://127.0.0.1:$port/healthz"; then
  cat "$RUNNER_TEMP/wrangler.log"
  exit 1
fi
test "$(curl --silent --output /dev/null --write-out '%{http_code} %{redirect_url}' --header 'accept: text/html' "http://127.0.0.1:$port/")" = "302 https://site.example/"
test "$(curl --silent --output /dev/null --write-out '%{http_code}' "http://127.0.0.1:$port/")" = 200
curl --fail --silent "http://127.0.0.1:$port/cdn-cgi/local/scheduled?format=json" | grep -Eq '"outcome":[[:space:]]*"ok"'
test "$(curl --fail --silent "http://127.0.0.1:$port/download/latest")" = v9.9.9
test "$(curl --fail --silent "http://127.0.0.1:$port/download/latest/checksums.txt")" = "checksums of v9.9.9"
test "$(curl --silent --output /dev/null --write-out '%{http_code}' "http://127.0.0.1:$port/download/v9.9.9/missing")" = 404
curl --fail --silent "http://127.0.0.1:$port/install.sh" | grep --quiet --fixed-strings "MODELHUM_DOWNLOADS:-https://site.example/download}"
curl --fail --silent "http://127.0.0.1:$port/install.ps1" | grep --quiet --fixed-strings "else { \"https://site.example/download\" }"
MODELHUM_TEST_RELAY="http://127.0.0.1:$port" node --test --test-reporter=spec test/client.test.ts test/notices.test.ts test/files.test.ts
node test/relay-sentry-check.ts "$RUNNER_TEMP/envelopes.jsonl"
