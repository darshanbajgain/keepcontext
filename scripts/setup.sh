#!/usr/bin/env bash
# Connect the AI coding apps on this computer to your KeepContext, in one go. The Apps tab gives you the full command:
#   curl -fsSL https://YOUR-HUB/setup.sh | bash -s -- <code>
#   … | bash -s -- --undo      take the automatic saving and the instructions out again
# The work is done by setup.mjs (also served by your hub). Needs Node.js 18 or newer.
set -euo pipefail

main() {
  local node="" n
  for n in "$(command -v node || true)" "$HOME"/.nvm/versions/node/*/bin/node /opt/homebrew/bin/node /usr/local/bin/node; do
    if [ -x "$n" ] && "$n" -e 'process.exit(+process.versions.node.split(".")[0] >= 18 ? 0 : 1)' 2>/dev/null; then node="$n"; break; fi
  done
  [ -n "$node" ] || { echo "This needs Node.js 18 or newer: https://nodejs.org. Install it, then run the same command again. Nothing changed."; exit 1; }
  dir="$(mktemp -d)" # not local: the cleanup below runs after main
  trap 'rm -rf "$dir"' EXIT
  curl -fsSL "__HUB_URL__/setup.mjs" -o "$dir/setup.mjs"
  "$node" "$dir/setup.mjs" "$@"
}
main "$@"
