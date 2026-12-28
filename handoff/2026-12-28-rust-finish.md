# Rust migration and cleanup, 28 December 2026

Started from e33cee5 with the free-model router and its integration already in the working tree. Preserved that work in a separate commit. The local and gateway source trees matched at the start. Only the local checkout is being changed.

The starting core passed 49 tests plus the delayed OpenCode cancellation test, and all three wire checks. The previous release passed 56 hidden Hyprland and 13 agent checks. Node 24 rejected the directory argument in the old test command. Explicit discovery with `node --test 'test/**/*.test.mjs'` passed 256 cases.

The six app unit tests passed. For task routing, the original Rust loop misclassified 13 of the 57 question fixtures as actions. The revised Rust and JS routes agree on all 100 cases in `core/tests/routes.json`.

Restored the own-key loop's page feedback, playback checks, bounded provider retries, single-call validation and treatment of older screenshots. The JS reference passed seven wire checks. Rust initially failed three (page feedback, unverified send with media, smaller token limit), then passed all seven. The core passed 55 normal tests. These are synthetic responses, with no claims about live models.
