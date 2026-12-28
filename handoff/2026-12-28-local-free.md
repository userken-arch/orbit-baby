# Measure eight free OpenCode models, 28 December 2026

At 2c1a2e4, ran `node dev/bench/run.mjs opencode/MODEL-free --tasks late --times 1` for each model below, then repeated with `--tasks compare --times 1`. Real fastagent, private test browsers, JS reference harness. Read back all 16 saved runs. No quota stop.

| MODEL | late (seconds) | compare (seconds) |
| --- | --- | --- |
| deepseek-v4.1-flash | pass 38 | pass 47 |
| flint-v1.1 | pass 24 | fail 44 |
| hy4-flash | pass 29 | pass 63 |
| iceman | pass 32 | pass 65 |
| mimo-v2.6-flash | pass 31 | pass 59 |
| muse-ember-1.1 | pass 16 | pass 38 |
| nemotron-3.5-lightning | pass 44 | fail 90 |
| nemotron-3.5-super-vl | pass 22 | pass 68 |

All eight made exactly one correct booking. Six placed the correct order and reported the price. Neither failed run placed an order. No repeats, held-back tasks, own-key or Rust model runs.

## For Claude

- Reproduce with the compare command above and flint-v1.1. Three clicks failed after navigation. Flint recovered enough to report the correct price and shop but ended without ordering. Expect one order as well.
- With nemotron-3.5-lightning, the run logged a denied webfetch and only one fastagent open. It timed out at 90 seconds. Expect one correct order and price. The trace doesn't establish what caused the delay.
- One try per task cannot establish reliability.
