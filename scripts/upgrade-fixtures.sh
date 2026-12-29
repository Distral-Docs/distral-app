#!/usr/bin/env bash
# Upgrade fixtures are data directories written by earlier releases. The
# upgrade test boots the current server on each of them.
#
# Releases up to v0.31.0 have theirs committed in apps/server/test/fixtures.
# Later ones live on the `upgrade-fixtures` branch: the release workflow adds
# one per release there, because a bot can't merge a pull request into main
# (GitHub doesn't start the required checks for it).
#
#   scripts/upgrade-fixtures.sh fetch          copy the branch's fixtures next to the committed ones
#   scripts/upgrade-fixtures.sh save <X.Y.Z>   add data-vX.Y.Z.tar.gz to the branch and push it
set -euo pipefail

BRANCH=upgrade-fixtures
DIR=apps/server/test/fixtures
REF="refs/remotes/origin/$BRANCH"

cd "$(git rev-parse --show-toplevel)"

# Updates $REF. Returns 1 when the branch doesn't exist; any other problem stops the script.
fetch_branch() {
  local rc=0
  git ls-remote --exit-code --heads origin "refs/heads/$BRANCH" >/dev/null || rc=$?
  if [ "$rc" -eq 2 ]; then return 1; fi
  if [ "$rc" -ne 0 ]; then echo "Could not reach origin to look for $BRANCH." >&2; exit 1; fi
  git fetch --quiet --no-tags origin "+refs/heads/$BRANCH:$REF" || exit 1
}

case "${1:-}" in
  fetch)
    if ! fetch_branch; then
      echo "::warning::No $BRANCH branch, so the upgrade test covers only the committed fixtures."
      exit 0
    fi
    count=0
    while IFS= read -r file; do
      [[ "$file" =~ ^data-v[0-9]+\.[0-9]+\.[0-9]+\.tar\.gz$ ]] || continue
      git cat-file blob "$REF:$file" > "$DIR/$file"
      count=$((count + 1))
    done < <(git ls-tree --name-only "$REF")
    echo "Copied $count fixture(s) from $BRANCH."
    ;;

  save)
    version="${2:-}"
    [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.-]+)?$ ]] || { echo "Not a version: $version" >&2; exit 2; }
    file="data-v$version.tar.gz"
    blob="$(git hash-object -w "$DIR/$file")"
    index="$(mktemp -d)/index"
    # Builds the commit without touching the working tree, and starts over if
    # another release pushed in between.
    for attempt in 1 2 3; do
      parent=()
      rm -f "$index"
      if fetch_branch; then
        parent=(-p "$(git rev-parse "$REF")")
        GIT_INDEX_FILE="$index" git read-tree "$REF"
      fi
      GIT_INDEX_FILE="$index" git update-index --add --cacheinfo "100644,$blob,$file"
      tree="$(GIT_INDEX_FILE="$index" git write-tree)"
      if [ ${#parent[@]} -gt 0 ] && [ "$tree" = "$(git rev-parse "$REF^{tree}")" ]; then
        echo "$file is already on $BRANCH."
        exit 0
      fi
      commit="$(git commit-tree "$tree" "${parent[@]}" -m "test: add upgrade fixture for v$version")"
      if git push origin "$commit:refs/heads/$BRANCH"; then
        echo "Added $file to $BRANCH."
        exit 0
      fi
      echo "Push $attempt was refused; trying again." >&2
    done
    exit 1
    ;;

  *)
    echo "usage: upgrade-fixtures.sh fetch | save <X.Y.Z>" >&2
    exit 2
    ;;
esac
