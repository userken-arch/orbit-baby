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
- **Research**: "who is this guy?", "research looze canone", "tell me about…", "what's the latest on…"
  (or anything with `Alt+W` on) first asks the model for 1–3 real search queries, with names taken
  from the screenshot and conversation and typos fixed ("looze canone" → "Looze Cannon"). If no search
  would help ("what is 17*23") it answers directly. Otherwise the queries run in parallel, Orbit reads the top
  3 pages (public http(s) only, never localhost or the LAN) and answers with `[n]` citations. Search is
  SearXNG → Brave → Tavily → DuckDuckGo, then Wikipedia's API as a keyless fallback. DuckDuckGo
  bot-checks this machine, and Wikipedia only covers well-known subjects, so set one of the search
  variables below to get good research.
- **Actions**: an agent loop (`agent.mjs`): the model calls one tool, sees the result (numbered
  page elements on screen first, media state, errors, screenshots), and decides the next step,
  so it can recover from a wrong click or an unexpected page. Hands are `agent_bridge.py` on the
  fastd harness (CDP, virtual keyboard, Hyprland IPC). A done-gate checks media goals ("play…",
  "…fullscreen", "pause…") against the real player state before accepting "done". The agent
  works in its own tab and never in whichever tab you have in front; codes and email addresses
  in window and tab titles are masked before they reach the model. The pill shrinks to a status
  capsule showing each step ("Clicking “KUU KUU (Official Lyric Video)”"), then the agent's own
  summary. Click it to stop.
- **Asks before risky actions** (like Astra's "review the action before continuing"): before each
  click, keypress or typing, the bridge previews the target (`preview` in `agent_bridge.py`).
  Anything that would send, post, buy or delete, typing into a password field, Enter in a
  message box (not a search box), Enter in a chat app, or a script that clicks or submits pauses
  the task. The capsule then asks "Allow: Clicking “Send”?" with **Allow** and **Stop**. No answer
  within 60 s (`ORBIT_BABY_CONFIRM_S`) counts as Stop. It asks even when the goal says to do the
  thing. The rules are `riskOf()` in `agent.mjs`, tested in `test/agent.test.mjs`.
- **Shows where it's about to act** (like Skydive drawing on the screen): a ring appears around the
  element the agent is about to click or type into, or around the window that gets the keys.
  The ring is lagoon normally and ember while it's asking. It's a click-through layer-shell
  surface (`capsule_ui.py`, namespace `orbit-baby-highlight`) and fades when the step ends. All
  three skins draw it, along with the Allow/Stop row.
- **Every action returns the resulting state**: browser actions return the page, media actions
  the player state, and desktop actions the focused window plus what's playing. Closing a tab
  lists the tabs left; a script returns the tab's title and URL. The model reads the result
  instead of spending a turn on `look`.
- **Agent model**: with `~/.config/orbit-baby/openrouter_key` present, Meta Muse Ember
  (`meta/muse-ember-1.1:free`, tools + vision) on OpenRouter; otherwise the Groq model, whose
  free tier (≈8k input tokens/min) allows only a few agent turns a minute. Ember's free tier has
  ended (December 2026): OpenRouter answers 404 for the `:free` slug, and the paid
  `meta/muse-ember-1.1` needs credits. When OpenRouter refuses with 404 or 402, the agent
  switches to the Groq model for the rest of the session instead of failing. To pay for Ember, set
  `ORBIT_BABY_AGENT_MODEL=meta/muse-ember-1.1`.
- **Perception: `ORBIT_BABY_PERCEIVE=text|clip`** (default `text`). `clip` would send the model 1–3 s
  of the agent's window after each action. The recorder was dropped: a test request to Ember
  was refused with "requires at least $1.00 in balance for video" (HTTP 402), so video needs
  OpenRouter credits. For now `clip` falls back to `text` (the server logs why). If a
  model refuses a clip mid-task, the run carries on in text (`perceiveMode` and `videoRefused`
  in `agent.mjs`).

The orb is a canvas sphere of drifting light (violet, lagoon, rose) whose mood is its state:
slow drift idle, a ring when it looks at your screen, faster swirl thinking, pulses as words
arrive, an orbiting moon while doing a task, ember tint on errors. Colours come from the
desktop (navy night, violet borders). The capsule layout started from the search pill on
[stream.kenwafula.cv](https://stream.kenwafula.cv).
### Skins (`ORBIT_BABY_SKIN`)

- **`dancer`** (default, `dancer.py`): Moonie, a little AI robot dancer: a violet glass orb for a
  head with a glowing face on a dark visor, a floating halo, white shell plates, glowing joints and
  a chest core whose colour follows his mood (cyan calm, pink happy, red annoyed, gold surprised).
  Drawn in 3D (`dancer3d.py`: cel shading and a cartoon outline); without OpenGL 3.3 or the
  `.venv` he falls back to the older flat 2D cartoon. He roams the screen by himself. He strolls and moonwalks
  along the bottom and along window tops, jumps between them, climbs a side of the screen and walks
  upside down along the top before dropping back down, bonks into an invisible wall and goes round
  the other way, mimes being trapped in an invisible box, and naps when nobody is around. He is a
  silent-film act: comic symbols over his head say it (! when you catch him, ? when he is puzzled,
  an anger mark at the wall, a sweat drop when he runs, hearts when you click him, notes while he
  dances to music that is playing, gears while Orbit works). He dances to the beat of whatever
  Chrome is playing (`dancer_ear.py`: it listens to Chrome's own audio stream only, in memory, and
  keeps nothing): he bounces and nods on every beat, his glow flashes with it, his moves run at the
  song's tempo, calm moves for a quiet verse and big ones for a chorus, and a spin with a burst of
  notes when the drop hits. `ORBIT_BABY_LISTEN=0` turns that off. He steps aside while Orbit's panel is
  open. When a video shows someone dancing he stands on it and copies them. Click: a move;
  double-click: open Orbit; 3+ clicks: the full show; right-click: he sings; middle-click: the
  surprise. Rush the pointer at him and he runs; reach slowly and he stops so you can click him.
  Every ~45 min on average he holds up a sign and opens a certain music video, only while the
  pointer moved in the last few seconds, nothing is fullscreen and no task is running.
  `ORBIT_BABY_VOICE=1` gives him a voice (Piper, from the `.venv`; your music dips
  `ORBIT_BABY_DUCK_DB`, default 5, while he talks), `ORBIT_BABY_RICKROLL_MINUTES=0` turns the
  surprise off, `ORBIT_BABY_DANCER_SCALE` (default 0.95) sizes him, `ORBIT_BABY_3D=0` draws him flat.
  `ORBIT_BABY_AVATAR=models/<name>.vrm` draws a VRM avatar (VRM 1.0 or 0.x, e.g. from VRoid Studio or
  VRoid Hub, if its license allows) in his place (`dancer_vrm.py`): every dance and gag drives her
  bones, she blinks, talks, shows his moods with the model's own expressions, looks at the pointer,
  and her hair and accessories swing on the model's spring bones. `models/` is git-ignored; try the
  official sample: `curl -L -o models/Seed-san.vrm https://raw.githubusercontent.com/vrm-c/vrm-specification/master/samples/Seed-san/vrm/Seed-san.vrm`
  (Seed-san model by VirtualCast, Inc., [VRM Public License 1.0](https://vrm.dev/en/licenses/1.0/)).
  If the model will not load he stays the robot.
- **`companion`** (`companion.py`): Orbi, who follows the pointer and perches where she hides least.
- **`orb`** (`orb.py`): the docked orb described above.

No npm dependencies: a Node server (`server.mjs`), the panel page (`web/index.html`) and the
orb (`orb.py`, Python + GTK4 + gtk4-layer-shell, all from Arch packages).

Why not a plain window for the orb: Hyprland's `no_focus` also blocks clicks, and without it
`follow_mouse = 1` hands the keyboard to the orb whenever the cursor crosses it.

## Run

```bash
bin/orbit-baby start    # start the server and show the idle pill
bin/orbit-baby          # open / close (opening looks at your current window)
bin/orbit-baby stop     # close the pill and stop the server
node --test test/                       # unit tests (JS)
python3 -m unittest discover -s test    # unit tests (Python)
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
| `ORBIT_BABY_AVATAR` | unset: the dancer is the robot; a `.vrm` path (relative to the repo) draws that avatar |

Without the debug port, actions degrade instead of failing: `browser open` launches Chromium
with the URL, `media pause_all/play/pause` and the done-check use the system media controls
(`playerctl`), and `media find` looks up YouTube links directly. Reading or clicking a page
still needs the port. A "done" that couldn't be checked is reported as not confirmed.
The agent never types into a terminal unless the goal asks for one.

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
