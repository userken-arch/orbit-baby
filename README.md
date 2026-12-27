# Orbit Baby

> A small orb that is always on your screen, and a panel you type into without leaving what you're doing. It answers,
> or does things on your screen with [fastagent](https://github.com/userken-arch/fastagent)'s hands.

The program is in `app/` (Rust). It starts `server.mjs`, which only it can talk to. fastagent brings the hands in the browser
and on the desktop, and asks before what sends, posts, buys, deletes or types a password.

## Who answers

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
it through, how long the model thought and the step took, and what went wrong; `/log` shows the last 20, `node dev/steps.mjs` whole turns. Not kept: what you typed and
what the agent answered; but a command can hold words of yours (with OpenCode and other ACP agents, what is in quotes is left out). An agent that can run commands could edit that file, so it is for reviewing, not proof.

**Godmode:** `/godmode on` in the panel answers every question yes at once: the agent's, fastagent's and Orbit's. It then sends, posts, pays and deletes
without asking, also when a page or a mail talks the model into it. It stays on until `/godmode off` (`/godmode` says which); steps then start with GODMODE. Stop still works, script
addresses are still refused, and a phone can only turn it off. It also sets `"godmode": true` in fastagent's settings, so fastagent
stops asking in every program that uses it, not only in Orbit.

## Run

```bash
npm install                                  # only needed for Claude Code behind the orb
cd app && cargo build --release
target/release/orbit                         # the orb
target/release/orbit toggle                  # open or close the panel (bind this to a key)
target/release/orbit setup                   # choose who answers
```

It runs on Hyprland, Sway, KDE Plasma, and GNOME with the extension in `gnome/`. On Windows it only repeats what you type.

On Linux, Claude Code's sandbox needs `bubblewrap` (`bwrap`) and `socat` on Orbit's `PATH`. On Debian or Ubuntu, install them with `sudo apt install bubblewrap socat`; on other distributions, install those package names with the system package manager. Restart Orbit after installing them.

Orbit passes each agent its runtime environment and the provider settings listed in [the agent launcher](harness/index.mjs). For Claude Code, set `CLAUDE_CODE_USE_BEDROCK` or `CLAUDE_CODE_USE_VERTEX` in Orbit's launch environment if that launch also supplies AWS or Google Cloud credentials. For Gemini CLI's Vertex AI settings, set `GOOGLE_GENAI_USE_VERTEXAI` there.

**KDE Plasma:** for a shortcut: System Settings → Keyboard → Shortcuts → Add New → Command, enter the full path of `orbit`
followed by `toggle`, and give it a key. Checked on KWin 6.8 without the rest of Plasma; clicking and typing in other apps on KDE is not checked.

In the panel: `Enter` sends, `Esc` closes. Text you have selected goes along while "Sees" says so.

## From your phone (Telegram)

```bash
node telegram.mjs setup     # make a bot with @BotFather, paste its token, send the shown code to the bot
node telegram.mjs off       # forget it
```

Restart Orbit after either. What you write to the bot is asked as if typed in the panel: the orb shows it, its steps and the answer, and a question
can be answered with **Allow** / **Don't** on either. **Stop** on the orb or `/stop` ends it; `/new` works. Only the paired account is heard. It works while Orbit is running and the computer is awake; a message sent while it was off
is not carried out later. You write in text only; with an agent (not your own key) you can ask it to send you a screenshot.

Whoever gets into your Telegram account can use this computer through Orbit, and in **Auto** without being asked first. Bot chats are not
end-to-end encrypted, so Telegram can read what goes through them. The token is kept in `~/.config/orbit-baby/telegram.json`.

## With your own key

- **The key:** without one the panel asks for it: Anthropic, OpenRouter, Groq, or any OpenAI-compatible server by address and model, also a local
  one without a key. It is kept in `~/.config/orbit-baby/model.json`, readable only by you; **Model** in the panel changes it. The variables below win over it.
- **Asking:** answers streamed from your model. "who is…" or "latest on…" searches the web and answers with `[n]` citations.
- **Doing:** a request that starts with something to do ("open…", "send…") folds the panel into the orb, which shows each step with **Stop**,
  Orbit's or fastagent's **Allow / Don't**, and what came of it. Don't, Stop or no answer ends the task in code (`server.mjs` `actFor`, `hands.mjs`).
- **Checked by Orbit itself** (`guard.mjs`): it asks before opening an address, starting an app, taking a screenshot or filling in a form; only
  http and https addresses are opened; a file is attached only after you have seen its real path and the site; `FASTAGENT_RISK` isn't passed on.

## Tests

```bash
node --test test/                  # JS
cd app && cargo test               # Rust
app/tests-linux/run.sh             # hidden Hyprland, GNOME and KDE desktops, with stand-in models
node dev/fake-chat.mjs             # a stand-in for Claude Code's questions (run Orbit with ORBIT_CHAT=1)
```

## Config (env)

| Variable | Default |
|---|---|
| `ORBIT_BABY_API_KEY` | else `ORBIT_BABY_KEY_FILE`, `~/.config/orbit-baby/api_key`, `~/Projects/homelab/groq_api_key.txt` |
| `ORBIT_BABY_MODEL` | by key: `claude-opus-5-6` (`sk-ant-`), `qwen/qwen3.8-27b` (`gsk_`), `meta/muse-ember-1.1` (`sk-or-`) |
| `ORBIT_BABY_BASE_URL` | from the key's prefix; set it for any other OpenAI-compatible server |
| `ORBIT_BABY_FASTAGENT` | fastagent's program `fa`, or its checkout. Unset: `fa` on `PATH`, then a checkout next to this folder |
| `ORBIT_BABY_CDP_BASE` | else `CDP_BASE`, fastagent's `browser` setting, `http://127.0.0.1:9222` |
| `ORBIT_BABY_SEARXNG_URL` | unset: search is keyless (Google News, DuckDuckGo, Wikipedia) |
| `ORBIT_BABY_NEWS_EDITION` (such as `KE:en`), `ORBIT_CHAT=1` (Claude Code's questions from fastagent) | `US:en`, off |

DuckDuckGo often answers this machine with a bot check. News and well-known subjects still work without
it; for wider research, run a SearXNG.

## How it works

```
app/ (orbit) ── its own port and secret ──▶ server.mjs
                                              ├─ /api/ask   answer, do a task, or pass the words to your agent (NDJSON)
                                              ├─ harness/   Claude Code, Codex, ACP agents
                                              └─ agent.mjs  the loop ─┬─ brain.mjs  the model (your key)
                                                                      └─ mcp.mjs    `fa mcp` (found by fastagent.mjs)
```

## Limits

- Any program running as you can still reach the server and the socket; the checks above stop web pages.
- Groq's free tier allows so few tokens a minute that a task of more than two or three steps mostly waits.

## Licence

Copyright (c) 2026 Ken Wafula. Orbit is under the Apache License 2.0, see [LICENSE](LICENSE), except for:

- **The GNOME extensions** (`gnome/` and the one for tests in `app/tests-linux/gnome/ext/`): GPL 2.0 or later, see [the licence](gnome/orbit-baby@userken-arch.github.io/LICENSE).
- **The Wayland protocol files** in `app/tests-linux/tools/`: under the notices they carry.

The Claude Agent SDK, which Orbit uses to talk to Claude Code, isn't open source and isn't part of Orbit: `npm install` fetches it, under Anthropic's own terms.
