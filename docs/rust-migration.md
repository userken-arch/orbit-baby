# Moving Orbit’s JavaScript to Rust

The Linux desktop now defaults to the Rust server. See [progress](../core/PROGRESS.md) before using the historical plan below. The goal from
[Parts](parts.md)
is to run Orbit without Node except for the Claude SDK helper. A brain someone
installs separately may have its own dependencies.

## Original plan from 27 December 2026

Ken is still building Orbit. Build the shared core once, directly in Rust.
Keep JS as a runnable reference. No parallel feature work or second core in JS.
The real-model memory experiment and Ken’s review still precede personal
memory work. They need no quota during the port.

Start a fresh Codex session in this repo with GPT-6 Luna at medium effort.
Give it this prompt.

> Read the newest handoff and docs/rust-migration.md. Do milestone 1 only.
> Use the JS reference and existing contract tests. Work locally, one build
> at a time. Leave other work alone. Run the checks, record any failures,
> commit only your work locally and leave the next exact command in the handoff.
> No real accounts, paid model calls, pushes or removal of JS.

### Milestone 1 — one turn in Rust

1. Check git status. Reference commit `222a69c` passed all three contract
   cases on 27 December. Run `node --test test/contract/` first. The panel
   cases need local loopback. Report any baseline difference.
2. Read [the driver](../test/contract/acp-driver.mjs) and
   [its consumer](../test/contract/brain-wire.test.mjs). Start with Rust
   tests for idle, busy, waiting for approval and stopped. Feed fake events
   directly. Verify a second request is rejected while busy, stale answers
   do nothing, and a stopped turn cannot finish the next one.
3. Implement the smallest shared state machine in a standalone `core/`
   crate. Keep the desktop unchanged. Use a turn ID and a separate question
   ID. Emit decisions as data so tests need no provider or subprocess.
   Never bake the fixture replies into the core.
4. Run `cargo test --manifest-path core/Cargo.toml -j 1` and repeat the JS
   baseline. Stop at a tested commit. List any untested paths. Passing Rust
   unit tests alone does not demonstrate compatibility with ACP.

### Following sessions

Take one checked result per session. Use Luna for isolated ports and fixtures.
Use a stronger model for a focused review if permission handling, process
isolation or recovery remains uncertain. Give it the failing case and diff.
Keep logs local, inspect failure excerpts and avoid parallel agents.
Record the commit, command, result and next step so a fresh session can
resume without rereading the conversation.

Keep the JS reference runnable. For each change, run
the same synthetic cases against both programs in separate temporary homes.
Use scripted providers and fake hands. Never run a real action twice to compare
results. If a safety fix lands during the move, add its regression case to both.

## Two interfaces to preserve

- The [brain contract](../harness/README.md) describes calls inside JS.
  Drive each implementation through a test process with one JSON object per
  line. Reuse the existing fixtures. Compare accepted inputs, ordered
  messages and final state. Map generated IDs by first appearance and check
  later references. Ignore elapsed time but check timeouts with a fake clock.
- The [desktop](../app/src/answers.rs) starts Node and [the server](../server.mjs),
  passes a secret over stdin and reads a loopback port from stdout. Keep this
  boundary during the port. Test authentication, streaming, reconnect,
  answers and shutdown separately from the brain tests.

## Suggested order

1. Complete the state machine above.
2. Add a Rust JSON-lines driver and connect the scripted ACP peer used by
   the JS driver. Run the existing test with
   `ORBIT_BRAIN_WIRE=/absolute/path/to/driver node --test test/contract/brain-wire.test.mjs`.
   Require the same assertions to pass unchanged. Then cover provider crash,
   timeout, restart with a pending action and no replay in separate commits.
3. Port the [guard](../guard.mjs), [hands](../hands.mjs) and
   [bridge](../harness/bridge.mjs) together behind fake fastagent.
   Check full review before Allow, one use per answer, one pointer owner,
   untrusted screen labels and no private data in logs.
4. Connect one brain at a time. Start with [own key](../brain.mjs) and
   [agent steps](../agent.mjs), then ACP and Codex. Isolate
   [Claude](../harness/claude.mjs) in a helper launched only on demand.
   Recheck inherited keys and sandbox failures per adapter. Record gaps
   separately, especially the current ACP sandbox gap.
5. Replace the JS server, including settings, routing, web clients and
   optional Telegram support. Check every route against the JS baseline.
   Run the panel cases with
   `ORBIT_WIRE_SERVER=/absolute/path/to/server node --test test/contract/panel-wire.test.mjs`.
   Run the Rust executable in server mode as the desktop’s child so startup
   and crash recovery can stay independent.

## Before switching the default

Run the JS and Rust suites and hidden Linux desktop checks from
[AGENTS.md](../AGENTS.md). Try a packaged build with Node absent and a
scripted own-key provider. Verify a reply, refusal, restart and resume.
Check Claude’s missing-helper error separately. Compare the same weak and
strong model tasks and timings against the saved baseline.

Keep the old launch path available during testing. Switch back only between
sessions after the old child has exited. Never retry an uncertain action.
Record the revision, passed cases, failures and untested platforms in the handoff.
