# Rust migration and cleanup, 28 December 2026

Started from e33cee5 with the free-model router and its integration already in the working tree. Preserved that work in a separate commit. The local and gateway source trees matched at the start. Only the local checkout is being changed.

The starting core passed 49 tests plus the delayed OpenCode cancellation test, and all three wire checks. The previous release passed 56 hidden Hyprland and 13 agent checks. Node 24 rejected the directory argument in the old test command. Explicit discovery with `node --test 'test/**/*.test.mjs'` passed 256 cases.

The six app unit tests passed. For task routing, the original Rust loop misclassified 13 of the 57 question fixtures as actions. The revised Rust and JS routes agree on all 100 cases in `core/tests/routes.json`.

Restored the own-key loop's page feedback, playback checks, bounded provider retries, single-call validation and treatment of older screenshots. The JS reference passed seven wire checks. Rust initially failed three (page feedback, unverified send with media, smaller token limit), then passed all seven. The core passed 55 normal tests. These are synthetic responses, with no claims about live models.

Agent review and recovery. Six new panel tests cover parallel questions, withdrawal, changes during review, unsupported Codex permissions and session recovery. Rust passed 61 normal core tests. Startup uses 20 seconds per ACP handshake in the app and the existing two-second fixture deadline in the wire driver.

A shutdown fixture reproduced a surviving child during review. All local peers now use a bounded line reader and an owned process group. Closing the server input reaps the groups. The core passed 67 normal tests, the desktop passed six. A scripted Claude helper verifies the session ID arriving after startup. No live login. Local commands and provider changes now separate conversation history. Runtime lookup uses the executable's location.

Activity and reminders now run in Rust. The panel tests caught missing steps and Auto summaries. A Codex ending without turnId is tied to an already open item. The unchanged Claude tests caught a status format change, so the helper uses a separate callback. All 71 normal core cases and 23 JS Claude tests passed. Activity uses fixed categories, no raw agent commands, model IDs, page content or error output.

Bridge checks use Rust's stdio relay, a private socket, a fake model and fake fastagent. Reproduced an idle call starting hands, a second action after a no and an obscured address. The corrected guards and direct bridge observation passed the panel tests, including a provider failure with no ACP tool update. Both wire suites passed and the JS reference passed 260 tests.

Moved the previous backend and its non-Claude adapters to `dev/reference/`. Kept the SDK helper and its four modules together under `harness/`. The one-off staged runner was retired (last available at f695e0a). Run `dev/check.sh` to include Rust checks. `npm test` passed all 260 reference cases after the move and the Rust wire checks passed 7. The local release built successfully.

`dev/check.sh --release` also copies Orbit out of the tree. The relocated release passed the three cases with Node off PATH. The test model streamed a reply. A stand-in agent got a refusal, resumed the same session after restart and saw the next prompt once. The old question was invalid. Claude reported a missing runtime or missing helper independently.
