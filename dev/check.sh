#!/usr/bin/env bash
# Run the shipping backend, both sides of the wire contract and the JS reference.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ $# -gt 1 || ( $# -eq 1 && $1 != --release ) ]]; then
  echo "Usage: dev/check.sh [--release]" >&2
  exit 2
fi
unset ORBIT_WIRE_SERVER ORBIT_BRAIN_WIRE ORBIT_TEST_BINARY
core=(--manifest-path core/Cargo.toml --locked)
app=(--manifest-path app/Cargo.toml --locked)
target_dir() {
  cargo metadata "$@" --format-version 1 --no-deps | node -p "JSON.parse(require('fs').readFileSync(0, 'utf8')).target_directory"
}
cargo test "${core[@]}" -j 1 -- --include-ignored
cargo test "${app[@]}" -j 1
bin="$(target_dir "${core[@]}")/debug"
ORBIT_WIRE_SERVER="$bin/orbit-server" ORBIT_BRAIN_WIRE="$bin/brain-wire" node --test test/contract/*.test.mjs
npm test
if [[ $# -eq 1 ]]; then
  cargo build "${app[@]}" --release -j 1
  package=$(mktemp -d)
  trap 'rm -f "$package/orbit" && rmdir "$package"' EXIT
  cp "$(target_dir "${app[@]}")/release/orbit" "$package/orbit"
  ORBIT_TEST_BINARY="$package/orbit" cargo test "${core[@]}" -j 1 --test panel no_node_on_path
fi
