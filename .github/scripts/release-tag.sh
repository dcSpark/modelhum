#!/bin/sh
# Prints the tag that a release started by hand is for.
#
#   sh .github/scripts/release-tag.sh [<tag>] [patch|minor|major] [<commit>]
#
# With a tag, that tag. Without one:
#
# - When the commit already carries a release tag, that tag. A commit is one release, so a run
#   that is started again settles on the same tag, and a commit that is already released does
#   not get a second number.
# - Otherwise the tag after the newest release in this repository: the next patch release, or
#   the next minor or major one when asked.
#
# Releases on the way to one, such as v0.5.0-rc.1, are not counted in either case. The commit
# is the one that is checked out unless another is named.
set -eu

given="${1:-}"
step="${2:-patch}"
commit="${3:-HEAD}"
releases() {
  grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -1 || true
}
carried=$(git tag --points-at "$commit" --sort=-v:refname | releases)
if [ -n "$given" ]; then
  tag="$given"
elif [ -n "$carried" ]; then
  tag="$carried"
else
  newest=$(git tag --list 'v[0-9]*' --sort=-v:refname | releases)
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
