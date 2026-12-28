#!/usr/bin/env bash
# Run the shipping backend, both sides of the wire contract and the JS reference.
set -euo pipefail
cd "$(dirname "$0")/.."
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
