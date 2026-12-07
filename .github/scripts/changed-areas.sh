#!/bin/sh
# Says which of CI's jobs a change needs, from the names of the files it touches.
#
#   git diff --name-only <before> <after> | sh .github/scripts/changed-areas.sh
#
# It reads one file name a line, and prints four lines for $GITHUB_OUTPUT, each true or false:
#
#   code     the typecheck, the tests, and the client binary
#   models   every history of each model, and its random histories
#   replay   the models' histories against the code
#   app      the Modelhum app, built for each system
#
# A file that no rule below knows needs every job. So a new folder is checked in full until
# someone says here what it belongs to. With "all" as its argument, it reads nothing and says
# that everything is needed.
set -eu

code=false models=false app=false all=false
if [ "${1:-}" = all ]; then
  all=true
else
  while IFS= read -r file; do
    case "$file" in
      "") ;;
      # The skills are files that the installer's check copies and compares.
      skill/*) code=true ;;
      # What no job of CI reads: documents, the code from before, and the workflows that are
      # not CI.
      *.md | deprecated/* | .claude/* | .gitignore | spec/flows/*) ;;
      .github/workflows/relay.yml | .github/workflows/relay-deploy.yml | .github/scripts/relay-tests.sh) ;;
      .github/workflows/release.yml | .github/workflows/downloads.yml | .github/workflows/promote.yml) ;;
      # The models. Their histories also run against the code.
      spec/*.qnt) models=true ;;
      # The app's window and its model, which the tests run in Node, and what they are built with.
      app/src/* | app/index.html | app/package.json | app/package-lock.json | app/tsconfig.json) code=true app=true ;;
      # The rest of the app, and what builds and signs it.
      app/* | build-app.sh | notarize.sh | .github/scripts/import-apple-certificate.sh | .github/scripts/sign-windows.sh | .github/actions/rust/* | .github/workflows/build.yml) app=true ;;
      # The client, the relay, their tests, what installs and builds the client, and the names of
      # each flavor.
      client/* | relay/* | test/* | install.sh | install.ps1 | build-client.sh | flavors.json) code=true ;;
      # CI itself, this script, and what every job's Node reads: everything is needed. So is
      # anything that is not named above.
      *) all=true ;;
    esac
  done
fi

if [ "$all" = true ]; then code=true models=true app=true; fi
replay=false
if [ "$models" = true ] || [ "$code" = true ]; then replay=true; fi
# The app's tests run it against the client's source, with the relay of the tests.
if [ "$code" = true ]; then app=true; fi

echo "code=$code"
echo "models=$models"
echo "replay=$replay"
echo "app=$app"
