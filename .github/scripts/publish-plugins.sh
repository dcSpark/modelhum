#!/bin/sh
# Puts the desktop plugins of a release on the branch desktop-plugins, which both plugin catalogs
# name: .claude-plugin/marketplace.json and .agents/plugins/marketplace.json.
#
#   sh .github/scripts/publish-plugins.sh <tag> <modelhum-plugin.tar.gz> <clone of the branch>
#
# It leaves the branch as it is when the release has the same plugins, and when it has older ones,
# as when the jobs of an earlier release run again.
set -eu

tag=$1 archive=$2 clone=$3

plugins_version() {
  node -p 'JSON.parse(fs.readFileSync(0, "utf8")).version.trim()' < "$clone/plugins/claude-code/.claude-plugin/plugin.json"
}

before=$(plugins_version)
git -C "$clone" rm -rq .
tar -xzf "$archive" -C "$clone"
after=$(plugins_version)

newest=$(printf '%s\n%s\n' "$before" "$after" | sort -V | tail -n 1)
if [ "$newest" != "$after" ]; then
  echo "::notice::The branch desktop-plugins has the plugins $before. $tag has the older plugins $after, so the branch was left as it is."
  exit 0
fi

git -C "$clone" add --all
if git -C "$clone" diff --cached --quiet; then
  echo "::notice::The branch desktop-plugins already has the plugins $after of $tag."
  exit 0
fi

git -C "$clone" -c user.name="github-actions[bot]" -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
  commit -q -m "The desktop plugins of Modelhum $tag"
git -C "$clone" push -q origin HEAD:desktop-plugins
echo "::notice::The branch desktop-plugins has the plugins $after of $tag."
