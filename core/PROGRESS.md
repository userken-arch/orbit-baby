# Rust core migration progress

## Milestone 1: turn state machine

Implemented a dependency-free `orbit-core` crate with idle, running, awaiting
approval and stopped phases. Turn IDs and question IDs are separate. A second
request is rejected while a turn is active; an approval is accepted once for
the exact current turn and question; Stop invalidates a pending approval; and
events carrying an old turn ID cannot affect a later turn. Both counters use
checked allocation and fail closed at `u64::MAX`, so an old ID cannot be reused
after exhaustion. Decisions are returned as data. The JS reference and desktop
were left unchanged.

Tests: `cargo test --offline -j1 --manifest-path core/Cargo.toml` passed (6
unit tests; doc tests had 0 tests). The four `turn_` state-machine tests cover
busy requests, stale and reused approvals, and late approval after Stop. The
late-after-Stop test also attempts to finish the old turn after a new turn
starts, and verifies the new turn remains Running. Two additional tests drive
each ID counter to exhaustion. Before the fix, those two tests reproduced ID
reuse; after checked allocation all six passed.

Gaps: this crate is not wired to an NDJSON driver or the ACP harness, so JS/Rust
wire compatibility is not established. Provider/process behavior, timeouts,
restart recovery, and desktop behavior are untested. The JS contract baseline
and loopback-dependent panel cases remain for the supervisor to run separately.

Next exact command: `cargo test --offline -j1 --manifest-path core/Cargo.toml`
