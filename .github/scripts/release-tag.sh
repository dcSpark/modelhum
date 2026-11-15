#!/bin/sh
# Prints the tag that a release started by hand is for.
#
#   sh .github/scripts/release-tag.sh [<tag>] [patch|minor|major]
#
# With a tag, that tag. Without one, the tag after the newest release in this repository: the
# next patch release, or the next minor or major one when asked. Releases on the way to one,
# such as v0.5.0-rc.1, are not counted as the newest.
set -eu

given="${1:-}"
step="${2:-patch}"
if [ -n "$given" ]; then
  tag="$given"
else
  newest=$(git tag --list 'v[0-9]*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1 || true)
  old_ifs=$IFS
  IFS=.
  # shellcheck disable=SC2086
  set -- ${newest:-v0.0.0}
  IFS=$old_ifs
  major="${1#v}"
  minor="$2"
  patch="$3"
  case "$step" in
    patch) tag="v$major.$minor.$((patch + 1))" ;;
    minor) tag="v$major.$((minor + 1)).0" ;;
    major) tag="v$((major + 1)).0.0" ;;
    *) echo "release-tag: the step is patch, minor, or major, not $step" >&2; exit 1 ;;
  esac
fi
if ! printf '%s\n' "$tag" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$'; then
  echo "release-tag: $tag is not a release tag. One looks like v0.4.2, or v0.5.0-rc.1." >&2
  exit 1
fi
printf '%s\n' "$tag"
