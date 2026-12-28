# Measure fastagent startup on the first answer, 28 December 2026

Measured on Linux at 9a953a3 with the release from item 1. Real fastagent, scripted replies, isolated settings and sockets, unused browser address, no screen actions. Each row used 30 fresh sessions. Times are medians in milliseconds.

| Measurement | ms |
| --- | ---: |
| JS hands.connect inside begin | 21.6 |
| JS scripted first turn including connect | 22.4 |
| JS second turn in same session | 0.10 |
| Rust first /api/ask through completion, agent waits for bridge | 139.7 |
| Rust first /api/ask through completion, agent skips bridge | 94.9 |
| Rust bridge wait during session/new | 45.3 |

For JS, wrapped real createHands.connect with performance.now and used createBrain with an immediate reply. Each two-turn pair connected once.

For Rust, started orbit --orbit-server in a disposable home per sample. A temporary copy of dev/fake-acp.mjs answered hello. During session/new it connected to the supplied Unix socket and awaited initialize then tools/list with a nonempty list before proceeding. The control skipped both. Timed the HTTP request with a monotonic clock in separate batches. The 44.8 ms difference between medians agrees with the direct wait (36.1–52.6 ms). A separate probe after the scripted answer took 14.7 ms for the first handshake on an open socket and 0.66 ms for a repeat.

No live provider, GUI rendering, first-token timing or other machines tested here. No startup code changed.

## For Claude

- The TODO refers to [begin in the JS reference](../dev/reference/harness/index.mjs#L319). It waits before starting the agent.
- [Rust starts hands](../core/src/hands.rs#L553) when the bridge receives initialize or tools/list even without a screen action. The delay depends on when the agent asks. These measurements give no reason to assume a large saving on live answers.
