# Orbit Baby

> Orbit's pocket-sized offspring. One search pill, one question, one answer.

[Orbit](../orbit) is a floating AI orb (Go daemon + Tauri shell). **Orbit Baby** is the
small, always-there version for this Hyprland machine, married to the
[fastagent](../Projects/tmp/fastd) computer-use harness:

- **Always there, never in the way.** A small living orb bottom-centre on every workspace,
  drawn by `orb.py` as a Wayland layer-shell surface (like waybar): clickable, round and
  transparent, and it can never take keyboard focus, even with `follow_mouse = 1`.
  The typing panel is a Chromium app window parked on the hidden `special:orbit-baby`
  workspace; clicking the orb (or the hotkey) brings it up with focus, Esc parks it again.
- **Sees what you see.** Opening it first screenshots the window you were on (downscaled
  JPEG, only at that moment, never continuously). A thumbnail chip shows what it saw;
  click it (or `Alt+S`) to leave it out.
- **One box, no modes.** Type a question and Orbit answers; type a request that starts with
  an action ("play…", "open…", "pause…", "can you close…") and Orbit does it (`route()` in
  `server.mjs`; tested in `test/server.test.mjs`).
- **Answers**: fast streamed answers from Groq `qwen/qwen3.8-27b`, which reads the
  screenshot. Multi-turn, optional web search with `[n]` citations (`Alt+W`).
- **Actions**: an agent loop (`agent.mjs`): the model calls one tool, sees the result (numbered
  page elements on screen first, media state, errors, screenshots), and decides the next step,
  so it can recover from a wrong click or an unexpected page. Hands are `agent_bridge.py` on the
  fastd harness (CDP, virtual keyboard, Hyprland IPC). A done-gate checks media goals ("play…",
  "…fullscreen", "pause…") against the real player state before accepting "done". The agent
  works in its own tab and never in whichever tab you have in front; codes and email addresses
  in window and tab titles are masked before they reach the model. The pill shrinks to a status
  capsule showing each step ("Clicking “KUU KUU (Official Lyric Video)”"), then the agent's own
  summary. Click it to stop.
- **Agent model**: with `~/.config/orbit-baby/openrouter_key` present, Meta Muse Ember
  (`meta/muse-ember-1.1:free`, tools + vision) on OpenRouter; otherwise the Groq model, whose
  free tier (≈8k input tokens/min) allows only a few agent turns a minute.

The orb is a canvas sphere of drifting light (violet, lagoon, rose) whose mood is its state:
slow drift idle, a ring when it looks at your screen, faster swirl thinking, pulses as words
arrive, an orbiting moon while doing a task, ember tint on errors. Colours come from the
desktop (navy night, violet borders). The capsule layout started from the search pill on
[stream.kenwafula.cv](https://stream.kenwafula.cv).
No npm dependencies: a Node server (`server.mjs`), the panel page (`web/index.html`) and the
orb (`orb.py`, Python + GTK4 + gtk4-layer-shell, all from Arch packages).

Why not a plain window for the orb: Hyprland's `no_focus` also blocks clicks, and without it
`follow_mouse = 1` hands the keyboard to the orb whenever the cursor crosses it.

## Run

```bash
bin/orbit-baby start    # start the server and show the idle pill
bin/orbit-baby          # open / close (opening looks at your current window)
bin/orbit-baby stop     # close the pill and stop the server
node --test test/       # unit tests
```

In `~/.config/hypr/hyprland.lua`:

```lua
hl.exec_once("~/Projects/orbit-baby/bin/orbit-baby start")
hl.bind(mainMod .. " + O", hl.dsp.exec_cmd("~/Projects/orbit-baby/bin/orbit-baby"))
```

| Key (pill open) | Action |
|---|---|
| `Enter` | ask / do |
| `Esc` | stop answer → clear input → back to idle (focus returns to your window) |
| click elsewhere | back to idle (focus stays where you clicked) |
| `Alt+S` | include / leave out the screenshot |
| `Alt+W` | toggle web search |
| `Ctrl+L` | new conversation |

Measured here (2026-12-15): screen question → first token 1.07 s (with image);
"open the Wikipedia article on Hyprland in a new tab" → first step 0.55 s, done 2.72 s.

## Config (env)

| Variable | Default |
|---|---|
| `ORBIT_BABY_PORT` | `7474` |
| `ORBIT_BABY_BASE_URL` | `https://api.groq.com/openai/v1` |
| `ORBIT_BABY_MODEL` | `qwen/qwen3.8-27b` |
| `ORBIT_BABY_API_KEY` / `GROQ_API_KEY` | else `~/.config/orbit-baby/api_key`, else `~/Projects/homelab/groq_api_key.txt` (same as fastagent) |
| `ORBIT_BABY_SEARXNG_URL` | search via your SearXNG (JSON API enabled) |
| `ORBIT_BABY_BRAVE_KEY` | search via Brave Search API |
| `ORBIT_BABY_TAVILY_KEY` | search via Tavily |
| `ORBIT_BABY_FASTAGENT` | `~/Projects/tmp/fastd/fastagent.py` |
| `ORBIT_BABY_CDP_BASE` | `http://127.0.0.1:9222` (your daily Chromium started with the debug port) |

With none of the search variables set, web mode uses DuckDuckGo's HTML endpoint, which
currently answers automated requests from this machine with a bot check, so set one of
the three above for working web mode.

## How it works

```
bin/orbit-baby ──curl──▶ server.mjs (127.0.0.1:7474)
                          ├─ /api/start   spawn orb.py (layer shell); launch panel parked on special:orbit-baby
                          ├─ /api/toggle  open: capture target window → unpark → focus; close: park → refocus
                          ├─ /api/events  SSE: {mode: idle|open|working, capture, task}
                          ├─ /api/ask     NDJSON: status | notice | sources | delta | done | error
                          ├─ /api/do      spawn fastagent.py run --stream, parse steps → SSE
                          └─ /api/size    resize+move window via hl.dsp.window.* (grow upward)
web/index.html  ◀── chromium --app, own profile in ~/.local/share/orbit-baby/profile
```

Chromium ignores `--class` on Wayland and names the window `chrome-127.0.0.1__-Default`
from the app URL, so the window rule matches that. The server only accepts requests whose
`Host`/`Origin` is `127.0.0.1:7474`/`localhost:7474` (blocks DNS-rebinding and cross-site POSTs).

## Limits

- Do tasks stream straight into execution (fastagent `--stream`): there is no
  confirm-before-run step. fastagent's allowlist and focus guards are the safety net.
- Fullscreen windows cover the pill (by design: it stays out of the way).
- Not inherited from Orbit: region lasso, provider tiers + cache, native Gemini/Anthropic
  clients, cross-platform shells. Linux + Hyprland + Chromium only.
