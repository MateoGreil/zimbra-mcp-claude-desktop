#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

notes=${1:?Usage: scripts/release.sh NOTES_FILE}
[[ -s "$notes" ]] || { echo "Release notes are empty: $notes" >&2; exit 1; }
notes=$(cd "$(dirname "$notes")" && pwd)/$(basename "$notes")

forgejo_repo=mat/zimbra-mcp-claude-desktop
forgejo_url=https://git.greil.fr/$forgejo_repo
github_repo=MateoGreil/zimbra-mcp-claude-desktop
asset=zimbra-mail.mcpb
version=$(node -p "require('./package.json').version")
tag=v$version

fail() { echo "$1" >&2; exit 1; }

[[ $(git branch --show-current) == main ]] || fail 'Switch to main first'
[[ -z $(git status --porcelain) ]] || fail 'Commit or discard local changes first'
git fetch -q origin main --tags
[[ $(git rev-parse HEAD) == $(git rev-parse origin/main) ]] || fail 'main must match origin/main'
if git rev-parse -q --verify "refs/tags/$tag" >/dev/null; then
  [[ $(git rev-parse "$tag^{commit}") == $(git rev-parse HEAD) ]] || fail "$tag already points to another commit: bump the version"
fi

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

if curl -fsL "$forgejo_url/releases/download/$tag/$asset" -o "$work/$asset"; then
  echo "Reusing the asset of the existing Forgejo release $tag"
else
  npm ci --ignore-scripts
  npm audit --omit=dev
  npm test
  cp "$asset" "$work/$asset"
  git rev-parse -q --verify "refs/tags/$tag" >/dev/null || git tag -a "$tag" -m "$tag"
  git push origin "refs/tags/$tag"
  tea releases create --login greil --repo "$forgejo_repo" --tag "$tag" --title "$tag" --note-file "$notes" --asset "$work/$asset"
fi

tea api --login greil -X POST "/repos/$forgejo_repo/push_mirrors-sync" >/dev/null
expected=$(git rev-parse "refs/tags/$tag")
for attempt in $(seq 1 30); do
  mirrored=$(gh api "repos/$github_repo/git/ref/tags/$tag" --jq .object.sha 2>/dev/null || true)
  [[ "$mirrored" == "$expected" ]] && break
  [[ $attempt == 30 ]] && fail "The mirror did not push $tag to GitHub. Check $forgejo_url/settings, then rerun"
  sleep 4
done

if ! gh release view "$tag" --repo "$github_repo" >/dev/null 2>&1; then
  gh release create "$tag" "$work/$asset" --repo "$github_repo" --verify-tag --title "$tag" --notes-file "$notes"
fi

curl -fsSL "https://github.com/$github_repo/releases/download/$tag/$asset" -o "$work/github.mcpb"
curl -fsSL "$forgejo_url/releases/download/$tag/$asset" -o "$work/forgejo.mcpb"
cmp "$work/github.mcpb" "$work/forgejo.mcpb" || fail 'GitHub and Forgejo serve different files'

shasum -a 256 "$work/github.mcpb" | cut -d' ' -f1
echo "https://github.com/$github_repo/releases/tag/$tag"
echo "$forgejo_url/releases/tag/$tag"
