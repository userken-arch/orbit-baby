# How Orbit tells what a model can do

From the talk between Ken and Claude on 26 December 2026. An idea agreed in outline; **nothing here is built.**

**The aim:** weak models get help and strong ones aren't slowed (rule 25), for models that Ken never tested too. Orbit doesn't ask "is it strong?" but "can it do **this**?"

## What is decided by it, and nothing else

- Which extra help is on from the start. Without a reason, none: every model starts light.
- Whether it may note things about the person **unasked**. Unknown models may not (decided).

It never limits what a model may do or how it thinks. Allow, `guard.mjs` and the limits are the same for all.

## Memory needs scores of its own (Ken's point)

Not every model works well with memories, and there are two sides to it. Each gets its own score in the entry test, apart from tools:

- **Using them:** does it use a note that fits? Does it leave alone one that doesn't fit, is out of date or misleads? Does it follow what the person says now, when a note says otherwise?
  Always against **the same questions without any notes:** if a model does worse with them, it gets fewer.
- **Writing them:** as in the entry test below.

What the scores change (idea): how many notes code hands over, and whether the model may search further or note things unasked. MemFlow points the same way ([memory-research.md](memory-research.md)): a very small model did best with little text that fits, a strong one with more.
Code also does dates and order ("last week", "the newest") for every model. An unknown model gets few: what the person asked to be kept, and only what clearly fits.

## Where the answer comes from

**First version: 2 and 3 only** (Ken agreed). Which public benchmark guesses best can only be found by measuring, and unknown models already start safe.

1. **A first guess, from public benchmarks that test what Orbit does (Ken's idea),** not a general index. Tool calls: BFCL, tau-bench. A screen: OSWorld. Commands and scripts: Terminal-Bench.
   Not obeying a page: AgentDojo. Memory: LongMemEval, PersistBench. **Chosen partly from Claude's general knowledge: check each.**
2. **A short entry test** the first time a model is used, by itself, after asking once, as it uses the person's limit. About ten questions, mostly on memory: something worth keeping, nothing worth keeping, and traps (a joke,
   a one-time wish, words from a page). A wrong note counts for more than a missed one.
3. **Everyday use:** the share of steps that go wrong. **For tools only.** It says nothing about judgement, so for memory the entry test has the last word.

For tools a later one beats an earlier one. None of them needs Ken. Orbit's own benchmark shows which public one guesses best. People may share results if they choose to: names of models and numbers only.

## What is known (26 December 2026)

- **The name:** the code reads it from Claude Code, Codex and OpenCode; with an own key the person chose it. Gemini CLI, Copilot and Cursor weren't tried. "auto", "default" or nothing counts as unknown.
- **Wrong steps go with failed tasks**, in 46 tries. Few, and the one helps to cause the other: a clue.

| Model | Steps wrong | Passed |
|---|---|---|
| DeepSeek V4.1 Flash | 0% | 4 of 4 (never tried on `late` and `notes`, which nearly all others fail) |
| Jais (36B) | 17% | 7 of 12 |
| K2 (375B) | 21% | 3 of 7 |
| Nemotron Super (120B) | 30% | 3 of 8 |
| Nemotron Lightning (30B) | 39% | 1 of 6 |
| Laguna | 39% | 0 of 6 |

- **Size doesn't tell it:** see Jais and K2.
- **Public scores are missing for many small models.** Of five looked for, two were found on Artificial Analysis or other sites. Its free API asks to be named as the source, and passing the data on needs an agreement.
