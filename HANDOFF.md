# Handoff: Orbit as fastagent's face (2026-12-23)

Branch `face`, committed locally, nothing pushed. Contract: `~/Projects/fastagent/docs/orbit-contract.md`.
fastagent's repo was not changed.

## What changed

- **Hands:** `mcp.mjs` starts `fastagent/mcp-server.mjs` and uses its tools. Deleted: `agent_bridge.py`,
  `capsule_ui.py` (Allow row and ring), `riskOf` and the confirm flow.
- **Brain:** `brain.mjs`. One key; its prefix picks Anthropic (Messages API, native tool use), OpenRouter or Groq.
- **Loop:** `agent.mjs`. Stop, Don't, pause or no answer on fastagent's bar ends the task in code, so the
  model gets no turn in which to try another way. After open/click/key the loop looks by itself and hands
  the page back with the result, which saves a model turn per action.
- **Claude mode:** `chatlink.mjs`, the panel and the orb. It switches on while the socket accepts a connection.
- **Removed:** Orbi and Moonie (in git history), Brave, Tavily, the provider fallback.
- **`dev/`:** `fake-chat.mjs` (stand-in for fastagent's socket), `task.mjs` (one task with timings), `fake-mcp.mjs`.

## Run it

```bash
bin/orbit-baby start                    # standalone, or Claude mode if the socket is there
node dev/fake-chat.mjs                  # stand-in socket: the running panel switches to Claude mode
CDP_BASE=http://127.0.0.1:9223 node dev/task.mjs "open example.com and tell me its heading"
node --test test/ ; python3 -m unittest discover -s test
```

## Tested

Unit tests: **51 JS and 9 Python pass.** Before: 46 JS and 129 Python. The missing Python tests covered the
deleted skins, bridge and Allow row; they were removed with that code, not skipped.

Goal: open example.com, click its link, say the heading of the page it leads to. Groq free tier,
`qwen/qwen3.8-27b`. One run each, so read these as examples and not averages.

| Run | Browser | Steps | Total | Model per step | Hands per step | Input tokens |
|---|---|---|---|---|---|---|
| look is a separate step | 9223 headless | 5 | 45.4 s | 8.44 s (37 s of waits in all) | 0.62 s | 12,092 |
| page comes with the action | 9223 | 3 | 48.7 s | 15.82 s (44 s of waits) | 0.38 s | 7,495 |
| same, quota less used | 9223 | 3 | **7.1 s** | 2.01 s (3 s of waits) | 0.34 s | 7,495 |
| through Orbit's server | daily Chromium, 9222 | 3 | 80.7 s | 23.8 s (includes waits) | 3.06 s | 11,303 (with the picture) |
| through Orbit's server, after the fix | 9223 | 3 | not recorded | 1.74 s (includes a wait) | 0.37 s | 7,503 |

Groq's per-minute limit is nearly all of the time: without the waits the model took about 1 s a step. In
the daily browser the click step took 8.1 s against about 1 s headless; I did not find out why.

- **Ring and bar:** both captured on example.com in the daily Chromium during the 80.7 s run, with the orb's
  capsule showing "Opening example.com…".
- **Refusal:** real fastagent, `tests/risk.html`, `tests/person.mjs deny`, model scripted. The task ended as
  stopped after the first refused click.
- **Claude mode:** the real panel page (in headless Chromium, driven by fastagent) sent a message to the
  stand-in, showed the status, then the reply with Markdown drawn and HTML escaped, and went back to
  standalone when the socket closed. The real orb showed the status and the answer. `/api/say` refused a
  request with no Origin and one from another site.
- **Questions:** one live question answered, first token 281 ms.

## Not tested

- Anthropic and OpenRouter against the real services: no key here. Both wire formats are tested with a scripted `fetch`.
- Claude mode against real Claude Code: fastagent's side doesn't exist yet.
- The panel window on the desktop in Claude mode (Super+O, typing by hand), and its save and clear buttons there.
- Desktop-app tasks (`app` tools), media tasks and web research, live, since the rewrite.
- Allow, Pause and Stop pressed by a person during an Orbit task (only Don't was run).

## What fastagent still has to do

1. **Its side of the chat link:** declare `claude/channel`, listen on `$XDG_RUNTIME_DIR/fastagent-chat.sock`
   (0600), offer a `reply` tool, start the face with `bin/orbit-baby start`. `dev/fake-chat.mjs` shows the
   behaviour Orbit was tested with. Orbit reconnects every 1.5 s. An `ask` is shown as "answer it in Claude
   Code"; Orbit does not send `answer` yet.
2. **Tools Orbit lost with its bridge:** scroll, close tab, launch an app, media play / pause / pause all,
   find a YouTube video, fullscreen. The daemon already has media, close, wheel and fullscreen commands;
   they aren't offered over MCP.
3. **The terminal rule:** don't screenshot or type into a terminal unless the goal asks for it. Orbit's old
   bridge enforced this; now Orbit only tells the model, so it belongs in fastagent.
4. **A structured "the person said no"** in tool results. Orbit matches the wording (`personSaidNo` in
   `agent.mjs`), so rewording those messages would break it.
5. **Progress while a call waits for a person.** Orbit can only guess after 5 s.
6. **Honour `notifications/cancelled`:** after Stop in Orbit, a call already under way may still act.
7. **End co-working over MCP,** so the bar leaves when the task is done.
8. **Media state for every tab, and fullscreen state, in `look`:** Orbit's done-check sees only the current tab.

## Open questions for Ken

- `departments/` (8 files of market research) is on this branch and would be public or shared with whoever
  can see the repo after a push. Keep it there?
- Not used any more, not deleted: `.venv` (240 MB), `models/` (11 MB), `~/.local/share/orbit-baby/models`
  (9 MB) and `voices` (61 MB), and the key file `~/.config/orbit-baby/openrouter_key`. Remove them?
- `claude-opus-5-6` is the default for an Anthropic key and needs 30-day data retention on the account. If
  Claude declines a request, Orbit shows an error and does not retry on another model. Fine?
- DuckDuckGo often blocks this machine. Is a SearXNG worth running for research?
