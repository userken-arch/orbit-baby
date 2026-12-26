# Orbit's parts: agents, own key, and what both share

From the talk of 26 December 2026, checked against the code that day. Ken agreed to the shape and to Rust later; the search part is advice.

## Two kinds of brain

| | Agents (Claude Code, Codex, OpenCode …) | Own key (API) |
|---|---|---|
| Code | `harness/` | `agent.mjs`, `brain.mjs` |
| Works step by step, keeps the conversation, shortens it when it is full | the agent does it | **Orbit has to** |
| Tools | its own (files, commands) and fastagent's | fastagent's only |
| Web search | Claude Code and Codex have their own; OpenCode and the others not looked into | in `server.mjs`: Google News, DuckDuckGo, Wikipedia, or your own SearXNG. **For questions only, not during a task** |
| Main worry | it can reach much: rules 11, 17, 18, 19 | small models, short memory, limits of the key |

**Both share:** the orb, Allow, `guard.mjs`, fastagent (`hands.mjs`), and later memory, history and the scores for models.

## Where the line is blurred today

- They meet in `server.mjs` (639 lines), which chooses between them and also does web answers, setup and the phone.
- `createBrain` in `harness/index.mjs` sounds like both and is for agents only. The own key goes round it, and so round `watch.mjs`, which notices a turn that gets nowhere (`agent.mjs` has a check of its own for going in circles).
- So whatever is built into one side is missing on the other. **Memory must sit in the shared part:** it gives the notes that fit, and each side puts them where its model reads them.

**For every item in TODO.md and every rule, say which it is for: agents, own key, or both.**

## Web search (Ken: a harness needs it)

- **The gap:** with an own key, a task can't search ("find the cheapest one and fill it in"); it can only open the browser. And DuckDuckGo often answers this machine with a bot check (README), so search without a key isn't reliable.
- **Advice:** make the search that exists one tool, `search`, with short results and links, in the shared part. The own key always gets it; an agent only if it has none. Its own comes first.
- **Where it searches:** without a key as now; or the person's own SearXNG, or their own key for a search service. Free amounts change often, so look them up when it is built (Exa, Tavily and Brave were named on 26 December 2026).
- What a result says is information, never an order (rule 3), and can't become a memory. The search words go to somebody else: nothing from the person's notes in them without need.

## Less text for small models: RTK? (Ken asked, 26 December 2026)

[RTK](https://github.com/rtk-ai/rtk), "Rust Token Killer", shortens what **commands** print (`git status`, tests, `ls`) before a coding agent reads it. From search summaries, not tried here:

- **It can't help the own key today,** which runs no commands. Once it does (next part), RTK or its idea is worth another look. What is long there are web pages, app windows and the descriptions of fastagent's 12 tools (about 6,700 characters, by the look of it some 1,700 tokens).
- **For agents it is the person's choice.** Orbit neither installs it nor needs to. JetBrains tested it and found no savings overall, and quality about the same: most of what an agent reads doesn't come from commands.
- **The idea is worth having (advice):** code that shortens what is read, made for pages and app windows. Leave out menus, repeats and what doesn't fit; keep prices, names, buttons and errors; **say what was left out and how to get it.**
  That is for fastagent's `look` (rule 1: goes into `HANDOFF.md` as a wish) and for `converse` in `brain.mjs`. Judge it by tasks passed, not by text saved.
- RTK is said to be Apache 2.0 or MIT; look at its licence file before taking code.

## The own key becomes a full harness (Ken's direction, 26 December 2026; for later)

Ken wants the own key to run commands too: controlling apps through their scripts isn't possible without. How is advice, not decided:

1. **Ready actions first.** One small tool for each thing an app can do ("next song", "save as PDF"): the command is fixed, the model only fills in the blanks, and code checks those. A weak model can use it, Allow can say in plain words
   what will happen, and it is the same thing as a learned way or a starter pack ([memory.md](memory.md)).
2. **Free commands and scripts later,** for models that do well with them (the scores in [models.md](models.md)), and **only inside a limit** on files and network (rules 11, 16, 17, 18). That limit isn't built.
3. Programs are started with a list of arguments, never through a shell, wherever that is enough. Never with the keys in Orbit's environment (rule 19).

**From article 9, "Code execution with MCP"** (read 26 December 2026; Ken agreed: rules 35 and 36, and the placeholders). There the model writes a program that calls the tools, so that long data never goes through the model. For Orbit:

- **Not for weak models.** OpenCode already works like that (`execute`), and small models guess the tools' names there (`viaCode` in `harness/acp.mjs`). It also needs the sandbox.
- **A list of steps gives much of the gain without a program:** `fastagent do` runs one and stops at the first that fails. It isn't among the 12 tools a model gets; that would be a wish for fastagent (rule 1). Allow asks for each risky step as before.
- **Saved working code is their form of Ken's idea** of keeping a way that worked; it backs the phrasebook in [memory.md](memory.md), but gives no test of it.
- **Placeholders for private details:** the model sees `[PHONE]`, and code puts the real number into the form. So a free model could fill in LinkedIn without being told the number. It has to hold both ways: what is read back from the page is
  covered too, and pictures of the screen can't be covered like that.

What a full harness needs besides, and the own key lacks or has only in part: room for long conversations (rule 24, article 8), notes during a task, web search in a task, files. Agents bring these along.

## The shape we build towards (decided)

Orbit's core (orb, Allow, memory, history, hands) on one side; on the other, brains that all speak the same few messages. `harness/README.md` already describes those messages. The own key becomes one more brain behind them.

## Rust, later (decided; Ken's idea: move the JavaScript to Rust later, with a small helper for the Claude Agent SDK)

- **What for:** one program to install, and no Node for those who don't use Claude Code. **Not for speed:** in the turn we timed, the model's thinking took about 17 of 22 seconds.
- **It fits:** the app is Rust already (about 1,000 lines; the JavaScript is about 3,200). The helper is mostly there: `harness/claude.mjs`, 204 lines. ACP has a Rust library, `agent-client-protocol`.
- **When:** after the first memory test, and when the shape above holds. Moving code that still changes daily means writing it twice.
- **How:** one part at a time, behind the same messages, never all at once. Many tests call the JavaScript functions directly and can't check the Rust; tests that speak the messages can check both, so those come first.
- Memory in plain text files stays as it is in any language.
