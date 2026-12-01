#!/usr/bin/env bash
set -euo pipefail
umask 077

app_revision=e6c2f346d0c3e37aefd6a19b908127a28bca90d5
fixture_revision=2063a8c85900ed9db20fb0108c29dd4e2037680d
node_sha=6c172a9ab6718f7b801fb5a7bd486af2ee5e32758086a04b84fcce2aa77095e6
preview_tools=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
preview_repository=$(git -C "$preview_tools" rev-parse --show-toplevel)
preview_workspace=$(mktemp -d /tmp/shuko-checkout-preview.XXXXXXXX)
preview_app="$preview_workspace/tickets"

cleanup() {
  git -C "$preview_repository" worktree remove --force "$preview_app" >/dev/null 2>&1 || true
  rm -rf -- "$preview_workspace"
}
trap cleanup EXIT

if ! command -v node >/dev/null || ! node -e 'process.exit(Number(process.versions.node.split(".")[0]) >= 24 ? 0 : 1)'; then
  preview_node_archive=$(find /tmp -maxdepth 2 -type f -user "$(id -un)" \
    -path '/tmp/seev-node.*/node-v24.22.1-linux-x64.tar.xz' -print -quit)
  if [[ -z "$preview_node_archive" ]]; then
    printf '%s\n' 'Node 24 is needed. The previously verified Node archive was not found on this machine.' >&2
    exit 1
  fi
  printf '%s  %s\n' "$node_sha" "$preview_node_archive" | sha256sum --check --status
  tar -xJf "$preview_node_archive" -C "$preview_workspace"
  export PATH="$preview_workspace/node-v24.22.1-linux-x64/bin:$PATH"
fi

printf '%s\n' 'Preparing the exact Shuko preview build. This may take a few minutes.'
git -C "$preview_repository" worktree add --detach "$preview_app" "$app_revision"
git -C "$preview_repository" -c 'credential.https://github.com.helper=!gh auth git-credential' \
  fetch --no-tags --depth 1 origin refs/heads/ops/shuko-paystack-publication-20261205
test "$(git -C "$preview_repository" rev-parse FETCH_HEAD)" = "$fixture_revision"
git -C "$preview_repository" show "$fixture_revision:ops/vps/publish-shuko-20261205.py" > "$preview_workspace/original-fixture.py"

cd "$preview_app"
npm ci --cache "$preview_workspace/npm-cache" --no-audit --no-fund --loglevel error
npm run build:vps
python3 -IB "$preview_tools/seed-checkout.py" "$preview_app" "$preview_workspace/original-fixture.py" "$preview_workspace/tickets.sqlite"
node "$preview_tools/serve-preview.mjs" "$preview_app/dist-vps" "$preview_workspace/tickets.sqlite" "$app_revision" "${1:-33411}"
