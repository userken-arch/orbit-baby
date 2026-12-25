# Orbit Baby

> The face of [fastagent](https://github.com/userken-arch/fastagent): a small orb that is always on
> your screen, and a panel you type into without leaving what you're doing.

fastagent is the product: the hands in the browser and on the desktop, the ring where each action
lands, the bar (Pause / Stop), and the Allow / Don't question before anything that sends, posts, buys,
deletes or types a password. Orbit adds no hands and no safety rules of its own. Two editions, one core:

| | Claude mode (MCP edition) | Standalone |
|---|---|---|
| Brain | your Claude Code session | Orbit's own loop (`agent.mjs`) |
| Keys | none | one: Anthropic, Groq or OpenRouter |
| Hands | fastagent's MCP tools | the same fastagent MCP tools |
| When | `$XDG_RUNTIME_DIR/fastagent-chat.sock` accepts a connection | otherwise |

The panel switches by itself when the socket comes and goes. fastagent's side of the socket isn't built
yet: see [HANDOFF.md](HANDOFF.md).

## What it does

- **The orb** (`orb.py`): a Wayland layer-shell surface, so it is clickable but can never take keyboard
  focus. It slides along the bottom edge to where it hides least, fades when everywhere is busy, and
  leaves during fullscreen (`sentinel.py`). While Orbit works it is a capsule showing the current step
  (click to stop); in Claude mode with the panel closed it shows what Claude is doing, then its answer.
- **The panel** (`web/index.html`): a Chromium app window parked on the hidden `special:orbit-baby`
  workspace. Clicking the orb or the hotkey brings it up; `Esc` or a click elsewhere puts it away.
- **Claude mode**: what you type goes to Claude Code, word for word, and nothing else goes with it (no
  screenshot). Replies are kept until you clear them, whether or not the panel is open.
- **Standalone, asking**: answers streamed from your model. It sees a screenshot of the window you were
  on, taken when the panel opens, and only while the thumbnail is on (`Alt+S`). The picture is dropped
  when the panel closes. "who is…", "latest on…" or `Alt+W` searches the web and answers with `[n]` citations.
- **Standalone, doing**: "open…", "play…", "can you close…" runs the loop: the model calls one fastagent
  tool, gets the page it led to, and decides again. If you press Stop or Don't on fastagent's bar, the
  task ends there; the model isn't asked. A "done" about playing or pausing is checked against the page's
  player first, and says so when it couldn't be checked.

One npm package, the Claude Agent SDK, needed only for Claude Code behind the Rust app (`npm install`). The orb needs Python, GTK4 and gtk4-layer-shell (Arch packages).

## Who answers, in the Rust app (`app/`)

The **Model** button (or `orbit setup`) asks who should answer. The choice is kept in `~/.config/orbit-baby/brain.json`.

- **My own key**: Orbit's own loop, with Anthropic, OpenRouter, Groq or any OpenAI-compatible server.
- **An agent you have installed**, in a folder you name, with its own login and settings: Claude Code (Agent SDK), Codex (`codex app-server`),
  or OpenCode, Gemini CLI, Copilot CLI and Cursor (Agent Client Protocol). Only what is found on `PATH` is offered.

What you type goes to the agent, with selected text if "Sees" is on. The orb shows its steps, its permission questions (Allow means once) and its answer;
Stop interrupts it. The conversation goes on until you type `/new`, put it away with ✕, or choose another agent or folder. An agent that is set up
not to ask, asks nothing here either. All of them use Orbit's one fastagent, through `harness/bridge.mjs`, with the checks of `guard.mjs` in front, and only
while a turn runs. How a harness is written: [harness/README.md](harness/README.md).

**Ask me or Auto** (Claude Code and Codex, in the same Model view). Ask me is the default. In Auto the agent's own safety check decides instead of you;
fastagent still asks before the screen steps it sees as risky. Each step an agent takes is written to `~/.local/state/orbit-baby/activity.jsonl` with who let
it through; `/log` shows the last 20. An agent that can run commands could edit that file, so it is for reviewing, not proof.

## Run

```bash
bin/orbit-baby start    # start the server and show the orb
bin/orbit-baby          # open / close the panel
bin/orbit-baby stop
node --test test/                       # JS tests
python3 -m unittest discover -s test    # Python tests

node dev/fake-chat.mjs                  # try Claude mode against a stand-in (it is not Claude)
CDP_BASE=http://127.0.0.1:9223 node dev/task.mjs "open example.com and tell me its heading"   # one task, with timings
```

In `~/.config/hypr/hyprland.lua`:

```lua
hl.exec_once("~/Projects/orbit-baby/bin/orbit-baby start")
hl.bind(mainMod .. " + O", hl.dsp.exec_cmd("~/Projects/orbit-baby/bin/orbit-baby"))
```

| Key (panel open) | Action |
|---|---|
| `Enter` | send |
| `Esc` | stop the answer → clear the input → close |
| `Alt+S` / `Alt+W` | screenshot on/off / web search on/off (standalone) |
| `Ctrl+L` / `Ctrl+S` | clear the conversation / save it as a note in `~/Documents/Orbit Notes` |

## Config (env)

| Variable | Default |
|---|---|
| `ORBIT_BABY_API_KEY` | else `ORBIT_BABY_KEY_FILE`, `~/.config/orbit-baby/api_key`, `~/Projects/homelab/groq_api_key.txt` |
| `ORBIT_BABY_MODEL` | by key: `claude-opus-5-6` (`sk-ant-`), `qwen/qwen3.8-27b` (`gsk_`), `meta/muse-ember-1.1` (`sk-or-`) |
| `ORBIT_BABY_BASE_URL` | from the key's prefix; set it for any other OpenAI-compatible server |
| `ORBIT_BABY_FASTAGENT` | fastagent's program `fa`, or its checkout. Unset: `fa` on `PATH`, then a checkout next to this folder |
| `ORBIT_BABY_CDP_BASE` | `http://127.0.0.1:9222` (your Chromium, started with the debug port) |
| `ORBIT_BABY_SEARXNG_URL` | unset: search is keyless (Google News, DuckDuckGo, Wikipedia) |
| `ORBIT_BABY_PORT`, `ORBIT_BABY_DODGE=0`, `ORBIT_BABY_REDUCE_MOTION=1`, `ORBIT_BABY_NEWS_EDITION=KE:en` | `7474`, on, off, `US:en` |

DuckDuckGo often answers this machine with a bot check. News and well-known subjects still work without
it; for wider research, run a SearXNG.

## How it works

```
bin/orbit-baby ──curl──▶ server.mjs (127.0.0.1:7474)
  orb.py  ◀── SSE /api/events ──┤  {mode, capture, task, claude}
  web/index.html ◀── SSE ───────┤  chromium --app, own profile in ~/.local/share/orbit-baby/profile
                                ├─ /api/ask   answer, or start a task (NDJSON: status, sources, delta, done, error)
                                ├─ /api/say   Claude mode: your words → chatlink.mjs → fastagent-chat.sock → Claude Code
                                └─ agent.mjs  the loop ─┬─ brain.mjs  the model (one key)
                                                        └─ mcp.mjs    stdio JSON-RPC → `fa mcp` (found by fastagent.mjs)
```

Chromium ignores `--class` on Wayland and names the window `chrome-127.0.0.1__-Default` from the app
URL, so the window rule matches that. The server only accepts requests whose `Host`/`Origin` is
`127.0.0.1:7474`/`localhost:7474` (blocks DNS rebinding and cross-site POSTs), and `/api/say` insists on
an `Origin`, because what it sends arrives in Claude Code as your own words.

## The Rust prototype (`app/`) with your own key

`cd app && cargo build --release && target/release/orbit`: the orb and the panel as one program, on Hyprland, Sway, KDE and GNOME (with `gnome/`).

**KDE Plasma:** nothing extra to install for the orb and the panel. For a shortcut: System Settings → Keyboard → Shortcuts → Add New → Command, enter the full path of `orbit` followed by `toggle`, and give it a key. Checked on KWin 6.8 without the rest of Plasma (`app/tests-linux/run.sh kde`); clicking and typing in other apps on KDE is not checked.

- **The key:** without one the panel asks for it: Anthropic, OpenRouter, Groq, or any OpenAI-compatible server by address and model, also a local
  one without a key. It is kept in `~/.config/orbit-baby/model.json`, readable only by you; **Model** in the panel or `orbit setup` changes it. The variables above win over it.
- **Doing:** a request that starts with something to do ("open…", "send…") folds the panel into the orb, which shows each step with **Stop**, fastagent's
  **Allow / Don't**, and what came of it. Don't, Stop or no answer ends the task in code (`server.mjs` `actFor`, `hands.mjs`).
- **Checked by Orbit itself** (`guard.mjs`): only http and https addresses are opened, a file is attached to a page only after you have seen its real
  path and the site and said yes, and `FASTAGENT_RISK` isn't passed on.
- **Tests without a key:** `app/tests-linux/run.sh` (hidden desktops), and `CDP_BASE=… node dev/check-hands.mjs` (the real fastagent in a browser to spare).

## Limits

- The first Orbit (`orb.py`, `web/`) is for Linux + Hyprland + Chromium only.
- Any program running as you can still reach the server and the socket; the checks above stop web pages.
- Groq's free tier allows so few tokens a minute that a task of more than two or three steps mostly waits.

## Licence

Copyright (c) 2026 Ken Wafula. Orbit is under the Apache License 2.0, see [LICENSE](LICENSE), except for:

- **The GNOME extensions** (`gnome/` and the one for tests in `app/tests-linux/gnome/ext/`): GPL 2.0 or later, see [the licence](gnome/orbit-baby@userken-arch.github.io/LICENSE).
- **The Inter font** (`web/inter-latin.woff2`): SIL Open Font License 1.1, see [its licence](web/inter-LICENSE.txt).
- **The Wayland protocol files** in `app/tests-linux/tools/`: under the notices they carry.

The Claude Agent SDK, which Orbit uses to talk to Claude Code, isn't open source and isn't part of Orbit: `npm install` fetches it, under Anthropic's own terms.
