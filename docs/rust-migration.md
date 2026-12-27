# Moving Orbit’s JavaScript to Rust

Preparation note, 27 December 2026. No runtime change. The goal from
[Parts](parts.md)
is to run Orbit without Node except for the Claude SDK helper. A brain someone
installs separately may have its own dependencies.

## Where to start

The TODO session owns the shared brain interface and its message tests.
Check its [handoff](../HANDOFF.md) before starting. Record the JS commit
that passes those tests and the outcome of the first memory experiment
listed in [TODO](../TODO.md). The real-model experiment was still open
when this was written. Revisit timing with Ken if that remains blocked.

Keep the JS implementation runnable at that commit. For each change, run
the same synthetic cases against both programs in separate temporary homes.
Use scripted providers and fake hands. Never run a real action twice to compare
results. If a safety fix lands during the move, add its regression case to both.

## Two interfaces to preserve

- The [brain contract](../harness/README.md) describes calls inside JS.
  Drive each implementation through a test process with one JSON object per
  line. Reuse the TODO session’s fixtures. Compare accepted inputs, ordered
  messages and final state. Map generated IDs by first appearance and check
  later references. Ignore elapsed time but check timeouts with a fake clock.
- The [desktop](../app/src/answers.rs) starts Node and [the server](../server.mjs),
  passes a secret over stdin and reads a loopback port from stdout. Keep this
  boundary during the port. Test authentication, streaming, reconnect,
  answers and shutdown separately from the brain tests.

## Suggested order

1. Start with a Rust test process for one scripted turn. Accept one message,
   reject a second while busy, emit progress and exactly one reply. Then
   stop mid-turn and simulate a provider crash. Check that late events cannot
   finish the next turn. Keep this off the live desktop.
2. Move turn ownership, question queues, the watchdog and session recovery.
   Test refusal, silence, stale and repeated answers, and restart with a
   pending action. No pending action may replay. Keep saved files compatible.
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
