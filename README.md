# Orbit Baby

> Orbit's pocket-sized offspring. One search pill, one question, one answer.

[Orbit](../orbit) is a floating AI orb (Go daemon + Tauri shell) with multi-turn reasoning,
screenshot context and web search. **Orbit Baby** keeps just the part you reach for most:
*ask something, get a short, streamed answer*. The whole interface is a glass pill docked
at the bottom of the screen, styled after the search pill on
[stream.kenwafula.cv](https://stream.kenwafula.cv) (ReelStream's `.search-dock__pill`:
ink glass, cream hairline, signal-lime focus glow, results that rise above it).

- **Zero dependencies**: one Node server (`server.mjs`) + one page (`web/index.html`).
- **Streaming answers** from any OpenAI-compatible API (default: Groq `qwen/qwen3.8-27b`),
  `<think>` reasoning stripped.
- **Multi-turn**: last 6 exchanges are sent as context; `Ctrl+L` / `×` starts fresh.
- **Web mode** (`Alt+W` / Web chip): live search results with `[n]` citation chips.
  If search fails, the model is told so and says it couldn't check the web.
- **Hyprland-native**: the server floats, pins, centres and grows the window through the
  Hyprland socket (Lua `eval`), with no edits to your config.

## Run

```bash
bin/orbit-baby          # toggle the pill (starts the server on first use)
bin/orbit-baby stop     # stop the background server
node --test test/       # unit tests
```

Bind it in `~/.config/hypr/hyprland.lua`:

```lua
hl.bind(mainMod .. " + SPACE", hl.dsp.exec_cmd("~/Projects/orbit-baby/bin/orbit-baby"))
```

| Key | Action |
|---|---|
| `Enter` | ask |
| `Esc` | stop answer → clear input → hide pill |
| `Alt+W` | toggle web search |
| `Ctrl+L` | new conversation |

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

With none of the search variables set, web mode uses DuckDuckGo's HTML endpoint, which
currently answers automated requests from this machine with a bot check, so set one of
the three above for working web mode.

## How it works

```
bin/orbit-baby ──curl──▶ server.mjs (127.0.0.1:7474)
                          ├─ /api/summon  register float+pin rule, exec chromium --app  (toggle)
                          ├─ /api/size    resize+move window via hl.dsp.window.*        (grow upward)
                          ├─ /api/hide    kill window
                          └─ /api/ask     NDJSON: status | notice | sources | delta | done | error
web/index.html  ◀── chromium --app, own profile in ~/.local/share/orbit-baby/profile
```

Chromium ignores `--class` on Wayland and names the window `chrome-127.0.0.1__-Default`
from the app URL, so the window rule matches that. The server only accepts requests whose
`Host`/`Origin` is `127.0.0.1:7474`/`localhost:7474` (blocks DNS-rebinding and cross-site POSTs).

## Not (yet) inherited from Orbit

Screenshot/region context, provider tiers + cache, native Gemini/Anthropic clients,
cross-platform shells. Orbit Baby is Linux + Hyprland + Chromium only.
