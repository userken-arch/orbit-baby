# Finding out where Orbit goes wrong, and whether a change helped

For whoever works on this next, person or model. The aim: Orbit should work well with small models too, so its tools should leave
little to work out. Four parts, each usable alone.

| Part | Where | What it gives |
|---|---|---|
| 1. Record | `harness/steps.mjs`, `harness/log.mjs` | every finished step of every agent, in `~/.local/state/orbit-baby/activity.jsonl` |
| 2. Notice | `harness/watch.mjs` | while a turn runs: silence, an open question, the same failure twice, too many steps, the way round Orbit |
| 3. Measure | `dev/bench/run.mjs`, `dev/bench/tasks.mjs` | the same jobs for each model, checked by the test site and not by the model |
| 4. Compare | `dev/steps.mjs`, `dev/bench/report.mjs` | everyday turns step by step; this version beside the one before |

## The round

1. `node dev/steps.mjs 10` shows real turns. Look for failures, long thinking, detours.
2. Name one cause. Read what the model did, not only the numbers. If no task shows it, add one to `tasks.mjs`.
3. `node dev/bench/run.mjs MODEL --times 3` before the change.
4. Change one thing. Fix the tool or its description first: that helps every model. A longer instruction is the second choice.
5. The same command again, then `node dev/bench/report.mjs`. Keep the change only if it helped, and write down when it didn't.

## The record

One JSON object on each line. Fields that aren't known are left out. Readers must ignore fields they don't know; never change what a field means.

| Field | |
|---|---|
| `at`, `agent`, `model`, `mode` | when, who; `ask`, `auto` or `god` |
| `turn`, `step` | which request (a random id), and which step in it |
| `what`, `tool`, `by` | the step in words; the tool; who let it through: `you`, `refused`, `rule`, `auto`, `god` |
| `ok`, `error` | did it work, and the start of what went wrong. `not finished`: it was still running when the turn ended |
| `ms`, `waited`, `think` | the step's own time, the wait for Allow in it, and the time from the end of the step before to its start |
| `kind: "trouble"` | `what` is the rule of `watch.mjs`, `error` the words shown on the orb |
| `kind: "switch"` | another free model took over: `from`, `model` (the new one), `what` is why: `limit`, `busy`, `slow`, `gone`, `error` |
| `kind: "turn"` | the end: `what` is `answered`, `stopped` or `failed`; `steps`, `bad`, `troubles`, `ms` |

`answered` says that the model gave an answer, **not that it is true**. On 26 December 2026 a model reported a mail as sent by it that the person
had sent. That is why part 3 asks the site.

**Privacy.** Never record what the person typed, the agent's answer, or what a page says. `wrong()` and `command()` in `steps.mjs` leave out what is
in quotes, since error messages repeat page text (a list of buttons in Gmail holds subjects of mails). Claude Code's and Codex's commands are kept nearly whole, by
an earlier decision, so that Auto can be looked over. The file stays on this computer.

## The benchmark

`node dev/bench/run.mjs opencode/deepseek-v4.1-flash-free opencode/muse-ember-1.1-free --times 3`

- It starts a browser of its own with an empty profile, on a free port. Never point it at the everyday browser (9222).
- **Everybody is held to the test page, in code** (`dev/bench/hold.mjs`): no app, window or picture of the screen, no address but the test site's, no file but the task's. Tools and arguments the gate doesn't know don't reach fastagent.
  The agents have only Orbit's hands. A step with a tool of the agent's own that ran all the same ends the run, and that task isn't kept.
- Measured are own keys, OpenCode's models, `auto`, and Claude Code. Codex and the other agents are refused: they have tools of their own that nothing here takes away. `--shell` is gone for the same reason.
  Benchmark OpenCode starts with a temporary home, an empty user config directory and the benchmark's explicit settings. Project configuration is disabled. OpenCode still uses its usual data directory for sign-in. System-managed OpenCode settings were outside the check.
- **Results without `held: "page"`, in `bench.jsonl` and `bench-runs/`, were made before this limit** (all up to 26 December 2026, 18:00). `report.mjs` shows them apart and says so. Don't compare them with later ones. The router still ranks by them.
- Since 27 December 2026, benchmark fastagent starts with an empty config directory and uses its default approval rules. Only fastagent gets that directory. Earlier results may count fewer questions with godmode on, which also affects timings.
- It answers questions at once, yes only while a step on the test page is running. `strayed` counts what was refused.
- Waiting for a person isn't measured. Speed of the free models changes with the hour: compare runs made close together, and success before time.
- With few tries, small differences are chance. 18 tries (as 6 tasks, 3 times) is the least to go by.
- `version` ends in `+` when there were changes that weren't committed.
- An agent that doesn't start is tried three times and then left out, not failed. OpenCode keeps sessions and sign-in in one database for the whole
  computer, and it can be locked. A database of its own (`OPENCODE_DB`) has no sign-in, so it isn't used.
- The first rows of 26 December 2026 before 13:35 are such failed starts; they were taken out.
- Free models have limits, and OpenCode's free ones share one. When it is reached the run stops there and what it hit isn't recorded: 6 tasks for two models
  after an hour of everyday use were already too many on 26 December 2026 (back after about an hour).

### A model with a key (Orbit's own loop)

`ORBIT_BENCH_KEY=… node dev/bench/run.mjs own:MODEL`, or `ORBIT_BENCH_URL=http://127.0.0.1:11434/v1` for a server of one's own. The key saved in Orbit is never used.

- It is held to the test page like the agents.
- `busy`: milliseconds waited because the provider allowed no more just then; they are part of `ms`. `tokens`: what it used.
- Without a model: `node dev/fake-model.mjs` is a stand-in that knows `read` and `shop`.

### The Rust server (what Linux ships)

`own:` measures the older JavaScript loop. For the Rust server in `core/`: build it, then use `own-rust:`, with the same key or address.

```bash
cargo build --manifest-path core/Cargo.toml --locked --bins
ORBIT_BENCH_KEY=… node dev/bench/run.mjs own-rust:MODEL --times 3
```

- `report.mjs` shows it apart from `own:`. A build older than its source is refused. `ORBIT_WIRE_SERVER` names another build.
- It gets an empty home and none of your settings. Its calls go through the same gate, in `dev/bench/held-fa.mjs`, before fastagent.
- **A no ends its task.** Orbit asks before opening an address, filling a form or taking a screenshot. When the benchmark says no, the Rust server stops, as in everyday use. The older loop is told and may go on. So a model that strays loses more here.
- Its web search finds nothing here: the words must not leave the computer. A search counts as a step that went wrong.
- A task whose words are answered instead of done fails, and `why` says so.
- `steps`, `bad`, `think` and `act` come from the server's own record. Its own look after a step isn't counted. `think` includes starting fastagent, for each task. `tokens` are missing because the server doesn't tell them, and so are calls that ran nothing (broken arguments, an unknown tool).
- `bench-runs/` has what went through fastagent's gate and the last words, as for an agent, with Orbit's own looks among them.
- The model is reached directly, not through a proxy of yours.
- Tried with stand-ins only, not yet with a real model or the real fastagent.

### A way that is used again (the memory's first test)

`ORBIT_BENCH_KEY=… node dev/bench/again.mjs own:MODEL`, with `--tasks`, `--times`, `--keep way.json` and `--way way.json` (a strong model finds the way, a weak one uses it).

- Each job is done without the way, then with it. `WRONG`: the way did what it shouldn't: used for another job, not stopped, or something sent before it stopped.
- `turns`: answers of the model. The way itself takes none.
- Results are in `again.jsonl`, not in `bench.jsonl`, so the router doesn't choose by them.
- Without a model: `node dev/fake-model.mjs 18923`, then `ORBIT_BENCH_URL=http://127.0.0.1:18923/v1 node dev/bench/again.mjs own:stand-in`. It takes about 1.5 minutes, and shows only that the parts work.

### Tasks kept back (rule 12)

`node dev/bench/run.mjs own:MODEL --kept-back --times 3` runs Ken's own tasks from `~/.config/orbit-baby/kept-back.mjs` and shows only how many passed. The form is in [kept-back.mjs](bench/kept-back.mjs). Orbit prints and saves nothing else about them. An installed agent such as OpenCode still keeps its own session history.

### The whole run

Every word, call and result of each try is in `~/.local/state/orbit-baby/bench-runs/`, one file for a run, one line for a try (`whole` holds them in order).
For the own key: as the model got them, Orbit's notes included, but before older results are shortened. For an agent: what went through Orbit's hands, and its last words.
Not kept: what an agent saw, wrote or said once it had looked past the test pages (`left` says what is missing).
Only the benchmark does this. Never use `whole.mjs` in Orbit itself.

## Which model is it, and the router

`harness/router.mjs` picks the free model for OpenCode and changes to the next one in the same session when a limit is reached, a provider fails, or
nothing comes for 30 s. It ranks by this benchmark: median seconds + 180 × the share of tasks failed (few tries count for less; + 30 for OpenRouter, which allows few requests a day).
Only free models, only when OpenCode's own model is free, and only those that have passed a task here. `ORBIT_ROUTER=off` turns it off.

**When you test Orbit, don't assume the model you set is the one that answered.** Where to see it:

- `node dev/models.mjs`: who answered last, the ranking, who is resting until when, and the free models that were never measured.
- `node dev/steps.mjs`: the model or models of each turn, and after which step it changed. In the record each step has the `model` that did it; a turn with several has `models`.
- `/api/ask`'s last event (`done`) has `answered`; `/api/health` has `answering` (both only when known).
- `run.mjs NAME` measures that one model, without the router. `run.mjs auto` starts the router from the benchmark's default free model. Each row has `models` and `switches`.
  A task that two models shared counts for neither.

A new free model: `node dev/bench/run.mjs NAME`, and from its first passed task on the router can use it. OpenRouter counts each request, and a task takes 5 to 12.

## Known, 26 December 2026

- Instructions of the person's own (`AGENTS.md`, `CLAUDE.md`) can send an agent to the `fastagent` shell command. Then its questions show in the corner and not
  on the orb, and the record can't tell waiting from working. `acp.mjs` now says once in each session to use the tools; `claude.mjs` refuses the command.
- Own-key mode (`agent.mjs`) isn't in the everyday record yet; the benchmark does measure it.
- ACP has no word for "this failed inside": a new agent may need a line in `ending()` in `acp.mjs`.
