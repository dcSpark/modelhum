#!/bin/sh
# Gives Sentry what it needs to show the functions, files and lines of an event's frames.
#
#   sh .github/scripts/sentry-upload.sh sourcemaps <project> <release> <folder>
#   sh .github/scripts/sentry-upload.sh debug-files <project> <folder>
#   sh .github/scripts/sentry-upload.sh check <program> <folder>
#
#   SENTRY_AUTH_TOKEN  an organization auth token of the Sentry organization shinkai:
#                      https://docs.sentry.io/account/auth-tokens/
#
# sourcemaps makes the release and sends the scripts in folder with their source maps for it.
# Sentry finds the map of a frame by the event's release and the frame's path, which it compares
# with ~/<file>: https://docs.sentry.io/platforms/javascript/sourcemaps/troubleshooting_js/legacy-uploading-methods/
#
# debug-files sends each debug file in folder. Sentry finds the file of a frame by the debug
# identifier of the program that the event names.
#
# check makes sure that folder has a debug file with the debug identifier of program, and that
# Sentry can use it. It sends nothing and needs no token.
#
# Without SENTRY_AUTH_TOKEN, sourcemaps and debug-files send nothing and say so. They run
# sentry-cli from npm, without install scripts: its binary comes in a package of its own.
set -eu

usage() {
  echo "usage: sh .github/scripts/sentry-upload.sh sourcemaps <project> <release> <folder> | debug-files <project> <folder> | check <program> <folder>" >&2
  exit 1
}

sentry_cli() {
  SENTRY_DISABLE_UPDATE_CHECK=true npm_config_ignore_scripts=true npx --yes @sentry/cli@3.8.2 "$@"
}

# One value of the JSON that sentry-cli prints with --json, one key a line.
json_value() {
  sed -n "s/^ *\"$1\": \"\\([^\"]*\\)\".*/\\1/p" | head -n 1
}

not_sent() {
  echo "::notice::This job did not send $1 to Sentry. To send them, add the repository secret SENTRY_AUTH_TOKEN."
  exit 0
}

case "${1:-}" in
  sourcemaps)
    [ $# -eq 4 ] || usage
    [ -n "${SENTRY_AUTH_TOKEN:-}" ] || not_sent "the source maps in $4"
    sentry_cli releases new --org shinkai --project "$2" "$3"
    sentry_cli sourcemaps upload --org shinkai --project "$2" --release "$3" "$4"
    ;;
  debug-files)
    [ $# -eq 3 ] || usage
    [ -n "${SENTRY_AUTH_TOKEN:-}" ] || not_sent "the debug files in $3"
    sentry_cli debug-files upload --org shinkai --project "$2" "$3"
    ;;
  check)
    [ $# -eq 3 ] || usage
    id=$(sentry_cli debug-files check --json "$2" | json_value debug_id)
    file=$(sentry_cli debug-files find --no-well-known --no-cwd --json --path "$3" "$id" | json_value path)
    if [ -z "$file" ]; then
      printf 'No debug file in %s has the debug identifier of %s, which is %s.\n\nSentry cannot name the functions of its frames.\n' "$3" "$2" "${id:-not known}" >&2
      exit 1
    fi
    checked=$(sentry_cli debug-files check --json "$file")
    printf '%s\n' "$checked"
    case "$checked" in
      *'"is_usable": true'*) ;;
      *) printf 'Sentry cannot use %s.\n' "$file" >&2; exit 1 ;;
    esac
    case "$(printf '%s\n' "$checked" | json_value features)" in
      *debug*) ;;
      *) printf '%s has no debug information.\n\nSentry cannot name the files and lines of the frames of %s.\n' "$file" "$2" >&2; exit 1 ;;
    esac
    ;;
  *) usage ;;
esac
